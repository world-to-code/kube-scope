import { describe, expect, it } from "vitest";
import type { EdgeType, GraphEdge, GraphNode, Kind } from "../api/types";
import { TREE_INDENT, corridor, laneLayout } from "../features/explorer/lanes";
import { detailBlocks } from "./detail";
import { filterGraph, focusGraph } from "./graph";

const n = (uid: string, kind: Kind, namespace = "shop"): GraphNode => ({ uid, kind, namespace, name: uid, status: "healthy", reason: "" });
const e = (source: string, type: EdgeType, target: string): GraphEdge => ({ source, target, type });

const nodes = [
  n("gw", "Gateway", "ingress"), n("route", "HTTPRoute"), n("route2", "HTTPRoute", "other"), n("svc", "Service"), n("svc2", "Service", "other"),
  n("dep", "Deployment"), n("rs", "ReplicaSet"), n("pod", "Pod"), n("pod2", "Pod", "other"), n("hpa", "HorizontalPodAutoscaler"), n("sa", "ServiceAccount"), n("ns", "Namespace", ""),
];
const edges = [
  e("gw", "routes", "route"), e("gw", "routes", "route2"), e("route", "routes", "svc"), e("route2", "routes", "svc2"),
  e("svc", "selects", "pod"), e("svc2", "selects", "pod2"), e("dep", "owns", "rs"), e("rs", "owns", "pod"), e("hpa", "scales", "dep"), e("pod", "uses", "sa"),
];
const focused = (uid: string) => focusGraph(nodes, edges, uid).nodes.map((x) => x.uid).sort();

describe("새 종류의 집중 보기", () => {
  const app = ["dep", "gw", "hpa", "pod", "route", "rs", "sa", "svc"];
  it("앱의 어디서 시작해도 들어오는 경로, HPA, ServiceAccount 까지 이어지고 다른 앱으로 번지지 않는다", () => {
    for (const uid of ["route", "svc", "dep", "pod", "hpa", "sa"]) expect(focused(uid), uid).toEqual(app);
  });
  it("Gateway 는 모든 경로와 그 Service 까지만 보여 준다", () => {
    expect(focused("gw")).toEqual(["gw", "route", "route2", "svc", "svc2"]);
  });
});

it("Namespace 는 그래프에서 빼고, ServiceAccount 는 세부 종류로 숨긴다", () => {
  const out = filterGraph(nodes, edges, { hideEmptyReplicaSets: true, hideIsolated: true, hideDetails: true });
  const shown = out.nodes.map((x) => x.uid);
  expect(shown).not.toContain("ns");
  expect(shown).not.toContain("sa");
  expect(shown).toEqual(expect.arrayContaining(["gw", "route", "svc", "hpa"]));
  expect(out.hiddenIsolated).toBe(0);
});

it("Gateway 의 네임스페이스만 골라 Pod 가 하나도 없어도 경로를 숨기지 않는다", () => {
  const only = nodes.filter((x) => ["gw", "route", "route2"].includes(x.uid));
  const out = filterGraph(only, edges, { hideEmptyReplicaSets: true, hideIsolated: true, hideDetails: true });
  expect(out.nodes.map((x) => x.uid).sort()).toEqual(["gw", "route", "route2"]);
  expect(out.edges).toHaveLength(2);
});

it("HPA 는 워크로드 바로 밑에 들여서 놓고, 어떤 자리도 겹치지 않는다", () => {
  const shop = nodes.filter((x) => x.namespace === "shop");
  const { positions } = laneLayout(shop, edges);
  const dep = positions.get("dep");
  const hpa = positions.get("hpa");
  expect(hpa?.x).toBe((dep?.x ?? 0) + TREE_INDENT);
  expect(hpa?.y).toBeGreaterThan(dep?.y ?? 0);
  const spots = shop.map((x) => positions.get(x.uid));
  expect(spots.every(Boolean)).toBe(true);
  expect(new Set(spots.map((p) => `${p?.x},${p?.y}`)).size).toBe(shop.length);
});

it("다른 네임스페이스로 가는 선은 출발과 도착 상자 말고는 어떤 상자도 지나지 않는다", () => {
  const spaces = Array.from({ length: 12 }, (_, i) => `ns${i}`);
  const routes = spaces.flatMap((ns, i) => Array.from({ length: (i % 3) + 1 }, (_, j) => n(`${ns}-${j}`, "HTTPRoute", ns)));
  const gw = n("gw", "Gateway", "m-ingress");
  const { frames, positions } = laneLayout([gw, ...routes], routes.map((r) => e("gw", "routes", r.uid)));
  const from = positions.get("gw") ?? { x: 0, y: 0 };
  for (const r of routes) {
    const to = positions.get(r.uid) ?? { x: 0, y: 0 };
    const via = corridor(frames, from, to) ?? [];
    expect(via.length, r.uid).toBeGreaterThan(0);
    const first = via[0] ?? [0, 0];
    const last = via[via.length - 1] ?? [0, 0];
    const path = [[from.x, first[1]] as const, ...via, [to.x, last[1]] as const];
    const others = frames.filter((f) => f.namespace !== gw.namespace && f.namespace !== r.namespace);
    for (let i = 1; i < path.length; i += 1) {
      const [ax, ay] = path[i - 1] ?? [0, 0];
      const [bx, by] = path[i] ?? [0, 0];
      const hit = others.find((f) => Math.max(ax, bx) > f.x && Math.min(ax, bx) < f.x + f.width && Math.max(ay, by) > f.y && Math.min(ay, by) < f.y + f.height);
      expect(hit?.namespace, `${r.uid} 의 ${i}번째 구간`).toBeUndefined();
    }
  }
});

describe("새 종류의 상세", () => {
  const rows = (kind: Kind, detail: unknown, id: string) => detailBlocks(kind, detail).find((b) => b.id === id)?.groups.flatMap((g) => g.rows.map((r) => `${r.key}=${r.value}`)) ?? [];
  it("HTTPRoute 는 조건과 보내는 곳을 보여 준다", () => {
    const detail = { spec: { hostnames: ["a.example"], rules: [{ matches: [{ path: { type: "PathPrefix", value: "/api" }, headers: ["X-Key"] }], backendRefs: [{ name: "web", port: 80 }] }] } };
    expect(rows("HTTPRoute", detail, "route")).toEqual(["호스트=a.example", "조건=/api, 헤더 X-Key", "보내는 곳=web:80"]);
  });
  it("HPA 는 목표를 보여 주고, 최대에 닿지 않은 것을 나쁜 조건으로 보지 않는다", () => {
    const detail = {
      spec: { minReplicas: 1, maxReplicas: 5, scaleTargetRef: { kind: "Deployment", name: "web" }, metrics: [{ type: "Resource", name: "cpu", target: { averageUtilization: 80 } }] },
      status: { currentReplicas: 2, desiredReplicas: 2, conditions: [{ type: "ScalingLimited", status: "False", reason: "DesiredWithinRange" }] },
    };
    expect(rows("HorizontalPodAutoscaler", detail, "hpa")).toContain("cpu=평균 사용률 80%");
    const cond = detailBlocks("HorizontalPodAutoscaler", detail).find((b) => b.id === "conditions");
    expect(cond?.groups[0]?.rows[0]?.tone).toBeUndefined();
  });
  it("ServiceAccount 의 어노테이션은 없다고 하지 않고 수집하지 않는다고 말한다", () => {
    expect(detailBlocks("ServiceAccount", { meta: {} }).find((b) => b.id === "annotations")?.empty).toContain("수집하지 않습니다");
  });
});
