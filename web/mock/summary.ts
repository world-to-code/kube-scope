// 목 리소스의 종류별 요약(summary). 실제 에이전트가 status/spec 에서 뽑는 값을,
// 목에서는 detail 과 그 시점의 자식·관계 상태에서 계산한다.
import { lensOf } from "../src/lib/lens.ts";
import type { Summary } from "../src/api/types";
import type { MockResource, Obs, World } from "./world.ts";

const DAY = 86_400_000;
const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

/** uid 에서 뽑는 고정 난수 (0 이상의 정수). */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function obsAt(res: MockResource, t: number): Obs | null {
  let found: Obs | null = null;
  for (const o of res.obs) {
    if (o.t > t) break;
    found = o;
  }
  return found && found.change !== "Deleted" ? found : null;
}

function rec(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}
const num = (v: unknown, fallback = 0) => (typeof v === "number" ? v : fallback);
const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);

/** t 시점에 살아 있는 Pod 자손과 그 관측 (ReplicaSet, Job 을 거쳐 내려간다). */
function podsUnder(w: World, uid: string, t: number, depth = 0): Array<{ res: MockResource; obs: Obs }> {
  const out: Array<{ res: MockResource; obs: Obs }> = [];
  for (const childUid of w.children.get(uid) ?? []) {
    const child = w.resources.get(childUid);
    if (!child) continue;
    const o = obsAt(child, t);
    if (!o) continue;
    if (child.ref.kind === "Pod") out.push({ res: child, obs: o });
    else if (depth < 2) out.push(...podsUnder(w, childUid, t, depth + 1));
  }
  return out;
}

const POD_NOT_READY = new Set(["CrashLoopBackOff", "ImagePullBackOff", "ErrImagePull", "Error", "OOMKilled", "ContainersNotReady", "ContainerCreating", "Unschedulable", "Pending", "NodeNotReady"]);

export function summaryOf(w: World, res: MockResource, o: Obs, t: number): Summary | null {
  const d = rec(res.detail);
  const h = hash(res.ref.uid);
  const first = res.obs[0];
  // 수집 시작 때 이미 있던 것은 그보다 며칠~몇 주 전에 만들어졌다.
  const createdAt = iso(first?.snapshot ? w.oldest - (1 + (h % 60)) * (DAY / 2) - (h % 86_400) * 1000 : (first?.t ?? o.t));
  const base: Summary = { createdAt };
  const lens = lensOf(res.ref.kind);
  if (lens) {
    // 렌즈: 백엔드처럼 표의 칸을 글로 (목록은 쉼표, map 은 키=값)
    const fields = rec(rec(d.lens).fields);
    const text = (v: unknown): string =>
      Array.isArray(v) ? v.map(text).filter(Boolean).join(", ") : v && typeof v === "object" ? Object.entries(v).map(([k, x]) => `${k}=${text(x)}`).sort().join(", ") : v === undefined || v === null ? "" : String(v);
    const extra = Object.fromEntries((lens.columns ?? []).flatMap((c) => (text(fields[c.key]) ? [[c.key, text(fields[c.key])]] : [])));
    return Object.keys(extra).length ? { ...base, extra } : base;
  }

  switch (res.ref.kind) {
    case "ResourceQuota": {
      const q = tightestQuota(res.detail);
      return q ? { ...base, extra: { tightest: q.item, percent: String(q.percent) } } : base;
    }
    case "Pod": {
      const containers = Array.isArray(d.containers) ? d.containers.map(rec) : [];
      const images = containers.map((c) => str(c.image)).filter((v): v is string => v !== undefined);
      // 열에 하나는 사이드카가 붙어 있다.
      const sidecar = h % 10 === 0;
      if (sidecar) images.push("registry.example.com/platform/envoy:1.33.2");
      const desired = Math.max(1, images.length);
      const completed = o.reason === "Completed";
      const notReady = o.status !== "healthy" || completed ? POD_NOT_READY.has(o.reason) || completed || o.status === "error" : false;
      const ready = notReady ? (sidecar && o.reason !== "Unschedulable" && o.reason !== "ContainerCreating" ? 1 : 0) : desired;
      let restarts = h % 17 === 0 ? 1 + (h % 3) : 0;
      if (o.reason === "CrashLoopBackOff") restarts += 3 + Math.floor((t - o.t) / (5 * 60_000));
      else if (o.reason === "OOMKilled" || o.reason === "Error") restarts += 1;
      const scheduled = str(d.nodeName) !== undefined && o.reason !== "Unschedulable";
      return {
        ...base,
        ready,
        desired,
        restarts,
        ...(scheduled ? { node: str(d.nodeName), ip: str(d.podIP) } : {}),
        images,
        phase: completed ? "Succeeded" : o.reason === "Error" && res.ownerUid && w.resources.get(res.ownerUid)?.ref.kind === "Job" ? "Failed" : o.status === "pending" ? "Pending" : "Running",
      };
    }
    case "Deployment":
    case "ReplicaSet":
    case "StatefulSet":
    case "DaemonSet": {
      const desired = num(d.replicas, num(d.desiredNumberScheduled));
      const pods = podsUnder(w, res.ref.uid, t);
      const ready = Math.min(desired, pods.filter((p) => p.obs.status === "healthy").length);
      const out: Summary = { ...base, ready, desired };
      if (res.ref.kind === "Deployment" || res.ref.kind === "DaemonSet") {
        out.upToDate = Math.min(desired, pods.length);
        out.available = ready;
      }
      if (res.ref.kind === "Deployment") {
        // 백엔드처럼: 이미지는 파드 틀의 것(여기서는 첫 Pod), 마지막 배포는 가장 늦게 생긴 ReplicaSet
        const pod = pods[0];
        const images = pod ? (Array.isArray(rec(pod.res.detail).containers) ? (rec(pod.res.detail).containers as unknown[]).map((c) => str(rec(c).image)).filter((v): v is string => v !== undefined) : []) : [];
        if (images.length) out.images = images;
        let last: number | null = null;
        for (const uid of w.children.get(res.ref.uid) ?? []) {
          const rs = w.resources.get(uid);
          const ro = rs?.ref.kind === "ReplicaSet" ? obsAt(rs, t) : null;
          const at = rs && ro ? Date.parse(summaryOf(w, rs, ro, t)?.createdAt ?? "") : NaN;
          if (!Number.isNaN(at) && (last === null || at > last)) last = at;
        }
        if (last !== null) out.rolledAt = iso(last);
      }
      return out;
    }
    case "Job": {
      const done = o.reason === "Complete";
      const failed = o.status === "error";
      return { ...base, succeeded: done ? 1 : 0, failed: failed ? 1 + num(d.backoffLimit, 2) : 0, ...(done ? { completedAt: iso(o.t) } : {}) };
    }
    case "CronJob": {
      let last: number | null = null;
      for (const childUid of w.children.get(res.ref.uid) ?? []) {
        const ct = w.resources.get(childUid)?.obs[0]?.t;
        if (ct !== undefined && ct <= t && (last === null || ct > last)) last = ct;
      }
      return { ...base, ...(last !== null ? { lastSchedule: iso(last) } : {}) };
    }
    case "Service": {
      const spec = rec(d.spec);
      const ports = Array.isArray(spec.ports)
        ? spec.ports.map((p) => {
            const q = rec(p);
            const port = num(q.port);
            const target = q.targetPort !== undefined && String(q.targetPort) !== String(port) ? `→${String(q.targetPort)}` : "";
            return `${port}${target}${str(q.protocol) && str(q.protocol) !== "TCP" ? `/${str(q.protocol)}` : ""}`;
          })
        : [];
      const out: Summary = { ...base, type: str(spec.type) ?? "ClusterIP", clusterIP: str(spec.clusterIP), ports };
      if (spec.selector && spec.type !== "ExternalName") {
        // 고른 Pod 가 엔드포인트다 (정상인 것만 준비됨)
        const pods = w.edges.filter((e) => e.type === "selects" && e.source === res.ref.uid).map((e) => w.resources.get(e.target)).filter((p) => p && obsAt(p, t));
        out.desired = pods.length;
        out.ready = pods.filter((p) => p && obsAt(p, t)?.status === "healthy").length;
      }
      return out;
    }
    case "EndpointSlice": {
      const total = Array.isArray(d.endpoints) ? d.endpoints.length : 0;
      return { ...base, ready: total, desired: total };
    }
    case "ConfigMap":
      return { ...base, keys: Array.isArray(d.keys) ? d.keys.length : 0 };
    case "PersistentVolumeClaim": {
      const bound = o.status !== "pending";
      let volume = str(d.volumeName);
      if (!volume && bound) {
        const edge = w.edges.find((e) => e.type === "binds" && e.source === res.ref.uid);
        const pv = edge ? w.resources.get(edge.target) : undefined;
        if (pv && obsAt(pv, t)) volume = pv.ref.name;
      }
      // 목 세계의 PVC 는 모두 StatefulSet Pod 하나가 쓴다
      return { ...base, phase: bound ? "Bound" : "Pending", storageClass: str(d.storageClass), pods: 1, ...(bound && volume ? { volume } : {}) };
    }
    case "PersistentVolume": {
      const edge = w.edges.find((e) => e.type === "binds" && e.target === res.ref.uid);
      const pvc = edge ? w.resources.get(edge.source) : undefined;
      const released = o.reason === "Released";
      return {
        ...base,
        phase: released ? "Released" : (str(d.phase) ?? "Bound"),
        storageClass: str(d.storageClass),
        ...(pvc ? { claim: `${pvc.ref.namespace}/${pvc.ref.name}` } : {}),
      };
    }
    case "Node":
      // allocatable 은 capacity 보다 조금 적다. 쿠버네티스가 주는 표기 그대로.
      return { ...base, cpu: h % 2 === 0 ? "12" : "11800m", memory: `${65_806_340 - (h % 4096) * 100}Ki` };
    default:
      // Endpoints, Ingress: 표에 쓸 것이 나이뿐이다.
      return base;
  }
}

const UNIT: Record<string, number> = { m: 1e-3, k: 1e3, M: 1e6, G: 1e9, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4 };

/** 쿠버네티스 수량(500m, 16Gi, 40)을 수로. 목 데이터에 쓰는 단위만. */
function quantity(v: unknown): number {
  const m = /^([0-9.]+)([a-zA-Z]*)$/.exec(String(v ?? ""));
  return m ? Number(m[1]) * (UNIT[m[2] ?? ""] ?? 1) : NaN;
}

/** 백엔드의 tightestQuota 와 같이: 한도에 가장 가까운 항목과 사용률(%). 한도 0 은 뺀다. */
export function tightestQuota(detail: unknown): { item: string; percent: number } | null {
  const status = rec(rec(detail).status);
  const hard = rec(status.hard);
  const used = rec(status.used);
  let best: { item: string; percent: number } | null = null;
  for (const item of Object.keys(hard).sort()) {
    const limit = quantity(hard[item]);
    const now = quantity(used[item] ?? "0");
    if (!(limit > 0) || Number.isNaN(now)) continue;
    const percent = Math.floor((now / limit) * 100);
    if (!best || percent > best.percent) best = { item, percent };
  }
  return best;
}
