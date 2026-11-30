import { describe, expect, it } from "vitest";
import type { Change, GraphEdge, GraphNode, Kind, KubeEvent, Resource, Status } from "../api/types";
import { fitViewport, isNodeVisible, layoutEdges, NODE_H, NODE_W, toLayoutInput } from "../features/explorer/layout";
import { filterGraph, focusGraph, structureKey } from "./graph";
import { carrySearch, parseUrlState, patchSearchParams } from "./params";
import { buildRows, filterResources } from "./resourceList";
import { compareByStatusThenName, countByStatus, isProblem, worstStatus } from "./status";
import {
  availableRanges,
  formatRelative,
  fractionOfTime,
  parseTime,
  resolveWindow,
  snapCursor,
  stepCursor,
  timeAtFraction,
  toIso,
} from "./time";
import { groupTrouble, mergeTrouble } from "./trouble";

const MIN = 60_000;
const HOUR = 60 * MIN;

function node(uid: string, kind: Kind, status: Status = "healthy"): GraphNode {
  return { uid, kind, namespace: "ns", name: uid, status, reason: "" };
}
function res(name: string, kind: Kind, status: Status = "healthy"): Resource {
  return { uid: `${kind}-${name}`, kind, namespace: "ns", name, status, reason: "", observedAt: "2026-11-30T10:00:00Z", firstSeenAt: "2026-11-30T09:00:00Z", owner: null };
}

describe("status", () => {
  it("worstStatus: error > degraded > pending > terminating > healthy > unknown", () => {
    expect(worstStatus(["healthy", "unknown", "pending", "terminating"])).toBe("pending");
    expect(worstStatus(["degraded", "error", "pending"])).toBe("error");
    expect(worstStatus(["unknown", "healthy"])).toBe("healthy");
    expect(worstStatus([])).toBe("unknown");
  });

  it("unknown 과 terminating 은 문제로 세지 않는다", () => {
    expect((["error", "degraded", "pending"] as Status[]).every(isProblem)).toBe(true);
    expect((["unknown", "healthy", "terminating"] as Status[]).some(isProblem)).toBe(false);
  });

  it("나쁜 상태가 먼저, 같으면 이름순", () => {
    const sorted = [res("b", "Pod"), res("a", "Pod"), res("z", "Pod", "error"), res("c", "Pod", "unknown")].sort(compareByStatusThenName);
    expect(sorted.map((r) => r.name)).toEqual(["z", "a", "b", "c"]);
  });

  it("countByStatus", () => {
    expect(countByStatus([res("a", "Pod", "error"), res("b", "Pod"), res("c", "Pod")])).toMatchObject({ error: 1, healthy: 2, unknown: 0 });
  });
});

describe("filterGraph", () => {
  const nodes = [
    node("d", "Deployment"),
    node("rs-live", "ReplicaSet"),
    node("rs-old", "ReplicaSet"),
    node("rs-broken", "ReplicaSet", "degraded"),
    node("p1", "Pod"),
    node("cm", "ConfigMap", "unknown"),
    node("lonely-bad", "Pod", "error"),
    node("n1", "Node"),
  ];
  const edges: GraphEdge[] = [
    { source: "d", target: "rs-live", type: "owns" },
    { source: "d", target: "rs-old", type: "owns" },
    { source: "d", target: "rs-broken", type: "owns" },
    { source: "rs-live", target: "p1", type: "owns" },
    { source: "p1", target: "n1", type: "runsOn" },
    { source: "p1", target: "gone", type: "runsOn" },
  ];

  it("자식 Pod 이 없는 ReplicaSet 을 숨기되, 문제 상태인 것은 남긴다", () => {
    const g = filterGraph(nodes, edges, { hideEmptyReplicaSets: true, hideIsolated: false });
    const ids = g.nodes.map((n) => n.uid);
    expect(ids).not.toContain("rs-old");
    expect(ids).toContain("rs-live");
    expect(ids).toContain("rs-broken");
    expect(g.hiddenReplicaSets).toBe(1);
    expect(g.edges.some((e) => e.target === "rs-old")).toBe(false);
  });

  it("끄면 빈 ReplicaSet 도 보인다", () => {
    const g = filterGraph(nodes, edges, { hideEmptyReplicaSets: false, hideIsolated: false });
    expect(g.nodes.map((n) => n.uid)).toContain("rs-old");
    expect(g.hiddenReplicaSets).toBe(0);
  });

  it("관계 없는 리소스를 숨기되, 문제 상태인 것은 남긴다", () => {
    const g = filterGraph(nodes, edges, { hideEmptyReplicaSets: true, hideIsolated: true });
    const ids = g.nodes.map((n) => n.uid);
    expect(ids).not.toContain("cm");
    expect(ids).toContain("lonely-bad");
    expect(g.hiddenIsolated).toBe(1);
  });

  it("응답에 없는 노드를 가리키는 간선은 버린다", () => {
    const g = filterGraph(nodes, edges, { hideEmptyReplicaSets: false, hideIsolated: false });
    expect(g.edges.some((e) => e.target === "gone")).toBe(false);
  });

  it("세부 종류를 숨기되 문제 상태이거나 집중해서 보는 것은 남기고, 연결 없는 것은 네임스페이스별로 센다", () => {
    const more = [...nodes, node("cm-used", "ConfigMap"), node("cm-bad", "ConfigMap", "error"), node("svc", "Service"), node("eps", "EndpointSlice")];
    const links: GraphEdge[] = [...edges, { source: "p1", target: "cm-used", type: "uses" }, { source: "svc", target: "eps", type: "owns" }];
    const opts = { hideEmptyReplicaSets: true, hideIsolated: true, hideDetails: true };
    const g = filterGraph(more, links, opts);
    const ids = g.nodes.map((n) => n.uid);
    expect(ids).not.toContain("cm-used");
    expect(ids).toContain("cm-bad");
    expect(ids).not.toContain("svc"); // EndpointSlice 만 딸린 Service 는 연결된 것이 아니다
    expect(g.hiddenDetails).toBe(1);
    expect(g.isolatedByNamespace.get("ns")).toBe(3); // cm, svc, eps
    expect(filterGraph(more, links, { ...opts, keep: "cm-used" }).nodes.map((n) => n.uid)).toContain("cm-used");
    // 연결 없는 것까지 보면 세부 종류라도 보인다
    expect(filterGraph(more, links, { ...opts, hideIsolated: false }).nodes.map((n) => n.uid)).toContain("cm");
  });

  it("Service 와 이름이 같은 Endpoints 는 연결 없는 것으로 세지 않고 뺀다", () => {
    const pair = [node("svc", "Service"), { ...node("ep", "Endpoints"), name: "svc" }, node("alone", "Endpoints")];
    const g = filterGraph(pair, [], { hideEmptyReplicaSets: true, hideIsolated: false });
    expect(g.nodes.map((n) => n.uid)).toEqual(["svc", "alone"]);
    expect(filterGraph(pair, [], { hideEmptyReplicaSets: true, hideIsolated: true }).hiddenIsolated).toBe(2);
  });

  it("structureKey 는 상태가 바뀌어도 같고, 노드가 바뀌면 다르다", () => {
    const a = structureKey(nodes, edges);
    const sameShape = structureKey(nodes.map((n) => ({ ...n, status: "error" as const })).reverse(), [...edges].reverse());
    expect(sameShape).toBe(a);
    expect(structureKey(nodes.slice(1), edges)).not.toBe(a);
  });
});

describe("focusGraph", () => {
  const nodes = [
    node("d1", "Deployment"), node("rs1", "ReplicaSet"), node("p1", "Pod"), node("d2", "Deployment"), node("rs2", "ReplicaSet"), node("p2", "Pod"),
    node("svc", "Service"), node("eps", "EndpointSlice"), node("cm", "ConfigMap"), node("pvc", "PersistentVolumeClaim"), node("pv", "PersistentVolume"), node("n1", "Node"),
  ];
  const E = (source: string, type: GraphEdge["type"], target: string): GraphEdge => ({ source, target, type });
  const edges = [
    E("d1", "owns", "rs1"), E("rs1", "owns", "p1"), E("d2", "owns", "rs2"), E("rs2", "owns", "p2"),
    E("svc", "selects", "p1"), E("svc", "owns", "eps"), E("p1", "uses", "cm"), E("p2", "uses", "cm"), E("p1", "uses", "pvc"), E("pvc", "binds", "pv"),
    E("p1", "runsOn", "n1"), E("p2", "runsOn", "n1"),
  ];
  const ids = (uid: string) => focusGraph(nodes, edges, uid).nodes.map((n) => n.uid).sort();
  const first = ["cm", "d1", "eps", "n1", "p1", "pv", "pvc", "rs1", "svc"];

  it("어디를 골라도 이어진 것만 나오고, 같은 ConfigMap 을 쓰는 다른 워크로드로 번지지 않는다", () => {
    for (const uid of ["d1", "rs1", "p1", "svc", "eps", "pvc", "pv"]) expect(ids(uid)).toEqual(first);
    expect(ids("d2")).toEqual(["cm", "d2", "n1", "p2", "rs2"]);
  });

  it("ConfigMap 이나 Node 를 고르면 그것을 쓰는 모든 Pod 에서 시작한다", () => {
    expect(ids("cm")).toEqual(nodes.map((n) => n.uid).sort());
    expect(ids("n1")).toEqual(nodes.map((n) => n.uid).sort());
    expect(ids("없음")).toEqual([]);
  });
});

describe("그래프 배치 보조", () => {
  it("layoutEdges 는 runsOn 을 뺀다", () => {
    expect(layoutEdges([{ source: "a", target: "b", type: "runsOn" }, { source: "a", target: "c", type: "owns" }])).toEqual([{ source: "a", target: "c", type: "owns" }]);
  });

  it("toLayoutInput 은 문제 있는 노드를 앞에 둔다", () => {
    const input = toLayoutInput([node("a", "Deployment"), node("b", "Pod", "error")], []);
    expect(input.nodes.map((n) => n.id)).toEqual(["b", "a"]);
  });

  it("fitViewport: 다 들어오면 가운데에 맞춘다", () => {
    const vp = fitViewport([{ x: 0, y: 0 }, { x: 400, y: 200 }], { width: 1000, height: 600 }, { padding: 20, minZoom: 0.5, maxZoom: 1 });
    expect(vp).not.toBeNull();
    expect(vp?.zoom).toBe(1);
    expect(vp?.x).toBeCloseTo(500 - (400 + NODE_W) / 2);
    expect(vp?.y).toBeCloseTo(300 - (200 + NODE_H) / 2);
  });

  it("fitViewport: 너무 크면 최소 배율로 왼쪽 위에 맞춘다", () => {
    const vp = fitViewport([{ x: 100, y: 50 }, { x: 9000, y: 9000 }], { width: 1000, height: 600 }, { padding: 20, minZoom: 0.5, maxZoom: 1 });
    expect(vp).toEqual({ zoom: 0.5, x: 20 - 100 * 0.5, y: 20 - 50 * 0.5 });
  });

  it("fitViewport: 노드가 없으면 null", () => {
    expect(fitViewport([], { width: 100, height: 100 }, { padding: 0, minZoom: 0.1, maxZoom: 1 })).toBeNull();
  });

  it("isNodeVisible", () => {
    const pane = { width: 1000, height: 600 };
    expect(isNodeVisible({ x: 10, y: 10 }, { x: 0, y: 0, zoom: 1 }, pane)).toBe(true);
    expect(isNodeVisible({ x: 900, y: 10 }, { x: 0, y: 0, zoom: 1 }, pane)).toBe(false);
  });
});

describe("시간 범위 계산", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");

  it("기본 창은 [now - range, now]", () => {
    expect(resolveWindow({ now, rangeMs: HOUR, at: null, oldest: null })).toEqual({ from: now - HOUR, to: now, anchoredToNow: true });
  });

  it("at 이 창 안이면 창을 움직이지 않는다", () => {
    const w = resolveWindow({ now, rangeMs: HOUR, at: now - 20 * MIN, oldest: null });
    expect(w).toEqual({ from: now - HOUR, to: now, anchoredToNow: true });
  });

  it("at 이 창보다 과거면 at 을 가운데 둔다", () => {
    const at = now - 5 * HOUR;
    const w = resolveWindow({ now, rangeMs: HOUR, at, oldest: null });
    expect(w).toEqual({ from: at - 30 * MIN, to: at + 30 * MIN, anchoredToNow: false });
  });

  it("수집 시작보다 앞으로는 가지 않는다", () => {
    const oldest = now - 26 * HOUR;
    const w = resolveWindow({ now, rangeMs: 7 * 24 * HOUR, at: null, oldest });
    expect(w).toEqual({ from: oldest, to: now, anchoredToNow: true });
  });

  it("과거 창이 수집 시작에 걸리면 오른쪽으로 민다", () => {
    const oldest = now - 6 * HOUR;
    const at = oldest + 10 * MIN;
    const w = resolveWindow({ now, rangeMs: HOUR, at, oldest });
    expect(w).toEqual({ from: oldest, to: oldest + HOUR, anchoredToNow: false });
  });

  it("프리셋은 수집 범위가 닿는 데까지만 낸다", () => {
    expect(availableRanges(now, now - 26 * HOUR).map((r) => r.key)).toEqual(["15m", "1h", "6h", "24h", "7d"]);
    expect(availableRanges(now, now - 3 * HOUR).map((r) => r.key)).toEqual(["15m", "1h", "6h"]);
    expect(availableRanges(now, now - 10 * MIN).map((r) => r.key)).toEqual(["15m"]);
  });

  it("비율과 시각을 오간다", () => {
    const w = { from: 1000, to: 2000, anchoredToNow: true };
    expect(timeAtFraction(w, 0.25)).toBe(1250);
    expect(timeAtFraction(w, 2)).toBe(2000);
    expect(fractionOfTime(w, 1500)).toBe(0.5);
    expect(fractionOfTime(w, 0)).toBe(0);
  });

  it("stepCursor: LIVE 에서 왼쪽으로 한 칸, 오른쪽 끝에 닿으면 다시 LIVE", () => {
    const w = { from: now - HOUR, to: now, anchoredToNow: true };
    const step = 30_000;
    const one = stepCursor(w, null, -1, step);
    expect(one).toBe(now - 30_000);
    expect(stepCursor(w, one, -10, step)).toBe(now - 330_000);
    expect(stepCursor(w, one, 1, step)).toBeNull();
    expect(stepCursor(w, now - HOUR, -5, step)).toBe(now - HOUR);
  });

  it("snapCursor: 과거에 고정된 창에서는 오른쪽 끝에서도 LIVE 가 되지 않는다", () => {
    const w = { from: now - 3 * HOUR, to: now - 2 * HOUR, anchoredToNow: false };
    expect(snapCursor(w, now, 30_000)).toBe(now - 2 * HOUR);
  });

  it("toIso / parseTime", () => {
    expect(toIso(Date.parse("2026-11-30T10:39:39.750Z"))).toBe("2026-11-30T10:39:39Z");
    expect(parseTime("2026-11-30T10:39:39Z")).toBe(Date.parse("2026-11-30T10:39:39Z"));
    expect(parseTime("어제")).toBeNull();
    expect(parseTime(null)).toBeNull();
  });

  it("formatRelative", () => {
    expect(formatRelative(now - 2000, now)).toBe("방금");
    expect(formatRelative(now + 8000, now)).toBe("방금");
    expect(formatRelative(now - 42_000, now)).toBe("42초 전");
    expect(formatRelative(now - 3 * MIN, now)).toBe("3분 전");
    expect(formatRelative(now - 5 * HOUR, now)).toBe("5시간 전");
    expect(formatRelative(now - 50 * HOUR, now)).toBe("2일 전");
    expect(formatRelative(now + 10 * MIN, now)).toBe("10분 후");
  });
});

describe("리소스 목록", () => {
  const items = [res("web", "Deployment"), res("web-1", "Pod"), res("web-2", "Pod", "error"), res("db-0", "Pod", "pending"), res("cfg", "ConfigMap", "unknown")];

  it("이름·종류·상태로 거른다", () => {
    expect(filterResources(items, { kinds: [], statuses: [], q: "WEB" }).map((r) => r.name)).toEqual(["web", "web-1", "web-2"]);
    expect(filterResources(items, { kinds: ["Pod"], statuses: ["error", "pending"], q: "" }).map((r) => r.name)).toEqual(["web-2", "db-0"]);
    expect(filterResources(items, { kinds: [], statuses: [], q: "  " })).toHaveLength(items.length);
  });

  it("종류별로 묶고, 문제 있는 종류와 나쁜 상태를 위로 올린다", () => {
    const rows = buildRows(items);
    expect(rows.map((r) => (r.type === "group" ? `[${r.kind} ${r.count}/${r.problems}]` : r.resource.name))).toEqual([
      "[Pod 3/2]",
      "web-2",
      "db-0",
      "web-1",
      "[Deployment 1/0]",
      "web",
      "[ConfigMap 1/0]",
      "cfg",
    ]);
  });
});

describe("URL 상태", () => {
  it("기본값", () => {
    const s = parseUrlState(new URLSearchParams(""));
    expect(s).toMatchObject({ namespace: null, at: null, atMs: null, range: "1h", uid: null, tab: "graph", q: "", problemsOnly: false, showEmptyRs: false, allChanges: false, includeInfo: false });
    expect(s.kinds).toEqual([]);
  });

  it("모르는 값은 버리고 at 은 정규화한다", () => {
    const s = parseUrlState(new URLSearchParams("at=2026-11-30T10:39:39.500Z&range=3w&tab=logs&kind=Pod,Gadget&status=error,weird&problems=1"));
    expect(s.at).toBe("2026-11-30T10:39:39Z");
    expect(s.range).toBe("1h");
    expect(s.tab).toBe("graph");
    expect(s.kinds).toEqual(["Pod"]);
    expect(s.statuses).toEqual(["error"]);
    expect(s.problemsOnly).toBe(true);
    expect(parseUrlState(new URLSearchParams("at=garbage")).at).toBeNull();
  });

  it("기본값으로 돌아가면 URL 에서 지운다", () => {
    const sp = patchSearchParams(new URLSearchParams("tab=events&range=6h&uid=u1&q=api"), { tab: "graph", range: "1h", uid: null, q: "" });
    expect(sp.toString()).toBe("");
  });

  it("carrySearch 는 네임스페이스·시각·범위만 옮긴다", () => {
    const state = parseUrlState(new URLSearchParams("namespace=shop&at=2026-11-30T10:00:00Z&range=6h&uid=u1&tab=events&q=x"));
    expect(carrySearch(state)).toBe("?namespace=shop&at=2026-11-30T10%3A00%3A00Z&range=6h");
    expect(carrySearch(state, { namespace: "payments", uid: "u2" })).toBe("?namespace=payments&at=2026-11-30T10%3A00%3A00Z&range=6h&uid=u2");
  });
});

describe("mergeTrouble", () => {
  const ref = { uid: "u", kind: "Pod" as const, namespace: "ns", name: "p" };
  const ev = (id: string, ts: string, severity: "INFO" | "WARN"): KubeEvent => ({ id, ts, firstTs: null, count: 1, severity, reason: "BackOff", message: "", component: "kubelet", object: ref });
  const ch = (id: string, observedAt: string, prevStatus: Status | null, status: Status, change: Change["change"] = "Updated"): Change => ({ id, observedAt, change, resource: ref, status, reason: "", prevStatus });

  it("WARN 이벤트와 나쁜 상태로 바뀐 변화만, 최신순으로", () => {
    const out = mergeTrouble(
      [ev("e1", "2026-11-30T10:00:00Z", "WARN"), ev("e2", "2026-11-30T10:05:00Z", "INFO")],
      [
        ch("c1", "2026-11-30T10:03:00Z", "healthy", "error"),
        ch("c2", "2026-11-30T10:04:00Z", "error", "healthy"),
        ch("c3", "2026-11-30T10:06:00Z", "error", "error"),
        ch("c4", "2026-11-30T10:07:00Z", "pending", "pending", "Deleted"),
        ch("c5", "2026-11-30T09:00:00Z", null, "pending", "Created"),
      ],
      10,
    );
    expect(out.map((t) => t.key)).toEqual(["c:c1", "e:e1", "c:c5"]);
  });

  it("같은 워크로드에서 잇따라 일어난 일만 묶고, 사이가 벌어지거나 워크로드가 다르면 나눈다", () => {
    const dep = { uid: "dep", kind: "Deployment" as const, namespace: "ns", name: "web" };
    const at = (id: string, time: string, uid: string, root?: typeof dep): Change => ({ ...ch(id, `2026-11-30T${time}Z`, "healthy", "degraded"), resource: { ...ref, uid }, ...(root ? { root } : {}) });
    const changes = [
      at("5", "10:20:00", "pod-2", dep),
      at("4", "10:15:00", "dep"), // 맨 위 자신의 변화에는 root 가 없다
      at("other", "10:14:00", "x"),
      at("3", "10:06:00", "pod-1", dep),
      at("2", "09:30:00", "pod-0", dep),
    ];
    const groups = groupTrouble(mergeTrouble([], changes, Infinity), 10);
    expect(groups.map((g) => g.items.map((t) => t.key))).toEqual([["c:5", "c:4", "c:3"], ["c:other"], ["c:2"]]);
    expect(groups[0]).toMatchObject({ key: "c:3", root: dep, latest: { key: "c:5" }, first: { key: "c:3" } });
    expect(groupTrouble(mergeTrouble([], changes, Infinity), 1)).toHaveLength(1);
  });
});
