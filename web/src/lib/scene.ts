// 움직이는 관계 그림의 계산. 시각 하나를 주면 그 순간의 모습이 정해진다 (앞뒤로 옮겨도 같은 그림이 나온다).
import type { GraphEdge, GraphNode, Kind, PhaseName, Status, StoryMember, StoryResponse, StoryStep } from "../api/types";
import { edgeId } from "./graph";
import { SEGMENT_LABEL, describeStep, phaseSegments, stepTime, type Segment, type Speed, type Win } from "./replay";
import { isProblem, worstStatus } from "./status";
import { parseTime } from "./time";

export interface SceneNode {
  uid: string;
  kind: Kind;
  name: string;
  namespace: string;
  /** 구간 안에서 만들어진 때. 그 전부터 있었으면 null */
  born: number | null;
  died: number | null;
  /** 그 전부터 있었지만 기록은 이때부터 있다 */
  seen: number | null;
  /** died 는 없어진 것을 확인한 때일 뿐이다 */
  diedApprox: boolean;
  /** 종료의 시작을 Killing 이벤트로 판단했다 */
  inferred: boolean;
  points: { t: number; status: Status; reason: string; desired?: number; ready?: number }[];
  /** Pod 가 뜨는 단계를 지난 시각 (STAGES 의 순서). 기록이 없으면 null */
  stages: (number | null)[];
  segments: Segment[];
  /** 워크로드 아래의 것인가 (단계 기록이 있다) */
  member: boolean;
}

export interface SceneLink extends GraphEdge {
  id: string;
  /** approx: from 은 이어진 것을 처음 안 때다 */
  spans: { from: number; to: number; approx: boolean }[];
}

export interface Scene {
  /** 구간의 시작. 이때 이미 이어져 있던 관계는 방금 이어진 것이 아니다 */
  start: number;
  nodes: SceneNode[];
  links: SceneLink[];
  /** 너무 많아 그리지 않은 Pod 수 */
  hiddenPods: number;
  /** 배치에 쓰는 것. 시간이 겹치지 않는 Pod 는 한 자리를 같이 쓴다 */
  slotOf: ReadonlyMap<string, string>;
}

export const SCENE_PODS = 24;

/** 새 Pod 가 준비되기까지 거치는 단계. */
export const STAGES: readonly { phase: PhaseName; label: string }[] = [
  { phase: "scheduled", label: "배정" },
  { phase: "pulled", label: "이미지" },
  { phase: "created", label: "생성" },
  { phase: "started", label: "시작" },
  { phase: "ready", label: "준비" },
];

const nodeOf = (m: StoryMember, win: Win, member: boolean): SceneNode => ({
  uid: m.uid,
  kind: m.kind,
  name: m.name,
  namespace: m.namespace,
  // 처음 본 것은 만들어진 것이 아니다.
  born: parseTime(m.createdAt),
  died: parseTime(m.deletedAt),
  seen: parseTime(m.seenAt),
  diedApprox: m.deletedApprox === true,
  inferred: m.terminationInferred === true,
  stages: STAGES.map(({ phase }) => {
    const p = m.phases.find((x) => x.name === phase);
    return p ? parseTime(p.playAt ?? p.at) : null;
  }),
  points: m.points.flatMap((p) => {
    const t = parseTime(p.at);
    return t === null ? [] : [{ t, status: p.status, reason: p.reason, desired: p.desired, ready: p.ready }];
  }),
  segments: m.kind === "Pod" ? phaseSegments(m, win) : [],
  member,
});

/** showOld: 구간 내내 Pod 가 없던 지난 배포의 ReplicaSet 도 그린다. */
export function buildScene(story: StoryResponse, win: Win, showOld = false): Scene {
  const all = new Map<string, SceneNode>();
  for (const m of [story.workload, ...story.members]) all.set(m.uid, nodeOf(m, win, true));
  // 다른 네임스페이스의 둘레 리소스(앞단의 Gateway 등)는 이 구간에 생기거나 사라지거나 상태가 바뀐 것만 그린다.
  // 바뀌지 않은 것은 이 배포와 상관이 없다. Node 처럼 클러스터 공통인 것은 그대로 그린다.
  const home = story.workload.namespace;
  for (const m of story.related ?? []) {
    const n = nodeOf(m, win, false);
    const changed = n.born !== null || n.died !== null || new Set(n.points.map((p) => `${p.status}|${p.reason ?? ""}`)).size > 1;
    if (n.namespace && n.namespace !== home && !changed) continue;
    all.set(m.uid, n);
  }

  // 문제가 있던 Pod, 구간 안에서 생기거나 사라진 Pod 를 먼저 남긴다.
  const weight = (n: SceneNode) => (n.points.some((p) => isProblem(p.status) && p.status !== "pending") ? 2 : 0) + (n.born !== null || n.died !== null ? 1 : 0);
  const pods = [...all.values()].filter((n) => n.kind === "Pod").sort((a, b) => weight(b) - weight(a) || (b.born ?? 0) - (a.born ?? 0) || a.name.localeCompare(b.name));
  for (const p of pods.slice(SCENE_PODS)) all.delete(p.uid);

  // 그린 Pod 가 없는 것은 뺀다. ReplicaSet 은 새로 만들어졌거나 Pod 를 원한 적이 있으면 (배포·되돌리기·생성 실패) 남긴다.
  const matters = (n: SceneNode) => (n.kind === "ReplicaSet" ? showOld || n.born !== null || n.points.some((p) => (p.desired ?? 0) > 0) : n.born !== null || n.died !== null);
  const ownerOf = new Map(story.members.map((m) => [m.uid, m.owner]));
  const used = new Set<string>([story.workload.uid]);
  for (const p of pods.slice(0, SCENE_PODS)) {
    let cur: string | undefined = p.uid;
    for (let i = 0; cur && i < 8; i += 1) {
      used.add(cur);
      cur = ownerOf.get(cur);
    }
  }
  for (const n of [...all.values()]) {
    if (n.member && !used.has(n.uid) && !matters(n)) all.delete(n.uid);
    else if (n.member && !used.has(n.uid) && pods.length > SCENE_PODS) all.delete(n.uid);
  }

  const raw =
    story.links ??
    story.members.flatMap((m) => (m.owner ? [{ source: m.owner, target: m.uid, type: "owns" as const, spans: [{ from: story.from, to: null, fromApprox: false }] }] : []));
  const links: SceneLink[] = [];
  for (const l of raw) {
    if (!all.has(l.source) || !all.has(l.target)) continue;
    const spans = l.spans.map((s) => ({ from: parseTime(s.from) ?? win.from, to: parseTime(s.to) ?? Infinity, approx: s.fromApprox === true }));
    links.push({ source: l.source, target: l.target, type: l.type, id: edgeId(l), spans });
  }
  // Pod 를 다 빼고 나면 이어진 것이 없는 둘레의 리소스도 뺀다.
  const linked = new Set(links.flatMap((l) => [l.source, l.target]));
  const nodes = [...all.values()].filter((n) => n.member || linked.has(n.uid));
  return { start: win.from, nodes, links, hiddenPods: Math.max(0, pods.length - SCENE_PODS), slotOf: assignSlots(nodes, links) };
}

/** 같은 Node 에서, 앞의 Pod 가 사라진 뒤에 생긴 Pod 는 그 자리를 물려받는다. 재시작이 잦아도 그림이 길어지지 않는다. */
function assignSlots(nodes: readonly SceneNode[], links: readonly SceneLink[]): Map<string, string> {
  const host = new Map(links.filter((l) => l.type === "runsOn").map((l) => [l.source, l.target]));
  const owner = new Map(links.filter((l) => l.type === "owns").map((l) => [l.target, l.source]));
  const top = (uid: string) => {
    let cur = uid;
    for (let i = 0; i < 8; i += 1) {
      const up = owner.get(cur);
      if (!up) break;
      cur = up;
    }
    return cur;
  };
  const slots = new Map<string, { uid: string; free: number }[]>();
  const out = new Map<string, string>();
  const order = nodes.filter((n) => n.kind === "Pod" || n.kind === "Job" || n.kind === "ReplicaSet").sort((a, b) => (a.born ?? 0) - (b.born ?? 0) || a.name.localeCompare(b.name));
  for (const n of order) {
    const key = `${n.kind}|${host.get(n.uid) ?? ""}|${top(n.uid)}`;
    const list = slots.get(key) ?? [];
    slots.set(key, list);
    const slot = n.born === null ? undefined : list.find((s) => s.free <= (n.born as number));
    if (slot) slot.free = n.died ?? Infinity;
    else list.push({ uid: n.uid, free: n.died ?? Infinity });
    out.set(n.uid, slot?.uid ?? n.uid);
  }
  return out;
}

/** 배치 계산에 넣을 그래프. 상태를 넣지 않아 시각이 바뀌어도 자리가 그대로다. */
export function sceneLayoutInput(scene: Scene): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const slot = (uid: string) => scene.slotOf.get(uid) ?? uid;
  const edges = new Map<string, GraphEdge>();
  for (const l of scene.links) {
    const e = { source: slot(l.source), target: slot(l.target), type: l.type };
    edges.set(edgeId(e), e);
  }
  return {
    nodes: scene.nodes.filter((n) => slot(n.uid) === n.uid).map((n) => ({ uid: n.uid, kind: n.kind, namespace: n.namespace, name: n.name, status: "unknown", reason: "" })),
    edges: [...edges.values()],
  };
}

// ---- 그 순간의 모습 ----

export interface NodeView {
  /** before = 아직 없음, unrecorded = 있었지만 아직 기록이 없음, alive = 있음, gone = 지워짐 */
  life: "before" | "unrecorded" | "alive" | "gone";
  /** 지워진 자리에 흔적을 남기는가 (다른 것이 물려받은 자리에는 남기지 않는다) */
  ghost: boolean;
  status: Status;
  reason: string;
  /** Pod 의 단계 */
  phase: string | null;
  /** 원하는 수와 준비된 수. was 는 방금 바뀌기 전의 준비된 수 */
  counts: { desired: number; ready: number; was: number | null } | null;
  /** 뜨는 중인 Pod 가 지난 단계의 수 (STAGES) */
  progress: number | null;
  /** Service 가 이 그림의 Pod 중 몇 개로 트래픽을 보내는가. 기록이 없으면 unknown */
  serves: number | "unknown" | null;
  /** 방금 생겼거나 사라졌거나 상태가 바뀌었으면 그 시각. 효과를 한 번 보여 주는 열쇠다 */
  pulse: { kind: "born" | "died" | "status"; at: number } | null;
  /** 이 리소스에서 이어지는 쪽에 문제가 있으면 그중 가장 나쁜 상태 */
  impact: Status | null;
  /** 방금 이 리소스에 일어난 일 */
  note: { text: string; at: number; warn: boolean } | null;
}

export interface LinkView {
  on: boolean;
  /** 이어져 있었을 수 있지만 기록이 없다 */
  maybe: boolean;
  /** 방금 이어졌거나 끊겼으면 그 시각 */
  pulse: { kind: "on" | "off"; at: number } | null;
  impact: Status | null;
}

export interface SceneView {
  nodes: ReadonlyMap<string, NodeView>;
  links: ReadonlyMap<string, LinkView>;
}

/** 문제는 선의 거꾸로 이어진다: Pod → 소유자·Service → 경로, Node·PVC → 그것을 쓰는 Pod. */
const IMPACT_TYPES: ReadonlySet<string> = new Set(["owns", "selects", "routes", "uses", "binds", "runsOn"]);

/** until: 어떤 시각에 일어난 일을 언제까지 방금 일어난 것으로 보여 주는가. */
export function sceneAt(scene: Scene, steps: readonly StoryStep[], t: number, until: (at: number) => number): SceneView {
  const recent = (at: number | null): at is number => at !== null && at <= t && t < until(at);
  const notes = new Map<string, NonNullable<NodeView["note"]>>();
  for (const s of steps) {
    const at = stepTime(s);
    if (at === null || at > t) break;
    // 생성·삭제·상태 변화는 그림이 직접 보여 준다. 경고는 뒤이은 일반 기록이 덮지 않게 남긴다.
    if (!recent(at) || s.type === "change") continue;
    const warn = s.severity === "WARN";
    if (warn || !notes.get(s.object.uid)?.warn) notes.set(s.object.uid, { text: describeStep(s).text, at, warn });
  }

  const nodes = new Map<string, NodeView>();
  for (const n of scene.nodes) {
    const life = n.died !== null && n.died <= t ? "gone" : n.born !== null && n.born > t ? "before" : n.seen !== null && n.seen > t ? "unrecorded" : "alive";
    let point: SceneNode["points"][number] | undefined;
    let changed: number | null = null;
    let was: { ready: number; at: number } | null = null;
    for (const p of n.points) {
      if (p.t > t) break;
      if (point && point.status !== p.status) changed = p.t;
      if (point?.ready !== undefined && point.ready !== p.ready) was = { ready: point.ready, at: p.t };
      point = p;
    }
    const seg = life === "alive" ? (n.segments.find((s) => t >= s.from && t < s.to) ?? (t >= (n.segments.at(-1)?.to ?? Infinity) ? n.segments.at(-1) : undefined)) : undefined;
    const pulse: NodeView["pulse"] =
      life === "gone" ? (recent(n.died) ? { kind: "died", at: n.died } : null)
      : life !== "alive" ? null
      : recent(changed) ? { kind: "status", at: changed }
      : recent(n.born) ? { kind: "born", at: n.born }
      : null;
    nodes.set(n.uid, {
      life,
      ghost: false,
      status: point?.status ?? "unknown",
      reason: point?.reason ?? "",
      phase: seg && seg.kind !== "prior" && seg.kind !== "ready" ? SEGMENT_LABEL[seg.kind] : null,
      counts: life === "alive" && point?.desired !== undefined ? { desired: point.desired, ready: point.ready ?? 0, was: was && recent(was.at) ? was.ready : null } : null,
      progress: n.kind === "Pod" && n.born !== null && life === "alive" && point?.status !== "terminating" && !n.stages.some((s, i) => STAGES[i]?.phase === "ready" && s !== null && !recent(s) && s <= t) ? n.stages.reduce<number>((max, s, i) => (s !== null && s <= t ? i + 1 : max), 0) : null,
      serves: null,
      pulse,
      impact: null,
      note: life !== "alive" ? null : (notes.get(n.uid) ?? null),
    });
  }

  const slots = new Map<string, SceneNode>();
  for (const n of scene.nodes) {
    const v = nodes.get(n.uid) as NodeView;
    const slot = scene.slotOf.get(n.uid) ?? n.uid;
    const cur = slots.get(slot);
    // 한 자리에서는 지금 있는 것, 없으면 가장 늦게 사라진 것이 보인다.
    if ((v.life === "alive" || v.life === "gone") && (!cur || (n.died ?? Infinity) > (cur.died ?? Infinity))) slots.set(slot, n);
  }
  for (const n of slots.values()) {
    const v = nodes.get(n.uid) as NodeView;
    v.ghost = v.life === "gone";
  }

  const alive = (uid: string) => nodes.get(uid)?.life === "alive";
  const links = new Map<string, LinkView>();
  const into = new Map<string, SceneLink[]>();
  for (const l of scene.links) {
    const on = l.spans.some((s) => s.from <= t && t < s.to) && alive(l.source) && alive(l.target);
    let pulse: LinkView["pulse"] = null;
    for (const s of l.spans) {
      if (on && !s.approx && recent(s.from) && s.from > scene.start) pulse = { kind: "on", at: s.from };
      else if (!on && recent(s.to)) pulse = { kind: "off", at: s.to };
    }
    const first = l.spans[0];
    const maybe = !on && first !== undefined && first.approx && t < first.from && alive(l.source) && alive(l.target);
    links.set(l.id, { on, maybe, pulse, impact: null });
    const sv = l.type === "selects" ? nodes.get(l.source) : undefined;
    if (sv?.life === "alive" && scene.hiddenPods === 0) {
      if (on) sv.serves = (typeof sv.serves === "number" ? sv.serves : 0) + 1;
      else if (first?.approx && t < first.from) sv.serves ??= "unknown";
      else sv.serves ??= 0;
    }
    if (on && IMPACT_TYPES.has(l.type)) into.set(l.target, [...(into.get(l.target) ?? []), l]);
  }

  // 문제 있는 리소스마다, 그것에 기대는 쪽으로 따라간다. 기다리는 중(pending)은 보통의 시작 과정이라 뺀다.
  for (const n of scene.nodes) {
    const v = nodes.get(n.uid) as NodeView;
    if (v.life !== "alive" || (v.status !== "error" && v.status !== "degraded")) continue;
    const seen = new Set([n.uid]);
    const queue = [n.uid];
    while (queue.length > 0) {
      for (const l of into.get(queue.pop() as string) ?? []) {
        const lv = links.get(l.id) as LinkView;
        lv.impact = lv.impact ? worstStatus([lv.impact, v.status]) : v.status;
        if (seen.has(l.source)) continue;
        seen.add(l.source);
        queue.push(l.source);
        const sv = nodes.get(l.source) as NodeView;
        sv.impact = sv.impact ? worstStatus([sv.impact, v.status]) : v.status;
      }
    }
  }
  return { nodes, links };
}

/** 그림이 바뀔 수 있는 시각들. 두 시각 사이에서는 그림이 같으므로 다시 계산하지 않는다. */
export function sceneTimes(scene: Scene, steps: readonly StoryStep[], until: ((at: number) => number) | null): number[] {
  const out = new Set<number>();
  const add = (t: number | null, pulse = true) => {
    if (t === null || !Number.isFinite(t)) return;
    out.add(t);
    if (pulse && until) out.add(until(t));
  };
  for (const n of scene.nodes) {
    add(n.born);
    add(n.died);
    add(n.seen, false);
    for (const s of n.stages) add(s);
    for (const p of n.points) add(p.t);
    for (const s of n.segments) {
      add(s.from, false);
      add(s.to, false);
    }
  }
  for (const l of scene.links) {
    for (const s of l.spans) {
      add(s.from);
      add(s.to);
    }
  }
  for (const s of steps) add(stepTime(s));
  return [...out].sort((a, b) => a - b);
}

/** 정렬된 시각들에서 t 이하인 마지막 것의 순번. 없으면 -1. */
export function lastAtOrBefore(times: readonly number[], t: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((times[mid] as number) <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

// ---- 재생 ----

/** 일이 일어난 시각들: 단계와, 둘레 리소스의 상태·관계가 바뀐 때. */
export function momentTimes(scene: Scene, steps: readonly StoryStep[], win: Win): number[] {
  return sceneTimes(scene, steps, null).filter((t) => t > win.from && t < win.to);
}

/** 기록의 시각과 재생한 시간(ms)을 서로 바꾼다. 같은 시각은 늘 같은 재생 위치라, 앞뒤로 옮겨도 그림이 같다. */
export interface PlayClock {
  toPlay: (t: number) => number;
  toTime: (play: number) => number;
}

/** 한 장면을 적어도 이만큼 보여 준다 (ms). */
const BEAT: Record<Speed, number> = { 1: 1600, 4: 900, 16: 350 };
/** 단계가 아닌 변화가 이보다 가까이 붙어 있으면 한 장면으로 본다. */
const TOGETHER_MS = 25;
const MAX_BEATS_MS = 120_000;

/**
 * 단계(steps)는 아무리 붙어 있어도 하나씩 보이게 늘리고, 조용한 곳은 skipQuiet 이면 줄인다.
 * 일이 아주 많으면 늘린 시간의 합이 2분쯤을 넘지 않게 줄인다.
 */
export function playClock(moments: readonly number[], steps: readonly StoryStep[], domain: Win, speed: Speed, skipQuiet: boolean): PlayClock {
  const inside = (t: number | null): t is number => t !== null && t > domain.from && t < domain.to;
  const major = [...new Set([domain.from, ...steps.map(stepTime).filter(inside), domain.to])].sort((a, b) => a - b);
  const times = [...major];
  let kept = -Infinity;
  for (const m of moments.filter(inside)) {
    const i = lastAtOrBefore(major, m);
    const near = Math.min(m - Math.max(kept, major[i] as number), (major[i + 1] as number) - m);
    if (near < TOGETHER_MS) continue;
    kept = m;
    times.push(m);
  }
  times.sort((a, b) => a - b);
  const beat = Math.min(BEAT[speed], MAX_BEATS_MS / times.length);
  const plays = [0];
  for (let i = 1; i < times.length; i += 1) {
    const gap = (times[i] as number) - (times[i - 1] as number);
    let play = Math.max(beat, gap / speed);
    if (skipQuiet) play = Math.min(play, beat * 2);
    plays.push((plays[i - 1] as number) + play);
  }
  const convert = (from: readonly number[], to: readonly number[]) => (v: number) => {
    const last = from.length - 1;
    if (v <= (from[0] as number)) return to[0] as number;
    if (v >= (from[last] as number)) return to[last] as number;
    const i = lastAtOrBefore(from, v);
    const [a, b] = [from[i] as number, from[i + 1] as number];
    return (to[i] as number) + ((v - a) / (b - a)) * ((to[i + 1] as number) - (to[i] as number));
  };
  return { toPlay: convert(times, plays), toTime: convert(plays, times) };
}

export type MarkTone = "error" | "warn" | "born" | "died" | "info";
const MARK_ORDER: readonly MarkTone[] = ["info", "born", "died", "warn", "error"];

/** 재생 막대 위의 표시. 같은 자리의 것은 가장 중요한 하나만 남긴다. */
export function sliderMarks(steps: readonly StoryStep[], domain: Win, bins = 160): { at: number; tone: MarkTone }[] {
  const out = new Map<number, { at: number; tone: MarkTone }>();
  for (const s of steps) {
    const at = stepTime(s);
    if (at === null || at < domain.from || at > domain.to) continue;
    const tone: MarkTone =
      s.type === "change" && s.change === "Deleted" ? "died"
      : (s.type === "change" && s.status === "error") || (s.type === "security" && (s.reason === "SIGKILL" || s.reason === "OVERRIDE")) ? "error"
      : s.type === "change" && s.change === "Created" ? "born"
      : s.severity === "WARN" || (s.type === "change" && s.status === "degraded") ? "warn"
      : "info";
    const bin = Math.floor(((at - domain.from) / Math.max(1, domain.to - domain.from)) * bins);
    const old = out.get(bin);
    if (!old || MARK_ORDER.indexOf(tone) > MARK_ORDER.indexOf(old.tone)) out.set(bin, { at, tone });
  }
  return [...out.values()];
}
