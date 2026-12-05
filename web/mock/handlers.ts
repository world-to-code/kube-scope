// docs/api.md 의 모든 엔드포인트를 목 클러스터 위에서 구현한다.
import { ACCESS_BINDER, ACCESS_DIR, ACCESS_ME, CATALOG_KINDS } from "./access.ts";
import type {
  Change,
  ChangesResponse,
  EventsResponse,
  GraphResponse,
  Kind,
  KubeEvent,
  Meta,
  NamespacesResponse,
  Resource,
  ResourceRef,
  ResourceDetailResponse,
  ResourcesResponse,
  Status,
  TimelineResponse,
  UsageResponse,
} from "../src/api/types";
import type { MockResource, Obs, World } from "./world.ts";
import { buildRollouts, buildStory } from "./story.ts";
import { summaryOf } from "./summary.ts";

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

  /** 문제가 있는 Pod 의 워크로드 셋이 같은 ConfigMap 을 쓴다고 본다 */
  function changedConfigs(items: Resource[]) {
    const config = [...w.resources.values()].find((r) => r.ref.kind === "ConfigMap" && r.ref.name.endsWith("-config"));
    const affected = items
      .filter((r) => r.kind === "Pod" && ["error", "degraded", "pending"].includes(r.status))
      .slice(0, 3)
      .map((r) => ({ root: rootOf(r.uid).root ?? { uid: r.uid, kind: r.kind, namespace: r.namespace, name: r.name }, status: r.status, pods: 1, since: r.observedAt }));
    const first = Math.min(...affected.map((a) => Date.parse(a.since)));
    if (!config || affected.length === 0) return [];
    const at = first - 4 * 60_000;
    const within = affected.filter((a) => Date.parse(a.since) - at <= 3_600_000);
    return [{ resource: config.ref, at: new Date(at).toISOString(), keys: ["application.yaml", "logback.xml"], keysMore: false, keysHidden: true, affected: within }];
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
    const covered = new Set(["shop", "payments", "kubescope"]);
    const egress = new Set(["payments"]);
    const system = new Set(["kube-system", "longhorn-system", "monitoring"]);
    const policies: { uid: string; kind: string; namespace: string; name: string; pods: string[]; readable: boolean; detail: Record<string, unknown> }[] = [];
    const pods = [];
    for (const res of w.list) {
      if (res.ref.kind !== "Pod" || !alive(res, at)) continue;
      const ns = res.ref.namespace;
      let pol = policies.find((p) => p.namespace === ns);
      if (!pol && covered.has(ns)) {
        pol = { uid: `np-${ns}`, kind: "NetworkPolicy", namespace: ns, name: "default-deny", pods: [], readable: true, detail: { podSelector: {}, policyTypes: egress.has(ns) ? ["Ingress", "Egress"] : ["Ingress"] } };
        policies.push(pol);
      }
      pol?.pods.push(res.ref.uid);
      const name = res.ref.name;
      const findings: { code: string; severity: "high" | "low"; containers: string[] }[] = [];
      if (system.has(ns) && /node|exporter|cilium|longhorn|csi/.test(name)) findings.push({ code: "hostPath", severity: "high", containers: [] }, { code: "hostNetwork", severity: "high", containers: [] });
      if (/exporter/.test(name)) findings.push({ code: "hostPID", severity: "high", containers: [] });
      if (!covered.has(ns)) findings.push({ code: "mayRunAsRoot", severity: "low", containers: [name.split("-")[0] ?? name] }, { code: "noSeccomp", severity: "low", containers: [] });
      pods.push({
        pod: res.ref,
        owner: top(res.ref.uid),
        ingress: pol ? "covered" : system.has(ns) ? "exempt" : "none",
        egress: pol && egress.has(ns) ? "covered" : system.has(ns) ? "exempt" : "none",
        policies: pol ? [{ uid: pol.uid, kind: pol.kind, namespace: ns, name: pol.name }] : [],
        findings,
        settings: true,
        partial: false,
      });
    }
    return {
      at: iso(at),
      collected: { networkPolicies: true, podSettings: true, reports: true },
      pods,
      policies,
      admission: [{ uid: "kp-1", kind: "ClusterPolicy", namespace: "", name: "disallow-privileged", actions: ["Enforce"], resources: ["Pod"] }],
      results: [{ policy: "disallow-privileged", counts: { pass: 112, fail: 3 } }],
      resultsOmitted: 0,
      violations: [],
    };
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
    return { at: iso(at), ...page(all, q), total: all.length };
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
        detail: res.detail,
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
      if (o && include.has(res.ref.uid)) nodes.push({ ...res.ref, status: o.status, reason: o.reason });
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
    const all: Change[] = [];
    for (const c of w.changes) {
      if (c.t > to) continue;
      if (from !== null && c.t < from) break;
      if (uid && c.uid !== uid) continue;
      const res = w.resources.get(c.uid);
      if (!res || !inNs(res.ref.namespace)) continue;
      if (kinds && !kinds.has(res.ref.kind)) continue;
      if (onlyStatus && c.change === "Updated" && c.status === c.prevStatus) continue;
      all.push({ id: c.id, observedAt: iso(c.t), change: c.change, resource: res.ref, status: c.status, reason: c.reason, prevStatus: c.prevStatus, ...rootOf(c.uid) });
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
    for (const c of w.changes) {
      if (c.t > visibleUntil) continue;
      if (c.t < from) break;
      const res = w.resources.get(c.uid);
      if (!res || !inNs(res.ref.namespace)) continue;
      const b = buckets[index(c.t)];
      if (!b) continue;
      b.changes += 1;
      if (BAD.has(c.status) && c.status !== c.prevStatus && c.change !== "Deleted") b.bad += 1;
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

  /** 경로와 질의를 받아 JSON 으로 내보낼 값을 돌려준다. 없는 경로는 404. */
  return function handle(pathname: string, q: URLSearchParams): unknown {
    const path = pathname.replace(/^\/api\/v1/, "").replace(/\/$/, "");
    if (path === "/auth/me") return { enabled: false, method: "", user: null };
    if (path === "/meta") return meta();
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
    if (path === "/quarantine") return quarantine(q);
    if (path === "/cluster/info") {
      const app = (name: string, chart: string, version: string) => ({ uid: `app-${name}`, kind: "Application", namespace: "argocd", name, chart, version, sync: "Synced", health: "Healthy", syncedAt: new Date(clock() - 26 * 3600_000).toISOString() });
      const chart = (name: string, version: string, appVersion: string, namespace: string, by: ReturnType<typeof app> | null) => ({ chart: name, version, appVersion, namespace, release: name, workloads: version ? 1 : 0, oldest: version ? new Date(clock() - 40 * 86_400_000).toISOString() : null, app: by });
      const node = (name: string, kubelet: string, runtime: string) => ({ node: { uid: w.list.find((r) => r.ref.kind === "Node" && r.ref.name === name)?.ref.uid ?? `node-${name}`, kind: "Node", namespace: "", name }, kubelet, runtime, os: "Rocky Linux 10.1 (Red Quartz)", kernel: "6.12.0-124.56.1.el10_1.x86_64", arch: "amd64" });
      return {
        at: new Date(clock()).toISOString(),
        nodes: [node("worker-1", "v1.35.5", "containerd://2.2.2"), node("worker-2", "v1.35.2", "containerd://2.2.4")],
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
      };
    }
    if (path === "/catalog/objects" && q.get("resource") === "customresourcedefinitions")
      return { items: ["ciliumnodes.cilium.io", "certificates.cert-manager.io", "issuers.cert-manager.io"].map((name) => ({ group: "apiextensions.k8s.io", resource: "customresourcedefinitions", namespace: "", name, uid: name, createdAt: null, cells: {} })), nextCursor: null };
    if (path === "/catalog/kinds") return { items: CATALOG_KINDS, nextCursor: null };
    if (path === "/catalog/objects") return { items: [], nextCursor: null };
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
    if (path === "/access/requests") return { items: [], ttlHours: 24 };
    // 노드 사용량: worker-1 은 메모리를 많이 쓰는 노드 (원형 그래프의 '높음' 을 보려고)
    if (path === "/usage/nodes") {
      const at = new Date(clock()).toISOString();
      return { items: [{ node: "worker-1", cpuMilli: 4300, memoryBytes: 56 * 2 ** 30, at }, { node: "worker-2", cpuMilli: 1800, memoryBytes: 21 * 2 ** 30, at }] };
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
    if (path === "/rollouts") return rollouts(q);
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
