// 목의 배포 기록(/rollouts)과 재연(/resources/{uid}/story).
// 실제 백엔드처럼 새로 만드는 것은 없고, 쌓인 관측과 Event 를 묶는다.
import type { PhaseName, Rollout, RolloutsResponse, StoryMember, StoryPoint, StoryResponse, StoryStep } from "../src/api/types";
import type { MockResource, Obs, World } from "./world.ts";

const isoMs = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, "Z");
const isoSec = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

const PHASE_OF: Record<string, PhaseName> = { Scheduled: "scheduled", Pulling: "pulling", Pulled: "pulled", Created: "created", Started: "started", Killing: "killing" };
const PHASE_ORDER: PhaseName[] = ["scheduled", "pulling", "pulled", "created", "started", "ready", "killing"];
/** 같은 초의 Event 는 컨트롤러 → 스케줄러 → kubelet 순서로 둔다. */
const SOURCE_ORDER = ["deployment-controller", "replicaset-controller", "statefulset-controller", "daemonset-controller", "cronjob-controller", "job-controller", "default-scheduler", "kubelet"];
const KUBELET_ORDER = ["Pulling", "Pulled", "Created", "Started", "Killing"];

function obsAt(res: MockResource, t: number): Obs | null {
  let found: Obs | null = null;
  for (const o of res.obs) {
    if (o.t > t) break;
    found = o;
  }
  return found && found.change !== "Deleted" ? found : null;
}

function descendants(w: World, uid: string, depth = 0): MockResource[] {
  const out: MockResource[] = [];
  for (const childUid of w.children.get(uid) ?? []) {
    const child = w.resources.get(childUid);
    if (!child) continue;
    out.push(child);
    if (depth < 3) out.push(...descendants(w, childUid, depth + 1));
  }
  return out;
}

interface Counts {
  desired: number;
  ready: number;
  upToDate?: number;
  available?: number;
}

function replicasOf(res: MockResource): number {
  const d = (typeof res.detail === "object" && res.detail !== null ? res.detail : {}) as Record<string, unknown>;
  const v = d.replicas ?? d.desiredNumberScheduled;
  return typeof v === "number" ? v : 0;
}

/** t 시점의 파드 수. 종료 중인 Pod 는 준비된 것으로 세지 않는다. */
function countsAt(w: World, res: MockResource, t: number): Counts | null {
  const kind = res.ref.kind;
  if (kind !== "Deployment" && kind !== "ReplicaSet" && kind !== "StatefulSet" && kind !== "DaemonSet") return null;
  const pods = descendants(w, res.ref.uid).filter((r) => r.ref.kind === "Pod");
  const live = pods.map((p) => ({ p, o: obsAt(p, t) })).filter((x): x is { p: MockResource; o: Obs } => x.o !== null);
  const ready = live.filter((x) => x.o.status === "healthy").length;
  if (kind === "ReplicaSet") return { desired: live.filter((x) => x.o.status !== "terminating").length, ready };
  const out: Counts = { desired: replicasOf(res), ready, available: ready };
  if (kind === "Deployment") {
    // 가장 나중에 만들어진 ReplicaSet 아래의 Pod 가 "최신" 이다.
    let newest: MockResource | null = null;
    for (const uid of w.children.get(res.ref.uid) ?? []) {
      const rs = w.resources.get(uid);
      const first = rs?.obs[0];
      if (!rs || !first || rs.ref.kind !== "ReplicaSet" || first.t > t) continue;
      const cur = newest?.obs[0];
      // 수집 시작 때 이미 있던 것끼리는 Pod 를 가진 쪽이 지금 것이다.
      const hasPods = live.some((x) => x.p.ownerUid === rs.ref.uid);
      if (!cur || first.t > cur.t || (first.t === cur.t && hasPods)) newest = rs;
    }
    out.upToDate = newest ? live.filter((x) => x.p.ownerUid === newest.ref.uid && x.o.status !== "terminating").length : 0;
  } else {
    out.upToDate = live.length;
  }
  return out;
}

function sameCounts(a: Counts | null, b: Counts | null): boolean {
  return a?.desired === b?.desired && a?.ready === b?.ready && a?.upToDate === b?.upToDate && a?.available === b?.available;
}

function pointsOf(w: World, res: MockResource, from: number, to: number): StoryPoint[] {
  // 이 리소스의 관측 시각 + (파드 수를 가진 종류라면) 아래 Pod 들의 관측 시각에서 값이 바뀔 수 있다.
  const times = new Set<number>();
  const collect = (r: MockResource) => {
    for (const o of r.obs) if (o.t > from && o.t <= to) times.add(o.t);
  };
  collect(res);
  if (countsAt(w, res, from) !== null || res.ref.kind === "ReplicaSet" || res.ref.kind === "Deployment") for (const d of descendants(w, res.ref.uid)) collect(d);

  const out: StoryPoint[] = [];
  let prev: { status: string; reason: string; counts: Counts | null } | null = null;
  const push = (t: number) => {
    const o = obsAt(res, t);
    if (!o) return;
    const counts = countsAt(w, res, t);
    if (prev && prev.status === o.status && prev.reason === o.reason && sameCounts(prev.counts, counts)) return;
    prev = { status: o.status, reason: o.reason, counts };
    out.push({ at: isoMs(t), status: o.status, reason: o.reason, ...(counts ?? {}) });
  };
  push(from);
  for (const t of [...times].sort((a, b) => a - b)) push(t);
  return out;
}

function memberOf(w: World, res: MockResource, root: MockResource, from: number, to: number): StoryMember {
  const first = res.obs[0];
  const deleted = res.obs.find((o) => o.change === "Deleted" && o.t > from && o.t <= to);
  const member: StoryMember = {
    ...res.ref,
    owner: res === root ? "" : (res.ownerUid ?? ""),
    createdAt: first && !first.snapshot && first.t >= from && first.t <= to ? isoMs(first.t) : null,
    deletedAt: deleted ? isoMs(deleted.t) : null,
    phases: [],
    points: pointsOf(w, res, from, to),
  };
  if (res.ref.kind === "Pod") {
    const d = (typeof res.detail === "object" && res.detail !== null ? res.detail : {}) as Record<string, unknown>;
    if (typeof d.nodeName === "string") member.node = d.nodeName;
    const containers = Array.isArray(d.containers) ? (d.containers as Array<Record<string, unknown>>) : [];
    member.images = containers.map((c) => c.image).filter((v): v is string => typeof v === "string");
    const at = new Map<PhaseName, number>();
    for (const e of w.events) {
      if (e.object.uid !== res.ref.uid) continue;
      const name = PHASE_OF[e.reason];
      if (!name || at.has(name)) continue;
      const t = e.occurrences.find((x) => x >= from - 999 && x <= to);
      if (t !== undefined) at.set(name, Math.floor(t / 1000) * 1000);
    }
    // ready: 구간 안에서 처음 정상으로 관측된 때 (그 전부터 정상이었다면 없다).
    const before = obsAt(res, from);
    if (before?.status !== "healthy") {
      const ok = res.obs.find((o) => o.t > from && o.t <= to && o.status === "healthy" && o.change !== "Deleted");
      if (ok) at.set("ready", ok.t);
    }
    member.phases = PHASE_ORDER.filter((n) => at.has(n))
      .map((name) => ({ name, t: at.get(name) as number }))
      .sort((a, b) => a.t - b.t || PHASE_ORDER.indexOf(a.name) - PHASE_ORDER.indexOf(b.name))
      .map((p) => ({ name: p.name, at: p.name === "ready" ? isoMs(p.t) : isoSec(p.t) }));
  }
  return member;
}

function sourceRank(s: StoryStep): number {
  if (s.type === "change") return 100;
  const i = SOURCE_ORDER.indexOf(s.source);
  return (i < 0 ? 50 : i) + (s.source === "kubelet" ? Math.max(0, KUBELET_ORDER.indexOf(s.reason)) / 10 : 0);
}

/** 둘레의 리소스와, 관계마다 이어져 있던 시간. Service 는 Pod 가 정상인 동안만 잇는다. */
function surroundings(w: World, root: MockResource, members: MockResource[], existed: (r: MockResource) => boolean, from: number, to: number): Pick<StoryResponse, "related" | "links"> {
  const keep = new Set(members.map((r) => r.ref.uid));
  const inner = new Set(keep);
  const take = (uid: string) => {
    const r = w.resources.get(uid);
    if (r && existed(r) && r.ref.kind !== "EndpointSlice" && r.ref.kind !== "Endpoints") keep.add(uid);
  };
  for (const e of w.edges) {
    if (e.type === "refers") continue;
    if (inner.has(e.source)) take(e.target);
    else if (inner.has(e.target)) take(e.source);
  }
  for (let i = 0; i < 2; i += 1) for (const e of w.edges) if ((e.type === "routes" && keep.has(e.target)) || (e.type === "binds" && keep.has(e.source))) take(e.type === "routes" ? e.source : e.target);

  const links: NonNullable<StoryResponse["links"]> = [];
  const add = (source: string, target: string, type: NonNullable<StoryResponse["links"]>[number]["type"]) => {
    const a = w.resources.get(source);
    const b = w.resources.get(target);
    if (!a || !b || !keep.has(source) || !keep.has(target)) return;
    const on = (t: number) => {
      const x = obsAt(a, t);
      const y = obsAt(b, t);
      return x !== null && y !== null && (type !== "selects" || y.status === "healthy");
    };
    const times = [...a.obs, ...b.obs].map((o) => o.t).filter((t) => t > from && t <= to);
    const spans: { from: string; to: string | null }[] = [];
    let open = false;
    for (const t of [from, ...times.sort((x, y) => x - y)]) {
      if (on(t) === open) continue;
      open = !open;
      const last = spans[spans.length - 1];
      if (open) spans.push({ from: isoMs(t), to: null });
      else if (last) last.to = isoMs(t);
    }
    if (spans.length > 0) links.push({ source, target, type, spans });
  };
  for (const r of members) if (r !== root && r.ownerUid) add(r.ownerUid, r.ref.uid, "owns");
  for (const e of w.edges) if (e.type !== "refers") add(e.source, e.target, e.type);
  return { related: w.list.filter((r) => keep.has(r.ref.uid) && !inner.has(r.ref.uid)).map((r) => ({ ...memberOf(w, r, root, from, to), owner: "" })), links };
}

export function buildStory(w: World, uid: string, from: number, to: number): StoryResponse | null {
  const root = w.resources.get(uid);
  if (!root) return null;
  // 구간 동안 한 번이라도 있었던 것만.
  const existed = (r: MockResource) => {
    const first = r.obs[0];
    if (!first || first.t > to) return false;
    const gone = r.obs.find((o) => o.change === "Deleted");
    return !gone || gone.t > from;
  };
  const below = descendants(w, uid).filter(existed);
  const all = [root, ...below];
  const uids = new Set(all.map((r) => r.ref.uid));

  const steps: Array<StoryStep & { t: number }> = [];
  for (const e of w.events) {
    if (!uids.has(e.object.uid)) continue;
    const inside = e.occurrences.filter((t) => t >= from && t <= to);
    if (inside.length === 0) continue;
    const first = inside[0] as number;
    steps.push({ t: Math.floor(first / 1000) * 1000, at: isoSec(first), type: "event", object: e.object, reason: e.reason, source: e.component, message: e.message, severity: e.severity, count: inside.length });
  }
  for (const r of all) {
    r.obs.forEach((o, i) => {
      if (o.snapshot || o.t < from || o.t > to) return;
      const prev = r.obs[i - 1];
      // 상태가 그대로인 갱신은 재연에 쓸모가 없다.
      if (o.change === "Updated" && prev && prev.status === o.status) return;
      steps.push({ t: o.t, at: isoMs(o.t), type: "change", object: r.ref, reason: o.reason, source: "", change: o.change, status: o.status, ...(prev ? { prevStatus: prev.status } : {}) });
    });
  }
  // 모의 세계에는 Pod 와 ConfigMap 의 관계가 없다. 같은 네임스페이스의 첫 설정을 쓴다고 보고, 장애 근거(handlers 의 changedConfigs)와
  // 같게 처음 나빠지기 3분 전에 바꾼다 (생존 검사 실패는 2분 전부터 쌓인다). 나빠진 적이 없으면 첫 단계 조금 앞.
  const around = surroundings(w, root, all, existed, from, to);
  const config = w.list.find((r) => r.ref.kind === "ConfigMap" && r.ref.namespace === root.ref.namespace);
  if (config && steps.length > 0) {
    const bad = steps.filter((s) => s.type === "change" && (s.status === "error" || s.status === "degraded")).map((s) => s.t);
    const t = Math.max(from + 1, bad.length > 0 ? Math.min(...bad) - 180_000 : Math.min(...steps.map((s) => s.t)) - 20_000);
    steps.push({ t, at: isoMs(t), type: "config", object: config.ref, reason: "DataChanged", source: "", keys: ["application.yaml"] });
    around.related?.push({ ...memberOf(w, config, root, from, to), owner: "" });
    for (const r of all) if (r.ref.kind === "Pod") around.links?.push({ source: r.ref.uid, target: config.ref.uid, type: "uses", spans: [{ from: isoMs(from), to: null }] });
  }
  steps.sort((a, b) => a.t - b.t || sourceRank(a) - sourceRank(b));

  return {
    from: isoMs(from),
    to: isoMs(to),
    truncated: false,
    workload: memberOf(w, root, root, from, to),
    members: below.map((r) => memberOf(w, r, root, from, to)),
    steps: steps.map((s): StoryStep => {
      const { t, ...rest } = s;
      void t;
      return rest;
    }),
    deploys: [],
    ...around,
  };
}

/** 배포가 끝난 시각: 새 ReplicaSet 의 Pod 가 원하는 수만큼 준비되고, 예전 Pod 가 종료에 들어간 때. 아직이면 null. */
function finishedAt(w: World, deploy: MockResource, rs: MockResource, start: number, until: number): number | null {
  const desired = replicasOf(deploy);
  const pods = descendants(w, deploy.ref.uid).filter((r) => r.ref.kind === "Pod");
  const times = new Set<number>();
  for (const p of pods) for (const o of p.obs) if (o.t >= start && o.t <= until) times.add(o.t);
  for (const t of [...times].sort((a, b) => a - b)) {
    let fresh = 0;
    let old = 0;
    for (const p of pods) {
      const o = obsAt(p, t);
      if (!o || o.status === "terminating") continue;
      if (p.ownerUid === rs.ref.uid) fresh += o.status === "healthy" ? 1 : 0;
      else old += 1;
    }
    if (fresh >= desired && old === 0) return t;
  }
  return null;
}

/** 데모에서 커밋까지 이어진 배포 */
const COMMITS: Record<string, { title: string; pull: number; author: string }> = {
  catalog: { title: "상품 목록의 품절 표시를 고침", pull: 128, author: "minji" },
  "search-api": { title: "검색 순위 모델을 새 버전으로 올림", pull: 64, author: "jihun" },
};

function originFor(deploy: MockResource, rs: MockResource, t: number): Pick<Rollout, "origin"> {
  const c = COMMITS[deploy.ref.name];
  if (!c) return {};
  const repo = `example/${deploy.ref.name}`;
  const sha = (n: number) => rs.ref.uid.replace(/-/g, "").repeat(2).slice(n, n + 40).padEnd(40, "0");
  return {
    origin: {
      application: { uid: `app-${deploy.ref.name}`, kind: "Application", namespace: "argocd", name: deploy.ref.name },
      revision: sha(4), deployedAt: isoMs(t), automated: true, repoURL: "https://github.com/example/deploy", anchoredAt: isoMs(t), anchor: rs.ref,
      commit: { repo: "example/deploy", sha: sha(4), title: `${deploy.ref.name} 이미지 갱신 ${sha(0).slice(0, 7)}`, author: "ci", at: isoMs(t - 60_000), url: "https://github.com/example/deploy", pulls: [],
        source: { repo, sha: sha(0), title: c.title, author: c.author, at: isoMs(t - 8 * 60_000), url: `https://github.com/${repo}`, pulls: [{ number: c.pull, title: c.title, url: `https://github.com/${repo}`, author: c.author }] } },
    },
  };
}

export function buildRollouts(w: World, inNs: (ns: string) => boolean, from: number, to: number, now: number): RolloutsResponse {
  const until = Math.min(to, now);
  const items: Array<Rollout & { t: number }> = [];
  for (const rs of w.list) {
    const first = rs.obs[0];
    if (rs.ref.kind !== "ReplicaSet" || !first || first.snapshot || first.t < from || first.t > until) continue;
    if (!inNs(rs.ref.namespace)) continue;
    const deploy = rs.ownerUid ? w.resources.get(rs.ownerUid) : undefined;
    if (!deploy || deploy.ref.kind !== "Deployment") continue;
    const done = finishedAt(w, deploy, rs, first.t, until);
    const pods = (w.children.get(rs.ref.uid) ?? []).filter((uid) => {
      const t = w.resources.get(uid)?.obs[0]?.t;
      return t !== undefined && t >= from && t <= until;
    }).length;
    const imageOf = (owner: MockResource) => {
      const pod = w.list.find((p) => p.ref.kind === "Pod" && p.ownerUid === owner.ref.uid);
      const d = pod?.detail as { containers?: Array<{ image?: string }> } | undefined;
      return d?.containers?.[0]?.image ?? "";
    };
    const prev = w.list.filter((x) => x.ref.kind === "ReplicaSet" && x.ownerUid === deploy.ref.uid && x !== rs && (x.obs[0]?.t ?? 0) < first.t && imageOf(x) !== "").at(-1);
    const [was, is] = [prev ? imageOf(prev) : "", imageOf(rs)];
    const changes = !was || !is ? null : was === is ? [] : [{ what: "image", container: deploy.ref.name, from: was, to: is }];
    items.push({ t: first.t, changes, ...originFor(deploy, rs, first.t), workload: deploy.ref, replicaSet: rs.ref, startedAt: isoMs(first.t), finishedAt: done === null ? null : isoMs(done), pods });
  }
  items.sort((a, b) => b.t - a.t);
  return { from: isoMs(from), to: isoMs(to), truncated: false, items: items.map((r): Rollout => ({ workload: r.workload, replicaSet: r.replicaSet, startedAt: r.startedAt, finishedAt: r.finishedAt, pods: r.pods, changes: r.changes, ...(r.origin ? { origin: r.origin } : {}) })) };
}
