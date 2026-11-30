import { describe, expect, it } from "vitest";
import type { ChangesResponse, GraphResponse, NamespacesResponse, ResourceDetailResponse, ResourcesResponse, TimelineResponse } from "../src/api/types";
import { createHandlers, MockHttpError } from "./handlers";
import { buildWorld } from "./world";

const NOW = Date.parse("2026-11-30T12:00:30Z");
const handle = createHandlers(buildWorld(NOW), () => NOW);
const get = <T,>(path: string, query = ""): T => handle(`/api/v1${path}`, new URLSearchParams(query)) as T;
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString().replace(/\.\d+Z$/, "Z");

describe("목 API", () => {
  it("구조가 결정적이다 (같은 시각이면 같은 세계)", () => {
    const a = buildWorld(NOW);
    const b = buildWorld(NOW);
    expect(a.list.map((r) => r.ref.uid)).toEqual(b.list.map((r) => r.ref.uid));
    expect(a.list.length).toBeGreaterThan(550);
  });

  it("resources: 쪽을 끝까지 넘기면 total 과 맞는다", () => {
    const first = get<ResourcesResponse>("/resources", "limit=500");
    expect(first.items).toHaveLength(500);
    expect(first.nextCursor).not.toBeNull();
    const second = get<ResourcesResponse>("/resources", `limit=500&cursor=${first.nextCursor}`);
    expect(second.nextCursor).toBeNull();
    expect(first.items.length + second.items.length).toBe(first.total);
  });

  it("at 이 답을 바꾼다: CrashLoopBackOff 는 95분 전부터다", () => {
    const now = get<ResourcesResponse>("/resources", "namespace=payments&status=error");
    expect(now.items.map((r) => r.reason)).toContain("CrashLoopBackOff");
    const before = get<ResourcesResponse>("/resources", `namespace=payments&status=error&at=${iso(120)}`);
    expect(before.items).toHaveLength(0);
    const ns = get<NamespacesResponse>("/namespaces", `at=${iso(120)}`);
    expect(ns.items.find((i) => i.namespace === "payments")?.worst).toBe("healthy");
  });

  it("graph: status 필터는 그 상태의 노드와 조상만 준다", () => {
    const g = get<GraphResponse>("/graph", "namespace=payments&status=error,degraded,pending");
    expect(g.nodes.map((n) => n.kind).sort()).toEqual(["Deployment", "Pod", "ReplicaSet"]);
    expect(g.edges.every((e) => e.type === "owns")).toBe(true);
  });

  it("graph: 네임스페이스를 주면 가리키는 Node/PV 가 함께 온다", () => {
    const g = get<GraphResponse>("/graph", "namespace=payments");
    expect(g.nodes.some((n) => n.kind === "Node" && n.namespace === "")).toBe(true);
    expect(g.nodes.some((n) => n.kind === "PersistentVolume")).toBe(true);
    const ids = new Set(g.nodes.map((n) => n.uid));
    expect(g.edges.every((e) => ids.has(e.source) && ids.has(e.target))).toBe(true);
  });

  it("changes: onlyStatus 는 상태가 그대로인 갱신을 뺀다", () => {
    const all = get<ChangesResponse>("/changes", "limit=500");
    const only = get<ChangesResponse>("/changes", "limit=500&onlyStatus=true");
    expect(only.items.length).toBeLessThan(all.items.length);
    expect(only.items.every((c) => c.change !== "Updated" || c.status !== c.prevStatus)).toBe(true);
  });

  it("resource: 소유 사슬과 관계, 그리고 지워진 리소스의 마지막 상태", () => {
    const pod = get<ResourcesResponse>("/resources", "namespace=payments&status=error").items[0];
    expect(pod).toBeDefined();
    const d = get<ResourceDetailResponse>(`/resources/${pod?.uid}`);
    expect(d.owners.map((o) => o.kind)).toEqual(["ReplicaSet", "Deployment"]);
    expect(d.related.map((r) => `${r.type}:${r.direction}`).sort()).toEqual(["runsOn:out", "selects:in"]);
    expect(d.history[0]).toMatchObject({ status: "error", reason: "CrashLoopBackOff" });

    const deleted = get<ChangesResponse>("/changes", "namespace=shop&limit=500").items.find((c) => c.change === "Deleted");
    expect(deleted).toBeDefined();
    expect(get<ResourceDetailResponse>(`/resources/${deleted?.resource.uid}`).resource.deleted).toBe(true);
  });

  it("timeline: 구간 수와 범위", () => {
    const t = get<TimelineResponse>("/timeline", `from=${iso(60)}&to=${iso(0)}&buckets=120`);
    expect(t.buckets).toHaveLength(120);
    expect(t.bucketSeconds).toBe(30);
    expect(t.buckets.reduce((n, b) => n + b.warnings, 0)).toBeGreaterThan(0);
  });

  it("오류: 없는 uid 는 404, 잘못된 시각은 400", () => {
    expect(() => get("/resources/nope")).toThrowError(MockHttpError);
    try {
      get("/namespaces", "at=yesterday");
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({ status: 400, code: "bad_request" });
    }
  });
});
