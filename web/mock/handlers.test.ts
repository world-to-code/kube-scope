import { describe, expect, it } from "vitest";
import type { ChangesResponse, Fix, FixPull, FixReview, FixTalk, GraphResponse, NamespacesResponse, QuarantineResponse, ResourceDetailResponse, ResourcesResponse, RolloutsResponse, StoryResponse, TimelineResponse } from "../src/api/types";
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

  it("changes: 배포로 새 Pod 가 뜨는 과정과 잠깐 흔들린 것은 장애와 가른다", () => {
    const items = get<ChangesResponse>("/changes", "limit=500&onlyStatus=true").items;
    const born = items.filter((c) => c.resource.name.startsWith("catalog-") && c.status === "pending");
    expect(born.length).toBeGreaterThan(0);
    expect(born.every((c) => c.transient && c.phase === "rollout")).toBe(true);
    const flaps = items.filter((c) => c.resource.name.startsWith("cart-") && c.status === "degraded" && c.resource.kind === "Pod");
    expect(flaps.some((c) => c.phase === "brief")).toBe(true);
    expect(items.filter((c) => c.reason === "CrashLoopBackOff").every((c) => !c.transient)).toBe(true);
  });

  it("resource: 소유 사슬과 관계, 그리고 지워진 리소스의 마지막 상태", () => {
    const pod = get<ResourcesResponse>("/resources", "namespace=payments&status=error").items[0];
    expect(pod).toBeDefined();
    const d = get<ResourceDetailResponse>(`/resources/${pod?.uid}`);
    expect(d.owners.map((o) => o.kind)).toEqual(["ReplicaSet", "Deployment"]);
    expect(d.related.map((r) => `${r.type}:${r.direction}`).sort()).toEqual(["protects:in", "protects:in", "runsOn:out", "selects:in"]); // 결제의 PeerAuthentication(STRICT)과 checkout-api 의 AuthorizationPolicy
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

describe("summary", () => {
  it("만드는 모든 종류에 표의 열을 채울 요약이 있다", () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    const handle = createHandlers(buildWorld(now), () => now);
    const all = handle("/api/v1/resources", new URLSearchParams({ limit: "500" })) as ResourcesResponse;
    const more = handle("/api/v1/resources", new URLSearchParams({ limit: "500", cursor: all.nextCursor ?? "" })) as ResourcesResponse;
    const items = [...all.items, ...more.items];
    const byKind = new Map<string, typeof items>();
    for (const r of items) byKind.set(r.kind, [...(byKind.get(r.kind) ?? []), r]);

    for (const r of items) {
      expect(r.summary, `${r.kind} ${r.name}`).toBeTruthy();
      expect(Date.parse(r.summary?.createdAt ?? ""), `${r.kind} ${r.name} createdAt`).toBeLessThanOrEqual(now);
    }
    const need: Record<string, string[]> = {
      Pod: ["ready", "desired", "restarts", "images", "phase"],
      Deployment: ["ready", "desired", "upToDate", "available"],
      ReplicaSet: ["ready", "desired"],
      StatefulSet: ["ready", "desired"],
      DaemonSet: ["ready", "desired", "upToDate", "available"],
      Job: ["succeeded", "failed"],
      Service: ["type", "clusterIP"],
      EndpointSlice: ["ready", "desired"],
      ConfigMap: ["keys"],
      PersistentVolumeClaim: ["phase", "storageClass"],
      PersistentVolume: ["phase", "storageClass"],
      Node: ["cpu", "memory"],
    };
    for (const [kind, keys] of Object.entries(need)) {
      const list = byKind.get(kind) ?? [];
      expect(list.length, kind).toBeGreaterThan(0);
      for (const r of list) for (const k of keys) expect(r.summary, `${kind} ${r.name}`).toHaveProperty(k);
    }
    // 문제 상태와 요약이 어긋나지 않는다
    const crash = (byKind.get("Pod") ?? []).find((p) => p.reason === "CrashLoopBackOff");
    expect(crash?.summary?.ready).toBeLessThan(crash?.summary?.desired ?? 0);
    expect(crash?.summary?.restarts).toBeGreaterThan(0);
    const unsched = (byKind.get("Pod") ?? []).find((p) => p.reason === "Unschedulable");
    expect(unsched?.summary?.node).toBeUndefined();
    expect((byKind.get("PersistentVolumeClaim") ?? []).some((c) => c.summary?.volume)).toBe(true);
    expect((byKind.get("PersistentVolume") ?? []).some((v) => /^[a-z-]+\/.+/.test(v.summary?.claim ?? ""))).toBe(true);
    expect((byKind.get("CronJob") ?? []).some((c) => c.summary?.lastSchedule)).toBe(true);
    expect((byKind.get("Job") ?? []).some((j) => j.summary?.completedAt)).toBe(true);
  });
});

describe("배포 기록과 재연", () => {
  const rollouts = get<RolloutsResponse>("/rollouts");
  const byName = (name: string) => rollouts.items.find((r) => r.workload.name === name);

  it("최근 6시간의 배포를 최신순으로 준다: 1개짜리 재시작, 3개짜리 순차 교체, 멈춘 배포, 예전 배포", () => {
    expect(rollouts.items.map((r) => r.workload.name)).toEqual(["notification", "catalog", "search-api", "storefront"]);
    expect(byName("notification")).toMatchObject({ pods: 1 });
    expect(byName("catalog")).toMatchObject({ pods: 3 });
    expect(byName("catalog")?.finishedAt).not.toBeNull();
    expect(Date.parse(byName("catalog")?.finishedAt ?? "") - Date.parse(byName("catalog")?.startedAt ?? "")).toBeGreaterThan(48_000);
    // 이미지를 못 받아 멈춘 배포는 끝난 시각이 없다
    expect(byName("search-api")?.finishedAt).toBeNull();
    expect(get<RolloutsResponse>("/rollouts", "namespace=search").items).toHaveLength(1);
    expect(get<RolloutsResponse>("/rollouts", `from=${iso(15)}`).items.map((r) => r.workload.name)).toEqual(["notification"]);
  });

  it("보안 사건: 격리 목록의 파드가 storefront 재연의 보안 단계와 같은 파드다", () => {
    const q = get<QuarantineResponse>("/quarantine");
    expect(q.label).toBe("security.example.io/quarantine");
    expect(q.items).toHaveLength(1);
    expect(get<QuarantineResponse>("/quarantine", "namespace=payments").items).toEqual([]);
    const held = q.items[0];
    const front = get<ResourcesResponse>("/resources", "kind=Deployment&namespace=shop&limit=50").items.find((r) => r.name === "storefront");
    const story = get<StoryResponse>(`/resources/${front?.uid}/story`);
    const sec = story.steps.filter((s) => s.type === "security");
    expect(sec.length).toBeGreaterThan(3);
    expect(new Set(sec.map((s) => s.object.uid))).toEqual(new Set([held?.pod.uid]));
    expect(story.steps.find((s) => s.reason === "Quarantined")?.at).toBe(held?.quarantinedAt);
    expect(story.steps.map((s) => s.at)).toEqual(story.steps.map((s) => s.at).sort());
    // 사건이 구간 밖이면 끼워 넣지 않는다
    expect(get<StoryResponse>(`/resources/${front?.uid}/story`, `from=${iso(10)}`).steps.some((s) => s.type === "security")).toBe(false);
  });

  it("3개짜리 순차 교체의 재연: Pod 마다 생애 단계가 있고, 단계 기록은 시간순이다", () => {
    const r = byName("catalog");
    const story = get<StoryResponse>(`/resources/${r?.workload.uid}/story`, `from=${iso(24)}&to=${iso(16)}`);
    expect(story.workload).toMatchObject({ kind: "Deployment", name: "catalog", owner: "", createdAt: null });
    expect(story.workload.points[0]).toMatchObject({ desired: 3, ready: 3, upToDate: 3, available: 3 });
    expect(story.workload.points.at(-1)).toMatchObject({ desired: 3, ready: 3, upToDate: 3 });
    expect(story.workload.points.some((p) => p.ready === 4)).toBe(true); // 교체 중에는 잠깐 하나 더 있다

    const pods = story.members.filter((m) => m.kind === "Pod");
    const fresh = pods.filter((p) => p.owner === r?.replicaSet.uid);
    const old = pods.filter((p) => p.owner !== r?.replicaSet.uid);
    expect(fresh).toHaveLength(3);
    expect(old).toHaveLength(3);
    for (const p of fresh) {
      expect(p.createdAt).not.toBeNull();
      expect(p.phases.map((x) => x.name)).toEqual(["scheduled", "pulling", "pulled", "created", "started", "ready"]);
      expect(p.node).toMatch(/^worker-/);
      expect(p.images?.[0]).toContain("shop/catalog");
    }
    for (const p of old) {
      expect(p.createdAt).toBeNull();
      expect(p.deletedAt).not.toBeNull();
      expect(p.phases.map((x) => x.name)).toEqual(["killing"]);
    }
    const times = story.steps.map((s) => Date.parse(s.at));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(new Set(story.steps.map((s) => s.source))).toEqual(new Set(["deployment-controller", "replicaset-controller", "default-scheduler", "kubelet", ""]));
    expect(story.steps[0]).toMatchObject({ type: "config", object: { kind: "ConfigMap" } });
    expect(story.steps[1]).toMatchObject({ type: "event", source: "deployment-controller", reason: "ScalingReplicaSet" });
  });

  it("멈춘 배포: 새 Pod 는 준비되지 못하고 경고가 남는다. 없는 리소스는 404", () => {
    const r = byName("search-api");
    const story = get<StoryResponse>(`/resources/${r?.workload.uid}/story`, `from=${iso(52)}&to=${iso(35)}`);
    const pod = story.members.find((m) => m.kind === "Pod" && m.owner === r?.replicaSet.uid);
    expect(pod?.phases.map((x) => x.name)).toEqual(["scheduled", "pulling"]);
    expect(pod?.points.at(-1)).toMatchObject({ status: "error", reason: "ImagePullBackOff" });
    expect(story.steps.some((s) => s.severity === "WARN" && s.reason === "Failed")).toBe(true);
    expect(story.workload.points.at(-1)?.status).toBe("degraded");
    expect(() => get("/resources/nope/story")).toThrow(MockHttpError);
  });

  it("channels: 알림 → 챗봇 카드 → 스레드 답글 → 질문과 답, 발생 중만 거르기", () => {
    const chans = get<{ items: { id: string }[] }>("/channels").items;
    expect(chans.map((c) => c.id)).toEqual(["demo", "security"]);
    const msgs = get<{ items: { kind: string; parent?: string; fingerprint?: string }[] }>("/channels/demo/messages").items;
    const card = msgs.filter((m) => m.kind === "bot" && !m.parent && m.fingerprint).pop(); // 새 글이 앞이라 맨 뒤가 첫 카드
    expect(msgs.filter((m) => m.parent === card?.fingerprint)).toHaveLength(3);
    expect(msgs.some((m) => m.kind === "answer")).toBe(true);
    expect(get<{ items: unknown[] }>("/channels/demo/messages", "firing=true").items).toHaveLength(2);
    // 알림이 가리키는 파드는 가짜 클러스터에 있어야 한다
    const pods = msgs.flatMap((m) => (m as { labels?: { pod?: string } | null }).labels?.pod ?? []);
    const alive = get<{ items: { name: string }[] }>("/resources", "kind=Pod&namespace=shop&limit=500").items.map((r) => r.name);
    expect(pods.length).toBeGreaterThan(0);
    for (const p of pods) expect(alive).toContain(p);
  });

  it("fixes: 단계가 다른 수정안 넷, 거르기, PR 검토와 원인 분석", () => {
    const all = get<{ items: Fix[] }>("/fixes").items;
    expect(all.map((f) => f.state)).toEqual(["ready", "pr_open", "not_improved", "verified"]);
    expect(get<{ items: Fix[] }>("/fixes", "open=true").items).toHaveLength(3);
    expect(get<{ items: Fix[] }>("/fixes", "namespace=monitoring").items.map((f) => f.targets[0]?.name)).toEqual(["prometheus", "grafana"]);
    expect(get<{ items: Fix[] }>("/fixes", "kind=Deployment&namespace=payments&name=checkout-api").items).toHaveLength(1);
    const open = all.find((f) => f.state === "pr_open");
    if (!open) throw new Error("PR 검토 중인 수정안이 없다");
    expect(get<FixReview>(`/fixes/${open.id}/review`).review?.threads).toHaveLength(1);
    expect(get<FixPull>(`/fixes/${open.id}/pull`).pull?.checks.every((c) => c.conclusion === "success")).toBe(true);
    const ready = all.find((f) => f.state === "ready");
    if (!ready) throw new Error("초안이 없다");
    expect(get<FixReview>(`/fixes/${ready.id}/review`).reason).toBe("no_pr");
    expect(get<Fix>(`/fixes/${all[2]?.id ?? ""}`).retro?.canRework).toBe(true);
    const talk = get<FixTalk>(`/fixes/${ready.id}/talk`);
    const lines = (ready.diff ?? "").split("\n");
    expect(talk.comments.filter((c) => c.line !== undefined).every((c) => lines[c.line ?? -1] === c.quote)).toBe(true);
    expect(() => get("/fixes/nope")).toThrow(MockHttpError);
  });
});
