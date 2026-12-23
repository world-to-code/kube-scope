import { describe, expect, it } from "vitest";
import type { EdgeType, GraphEdge, GraphNode, Kind, Status } from "../../api/types";
import { KIND_ORDER } from "../../lib/kinds";
import { kindShape } from "../../lib/kindShape";
import { LANE_HEADER, elbowPath, laneLayout, packColumns } from "./lanes";
import { NODE_H, NODE_W } from "./layout";

const n = (uid: string, kind: Kind, status: Status = "healthy"): GraphNode => ({ uid, kind, namespace: kind === "Node" ? "" : "shop", name: uid, status, reason: "" }) as GraphNode;
const e = (source: string, type: EdgeType, target: string): GraphEdge => ({ source, target, type });

const NODES = [
  n("n1", "Node"), n("n2", "Node"),
  n("web", "Deployment"), n("web-rs", "ReplicaSet"), n("web-a", "Pod"), n("web-b", "Pod"),
  n("svc", "Service"), n("eps", "EndpointSlice"),
  n("agent", "DaemonSet"), n("agent-1", "Pod"), n("agent-2", "Pod"),
  n("static", "Pod"), n("waiting", "Pod", "pending"),
  n("pvc", "PersistentVolumeClaim"), n("pv", "PersistentVolume"),
];
const EDGES = [
  e("web", "owns", "web-rs"), e("web-rs", "owns", "web-a"), e("web-rs", "owns", "web-b"),
  e("svc", "selects", "web-a"), e("svc", "selects", "web-b"), e("svc", "owns", "eps"),
  e("agent", "owns", "agent-1"), e("agent", "owns", "agent-2"), e("n1", "owns", "static"),
  e("web-a", "runsOn", "n1"), e("web-b", "runsOn", "n2"), e("agent-1", "runsOn", "n1"), e("agent-2", "runsOn", "n2"), e("static", "runsOn", "n1"),
  e("pvc", "binds", "pv"),
];

describe("Node 상자 배치", () => {
  const { positions, lanes, frames, gutters } = laneLayout(NODES, EDGES);
  const gutterX = gutters.get("web-a") ?? NaN;
  const at = (uid: string) => positions.get(uid) ?? { x: NaN, y: NaN };
  const laneOf = (uid: string) => lanes.find((l) => at(uid).x >= l.x && at(uid).x + NODE_W <= l.x + l.width && at(uid).y >= l.y && at(uid).y + NODE_H <= l.y + l.height)?.id;

  it("모든 리소스가 자리를 갖고, 서로도 머리글과도 겹치지 않는다", () => {
    expect([...positions.keys()].sort()).toEqual(NODES.map((x) => x.uid).sort());
    const list = NODES.filter((x) => x.kind !== "Node").map((x) => at(x.uid));
    list.forEach((a, i) => {
      expect(a.y).toBeGreaterThanOrEqual(LANE_HEADER);
      list.slice(i + 1).forEach((b) => expect(Math.abs(a.x - b.x) >= NODE_W || Math.abs(a.y - b.y) >= NODE_H).toBe(true));
    });
  });

  it("Pod 는 자기 Node 상자 안에, 워크로드는 상자 밖 왼쪽에 놓인다", () => {
    expect(["web-a", "agent-1", "static"].map(laneOf)).toEqual(["n1", "n1", "n1"]);
    expect(["web-b", "agent-2"].map(laneOf)).toEqual(["n2", "n2"]);
    expect(laneOf("waiting")).toBe("lane:unassigned");
    for (const uid of ["web", "web-rs", "svc", "eps", "agent"]) {
      expect(laneOf(uid)).toBeUndefined();
      expect(at(uid).x + NODE_W).toBeLessThanOrEqual(gutterX);
    }
    expect(lanes.map((l) => [l.id, l.count])).toEqual([["lane:unassigned", 1], ["n1", 3], ["n2", 2], ["lane:aside", 2]]);
  });

  it("워크로드와 첫 Pod 는 같은 높이, Pod 마다 행이 다르다", () => {
    expect(at("web").y).toBe(at("web-rs").y);
    expect(at("web-rs").y).toBe(at("web-a").y);
    expect(at("agent").y).toBe(at("agent-1").y);
    const ys = NODES.filter((x) => x.kind === "Pod").map((x) => at(x.uid).y);
    expect(new Set(ys).size).toBe(ys.length);
  });

  it("문제 있는 묶음이 맨 위, EndpointSlice 는 Service 바로 아래, PV 는 PVC 옆", () => {
    expect(at("waiting").y).toBe(Math.min(...NODES.filter((x) => x.kind === "Pod").map((x) => at(x.uid).y)));
    expect(at("eps").y).toBeGreaterThan(at("svc").y);
    expect(at("eps").x).toBeGreaterThan(at("svc").x);
    expect(at("pv").y).toBe(at("pvc").y);
    expect(laneOf("pv")).toBe("lane:aside");
  });

  it("입력 순서가 달라도 같은 그림이고, 빈 입력이나 서로 물린 소유 관계에도 멈추지 않는다", () => {
    const again = laneLayout([...NODES].reverse(), [...EDGES].reverse());
    for (const x of NODES) expect(again.positions.get(x.uid)).toEqual(at(x.uid));
    expect(frames).toEqual([]); // 네임스페이스가 하나면 바깥 상자가 없다
    expect(laneLayout([], []).lanes).toEqual([]);
    const loop = laneLayout([n("a", "ReplicaSet"), n("b", "ReplicaSet")], [e("a", "owns", "b"), e("b", "owns", "a")]);
    expect(loop.positions.size).toBe(2);
  });
});

describe("네임스페이스 상자", () => {
  const ns = (x: GraphNode, namespace: string): GraphNode => ({ ...x, namespace });
  const nodes = [
    n("n1", "Node"), n("idle", "Node"),
    ns(n("a-pod", "Pod"), "a"), ns(n("a-cm", "ConfigMap"), "a"), ns(n("a-pvc", "PersistentVolumeClaim"), "a"), ns(n("pv", "PersistentVolume"), ""),
    ns(n("b-pod", "Pod", "error"), "b"),
    ns(n("c-dep", "Deployment"), "c"),
  ];
  const edges = [e("a-pod", "runsOn", "n1"), e("b-pod", "runsOn", "n1"), e("a-pod", "uses", "a-cm"), e("a-pod", "uses", "a-pvc"), e("a-pvc", "binds", "pv")];
  const { positions, lanes, frames, exits } = laneLayout(nodes, edges);
  const frameOf = (uid: string) => {
    const p = positions.get(uid) ?? { x: NaN, y: NaN };
    return frames.find((f) => p.x >= f.x && p.x + NODE_W <= f.x + f.width && p.y >= f.y && p.y + NODE_H <= f.y + f.height)?.namespace;
  };

  it("모두 자기 네임스페이스 상자 안에 있고, 상자끼리 겹치지 않는다", () => {
    expect([...positions.keys()].sort()).toEqual(nodes.map((x) => x.uid).sort());
    for (const x of nodes) if (x.namespace) expect(frameOf(x.uid)).toBe(x.namespace);
    expect(frameOf("pv")).toBe("a"); // PV 는 그것을 쓰는 PVC 옆에
    frames.forEach((f, i) =>
      frames.slice(i + 1).forEach((g) => expect(f.x + f.width <= g.x || g.x + g.width <= f.x || f.y + f.height <= g.y || g.y + g.height <= f.y).toBe(true)),
    );
  });

  it("문제 있는 네임스페이스가 먼저, 쉬는 Node 는 맨 뒤의 클러스터 범위에", () => {
    expect(frames.map((f) => f.namespace)).toEqual(["b", "a", "c", ""]);
    expect(lanes.filter((l) => l.node?.uid === "n1")).toHaveLength(2);
    expect(new Set(lanes.map((l) => l.id)).size).toBe(lanes.length);
    expect(frameOf("idle")).toBe("");
  });

  it("Pod 가 쓰는 것은 Node 상자 오른쪽에 놓인다", () => {
    const exit = exits.get("a-pod") ?? NaN;
    for (const uid of ["a-cm", "a-pvc"]) expect(positions.get(uid)?.x).toBeGreaterThan(exit);
    expect(positions.get("pv")?.y).toBeGreaterThan(positions.get("a-pvc")?.y ?? Infinity); // PVC 바로 아래에 들여서
    expect(positions.get("pv")?.x).toBeGreaterThan(positions.get("a-pvc")?.x ?? Infinity);
    expect(positions.get("a-cm")?.y).not.toBe(positions.get("a-pvc")?.y);
  });

  it("많은 상자는 여러 열로 나눠 화면 비율에 가깝게 쌓는다", () => {
    const spots = packColumns(Array.from({ length: 24 }, () => ({ width: 1000, height: 600 })));
    const w = Math.max(...spots.map((s) => s.x + s.width));
    const h = Math.max(...spots.map((s) => s.y + s.height));
    expect(w / h).toBeGreaterThan(1);
    expect(w / h).toBeLessThan(2.6);
    expect(packColumns([])).toEqual([]);
  });
});

describe("선과 도형", () => {
  it("높이가 같으면 곧은 선, 다르면 정한 자리에서 꺾인다", () => {
    expect(elbowPath(0, 10, 100, 10, 50)).toBe("M0 10H100");
    expect(elbowPath(0, 0, 100, 40, 50)).toBe("M0 0H42Q50 0 50 8V32Q50 40 58 40H100");
  });

  it("종류마다 윤곽이 모두 다르다 (큰 노드와 작은 배지 모두)", () => {
    for (const [w, h] of [[264, 68], [22, 14]] as const) {
      // 생태계 종류(렌즈)까지 모두 윤곽이 다르다: 렌즈는 표의 shape 를 빌리고 표시 줄의 개수로 나뉜다
      const outlines = KIND_ORDER.map((k) => JSON.stringify({ ...kindShape(k, w, h), padL: 0, padR: 0 }));
      expect(new Set(outlines).size).toBe(KIND_ORDER.length);
      for (const o of outlines) expect(o).not.toMatch(/NaN|undefined/);
    }
  });
});

describe("생태계 리소스 자리", () => {
  const nodes = [
    n("n1", "Node"), n("api", "Deployment"), n("api-rs", "ReplicaSet"), n("api-a", "Pod"), n("svc", "Service"), n("eps", "EndpointSlice"),
    n("gw", "Gateway.networking.istio.io"), n("vs", "VirtualService"), n("dr", "DestinationRule"), n("sm", "ServiceMonitor"),
  ];
  const edges = [
    e("api", "owns", "api-rs"), e("api-rs", "owns", "api-a"), e("api-a", "runsOn", "n1"), e("svc", "selects", "api-a"), e("svc", "owns", "eps"),
    e("gw", "routes", "vs"), e("vs", "routes", "svc"), e("dr", "refers", "svc"), e("sm", "selects", "svc"),
  ];
  const { positions } = laneLayout(nodes, edges);
  const at = (uid: string) => positions.get(uid) ?? { x: NaN, y: NaN };

  it("경로 사슬은 한 줄로: 입구 오른쪽에 경로 규칙", () => {
    expect(at("vs").y).toBe(at("gw").y);
    expect(at("vs").x).toBeGreaterThan(at("gw").x);
  });

  it("Service 만 가리키는 것은 그 Service 밑에 들여 놓는다", () => {
    for (const uid of ["dr", "sm"]) {
      expect(at(uid).y).toBeGreaterThan(at("svc").y);
      expect(at(uid).x).toBeGreaterThan(at("svc").x);
    }
  });
});
