import { isLensKind } from "./lens";
import { describe, expect, it } from "vitest";
import type { EdgeType, GraphEdge, GraphNode, Kind } from "../api/types";
import { TREE_INDENT, laneLayout } from "../features/explorer/lanes";
import { NODE_H, NODE_W } from "../features/explorer/layout";
import { detailBlocks } from "./detail";
import { filterGraph, focusGraph } from "./graph";
import { KIND_ORDER, KIND_SHORT } from "./kinds";
import { kindShape } from "./kindShape";
import { HIDE_WHEN_EMPTY, expiryCell, groupOfKind } from "./resourceTable";

const n = (uid: string, kind: Kind): GraphNode => ({ uid, kind, namespace: "db", name: uid, status: "healthy", reason: "" });
const e = (source: string, type: EdgeType, target: string): GraphEdge => ({ source, target, type });

describe("종류 목록", () => {
  it("모든 종류가 순서에 있고, Endpoints 말고는 메뉴에도 있다", () => {
    expect([...KIND_ORDER].sort()).toEqual(Object.keys(KIND_SHORT).sort());
    expect(KIND_ORDER.filter((k) => groupOfKind(k) === null)).toEqual(["Endpoints"]);
  });
  it("종류마다 윤곽이 다르다", () => {
    for (const [w, h] of [[220, 56], [34, 20]] as const) {
      const seen = new Map<string, Kind>();
      // 렌즈 종류(생태계 프로젝트)는 기본 윤곽을 함께 쓴다
      for (const k of KIND_ORDER.filter((k) => !isLensKind(k))) {
        const { body, back, lines } = kindShape(k, w, h);
        const key = JSON.stringify([body, back, lines]);
        expect(seen.get(key), `${k} (${w}x${h})`).toBeUndefined();
        seen.set(key, k);
      }
    }
  });
  it("Ingress 탭은 하나도 없어도 보인다", () => expect(HIDE_WHEN_EMPTY.has("Ingress")).toBe(false));
});

describe("DB Cluster 와 PodDisruptionBudget", () => {
  const nodes = [n("pg", "Cluster"), n("pod", "Pod"), n("pvc", "PersistentVolumeClaim"), n("pdb", "PodDisruptionBudget"), n("svc", "Service"), n("dep", "Deployment"), n("web", "Pod"), n("node", "Node")];
  const edges = [
    e("pg", "owns", "pod"), e("pg", "owns", "pvc"), e("pg", "owns", "pdb"), e("pg", "owns", "svc"), e("svc", "selects", "pod"), e("pod", "uses", "pvc"),
    e("pdb", "protects", "pod"), e("dep", "owns", "web"), e("pod", "runsOn", "node"), e("web", "runsOn", "node"),
  ];
  const focused = (uid: string) => focusGraph(nodes, edges, uid).nodes.map((x) => x.uid).sort();

  it("어디서 시작해도 같은 DB 로 이어지고 다른 앱으로 번지지 않는다", () => {
    for (const uid of ["pg", "pod", "pdb", "svc"]) expect(focused(uid), uid).toEqual(["node", "pdb", "pg", "pod", "pvc", "svc"]);
  });
  it("PDB 는 세부 종류로 숨긴다", () => {
    const out = filterGraph(nodes, edges, { hideEmptyReplicaSets: true, hideIsolated: true, hideDetails: true });
    expect(out.nodes.map((x) => x.uid).sort()).toEqual(["dep", "node", "pg", "pod", "svc", "web"]);
  });
  it("네임스페이스의 모든 Pod 를 고르는 PDB 는 Node 상자 오른쪽에 놓이고, 자리가 겹치지 않는다", () => {
    const { positions, lanes } = laneLayout(nodes, [...edges, e("pdb", "protects", "web")]);
    const lane = lanes.find((l) => l.kind === "node");
    expect(positions.get("pdb")?.x ?? 0).toBeGreaterThan((lane?.x ?? Infinity) + (lane?.width ?? 0));
    const spots = [...positions].filter(([uid]) => uid !== "node").map(([, p]) => `${p.x},${p.y}`);
    expect(new Set(spots).size).toBe(spots.length);
  });
});

it("끝나서 Pod 가 없는 Workflow 는 그래프에서 숨기고, Pod 가 있으면 보인다", () => {
  const out = filterGraph([n("done", "Workflow"), n("running", "Workflow"), n("step", "Pod")], [e("running", "owns", "step")], { hideEmptyReplicaSets: true, hideIsolated: true });
  expect(out.nodes.map((x) => x.uid)).toEqual(["running", "step"]);
});

it("소유 단계가 깊어져도 겹치지 않는다 (KServe 의 Deployment 와 HPA, CNPG 의 Service)", () => {
  const nodes = [n("isvc", "InferenceService"), n("dep", "Deployment"), n("rs", "ReplicaSet"), n("rs-old", "ReplicaSet"), n("pod", "Pod"), n("hpa", "HorizontalPodAutoscaler"), n("pg", "Cluster"), n("pg-pod", "Pod"), n("svc", "Service"), n("eps", "EndpointSlice")];
  const edges = [
    e("isvc", "owns", "dep"), e("isvc", "owns", "hpa"), e("dep", "owns", "rs"), e("dep", "owns", "rs-old"), e("rs", "owns", "pod"), e("hpa", "scales", "dep"),
    e("pg", "owns", "pg-pod"), e("pg", "owns", "svc"), e("svc", "owns", "eps"), e("svc", "selects", "pg-pod"),
  ];
  const { positions } = laneLayout(nodes, edges);
  const at = (uid: string) => positions.get(uid) ?? { x: NaN, y: NaN };
  for (const a of nodes) {
    for (const b of nodes) {
      if (a.uid >= b.uid) continue;
      const apart = Math.abs(at(a.uid).x - at(b.uid).x) >= NODE_W || Math.abs(at(a.uid).y - at(b.uid).y) >= NODE_H;
      expect(apart, `${a.uid} 와 ${b.uid}`).toBe(true);
    }
  }
  expect(at("eps").x - at("svc").x).toBe(TREE_INDENT);
  expect(at("rs").x - at("dep").x).toBe(TREE_INDENT);
});

describe("새 종류의 상세", () => {
  const rows = (kind: string, detail: unknown, id: string) => (detailBlocks(kind, detail).find((b) => b.id === id)?.groups ?? []).flatMap((g) => g.rows).map((r) => `${r.key}=${r.value}`);

  it("빈 선택자와 선택자 없음을 구별한다", () => {
    expect(rows("PodDisruptionBudget", { spec: { minAvailable: 1, selector: {} } }, "pdb")).toContain("선택자=네임스페이스의 모든 Pod");
    expect(rows("PodDisruptionBudget", { spec: {} }, "pdb")).toContain("선택자=없음 (보호하는 Pod 없음)");
  });
  it("할당량, Ingress, GRPCRoute 를 읽기 좋게 보여 준다", () => {
    expect(rows("ResourceQuota", { status: { hard: { pods: "10" }, used: { pods: "3" } } }, "quota")).toEqual(["pods=3 / 10"]);
    expect(rows("Ingress", { spec: { tlsHosts: ["a.example"], rules: [{ host: "a.example", http: { paths: [{ path: "/api", backend: { service: { name: "web", port: { number: 80 } } } }] } }] } }, "ingress")).toEqual(["TLS 호스트=a.example", "/api=web:80"]);
    expect(rows("GRPCRoute", { spec: { rules: [{ matches: [{ method: { service: "shop.Cart" } }], backendRefs: [{ name: "cart", port: 50051 }] }] } }, "route")).toContain("조건=shop.Cart/모든 메서드");
  });
  it("뺄 수 있는 Pod 가 없거나 끝난 워크플로의 조건은 나쁜 것으로 칠하지 않는다", () => {
    const conditions = ["DisruptionAllowed", "PodRunning", "Stopped"].map((type) => ({ type, status: "False" }));
    const shown = detailBlocks("Workflow", { status: { conditions } }).find((b) => b.id === "conditions")?.groups.flatMap((g) => g.rows) ?? [];
    expect(shown.map((r) => r.tone)).toEqual([undefined, undefined, undefined]);
  });
  it("인증서 만료가 가까우면 강조한다", () => {
    const now = Date.parse("2026-12-01T00:00:00Z");
    expect(expiryCell("2027-02-01T00:00:00Z", now)).toMatchObject({ text: "62일 뒤" });
    expect(expiryCell("2027-02-01T00:00:00Z", now).tone).toBeUndefined();
    expect(expiryCell("2026-12-05T00:00:00Z", now)).toMatchObject({ text: "4일 뒤", tone: "warn" });
    expect(expiryCell("2026-11-30T00:00:00Z", now)).toMatchObject({ text: "만료됨", tone: "warn" });
    expect(expiryCell(undefined, now).sort).toBeNull();
  });
});
