// 움직이는 관계 그림의 계산. 시각 하나를 주면 그 순간의 모습이 정해진다 (앞뒤로 옮겨도 같은 그림이 나온다).
import type { GraphEdge, GraphNode, Kind, Status, StoryMember, StoryResponse, StoryStep } from "../api/types";
import { edgeId } from "./graph";
import { SEGMENT_LABEL, advanceCursor, describeStep, phaseSegments, type Segment, type Win } from "./replay";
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
  points: { t: number; status: Status; reason: string }[];
  segments: Segment[];
  /** 워크로드 아래의 것인가 (단계 기록이 있다) */
  member: boolean;
}

export interface SceneLink extends GraphEdge {
  id: string;
  spans: { from: number; to: number }[];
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

const nodeOf = (m: StoryMember, win: Win, member: boolean): SceneNode => ({
  uid: m.uid,
  kind: m.kind,
  name: m.name,
  namespace: m.namespace,
  // 만들어진 기록이 없어도, 구간 중간에 처음 보였으면 그때부터 그린다.
  born: parseTime(m.createdAt) ?? ((first) => (first !== null && first > win.from + 1000 ? first : null))(parseTime(m.points[0]?.at)),
  died: parseTime(m.deletedAt),
  points: m.points.flatMap((p) => {
    const t = parseTime(p.at);
    return t === null ? [] : [{ t, status: p.status, reason: p.reason }];
  }),
  segments: m.kind === "Pod" ? phaseSegments(m, win) : [],
  member,
});

export function buildScene(story: StoryResponse, win: Win): Scene {
  const all = new Map<string, SceneNode>();
  for (const m of [story.workload, ...story.members]) all.set(m.uid, nodeOf(m, win, true));
  for (const m of story.related ?? []) all.set(m.uid, nodeOf(m, win, false));

  // 문제가 있던 Pod, 구간 안에서 생기거나 사라진 Pod 를 먼저 남긴다.
  const weight = (n: SceneNode) => (n.points.some((p) => isProblem(p.status) && p.status !== "pending") ? 2 : 0) + (n.born !== null || n.died !== null ? 1 : 0);
  const pods = [...all.values()].filter((n) => n.kind === "Pod").sort((a, b) => weight(b) - weight(a) || (b.born ?? 0) - (a.born ?? 0) || a.name.localeCompare(b.name));
  for (const p of pods.slice(SCENE_PODS)) all.delete(p.uid);

  // 그린 Pod 가 없는 ReplicaSet·Job 은 뺀다.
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
    if (n.member && !used.has(n.uid) && n.born === null && n.died === null) all.delete(n.uid);
    else if (n.member && !used.has(n.uid) && pods.length > SCENE_PODS) all.delete(n.uid);
  }

  const raw =
    story.links ??
    story.members.flatMap((m) => (m.owner ? [{ source: m.owner, target: m.uid, type: "owns" as const, spans: [{ from: story.from, to: null }] }] : []));
  const links: SceneLink[] = [];
  for (const l of raw) {
    if (!all.has(l.source) || !all.has(l.target)) continue;
    const spans = l.spans.map((s) => ({ from: parseTime(s.from) ?? win.from, to: parseTime(s.to) ?? Infinity }));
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
  /** before = 아직 없음, alive = 있음, gone = 지워짐 */
  life: "before" | "alive" | "gone";
  /** 지워진 자리에 흔적을 남기는가 (다른 것이 물려받은 자리에는 남기지 않는다) */
  ghost: boolean;
  status: Status;
  reason: string;
  /** Pod 의 단계 */
  phase: string | null;
  /** 방금 생겼거나 사라졌거나 상태가 바뀌었으면 그 시각. 효과를 한 번 보여 주는 열쇠다 */
  pulse: { kind: "born" | "died" | "status"; at: number } | null;
  /** 이 리소스에서 이어지는 쪽에 문제가 있으면 그중 가장 나쁜 상태 */
  impact: Status | null;
  /** 방금 이 리소스에 일어난 일 */
  note: { text: string; at: number; warn: boolean } | null;
}

export interface LinkView {
  on: boolean;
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

/** fresh: 일어난 지 이만큼(기록의 시간, ms) 안이면 방금 일어난 것으로 본다. */
export function sceneAt(scene: Scene, steps: readonly StoryStep[], t: number, fresh: number): SceneView {
  const recent = (at: number | null): at is number => at !== null && at <= t && t - at < fresh;
  const notes = new Map<string, NonNullable<NodeView["note"]>>();
  for (const s of steps) {
    const at = parseTime(s.at);
    if (at === null || at > t) break;
    // 생성·삭제·상태 변화는 그림이 직접 보여 준다. 경고는 뒤이은 일반 기록이 덮지 않게 남긴다.
    if (!recent(at) || s.type === "change") continue;
    const warn = s.severity === "WARN";
    if (warn || !notes.get(s.object.uid)?.warn) notes.set(s.object.uid, { text: describeStep(s).text, at, warn });
  }

  const nodes = new Map<string, NodeView>();
  for (const n of scene.nodes) {
    const life = n.died !== null && n.died <= t ? "gone" : n.born !== null && n.born > t ? "before" : "alive";
    let point: SceneNode["points"][number] | undefined;
    let changed: number | null = null;
    for (const p of n.points) {
      if (p.t > t) break;
      if (point && point.status !== p.status) changed = p.t;
      point = p;
    }
    const seg = life === "alive" ? (n.segments.find((s) => t >= s.from && t < s.to) ?? (t >= (n.segments.at(-1)?.to ?? Infinity) ? n.segments.at(-1) : undefined)) : undefined;
    const pulse: NodeView["pulse"] =
      life === "gone" ? (recent(n.died) ? { kind: "died", at: n.died } : null)
      : life === "before" ? null
      : recent(changed) ? { kind: "status", at: changed }
      : recent(n.born) ? { kind: "born", at: n.born }
      : null;
    nodes.set(n.uid, {
      life,
      ghost: false,
      status: point?.status ?? "unknown",
      reason: point?.reason ?? "",
      phase: seg && seg.kind !== "prior" && seg.kind !== "ready" ? SEGMENT_LABEL[seg.kind] : null,
      pulse,
      impact: null,
      note: life === "before" ? null : (notes.get(n.uid) ?? null),
    });
  }

  const slots = new Map<string, SceneNode>();
  for (const n of scene.nodes) {
    const v = nodes.get(n.uid) as NodeView;
    const slot = scene.slotOf.get(n.uid) ?? n.uid;
    const cur = slots.get(slot);
    // 한 자리에서는 지금 있는 것, 없으면 가장 늦게 사라진 것이 보인다.
    if (v.life !== "before" && (!cur || (n.died ?? Infinity) > (cur.died ?? Infinity))) slots.set(slot, n);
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
      if (on && recent(s.from) && s.from > scene.start) pulse = { kind: "on", at: s.from };
      else if (!on && recent(s.to)) pulse = { kind: "off", at: s.to };
    }
    links.set(l.id, { on, pulse, impact: null });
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
export function sceneTimes(scene: Scene, steps: readonly StoryStep[], fresh: number): number[] {
  const out = new Set<number>();
  const add = (t: number | null, pulse = true) => {
    if (t === null || !Number.isFinite(t)) return;
    out.add(t);
    if (pulse) out.add(t + fresh);
  };
  for (const n of scene.nodes) {
    add(n.born);
    add(n.died);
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
  for (const s of steps) add(parseTime(s.at));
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
  return sceneTimes(scene, steps, 0).filter((t) => t > win.from && t < win.to);
}

/**
 * 조용한 구간 빨리 감기: 앞뒤로 일이 없으면 다음 일의 조금 앞까지 1초쯤에 미끄러져 간다.
 * moments 가 null 이면 빨리 감지 않는다. hold 는 일이 일어난 뒤 보통 속도로 보여 주는 시간(기록의 시간, ms).
 */
export function quietAdvance(t: number, elapsedMs: number, speed: number, moments: readonly number[] | null, win: Win, hold: number): { t: number; done: boolean } {
  const normal = advanceCursor(t, elapsedMs, speed, win);
  if (!moments) return normal;
  const i = lastAtOrBefore(moments, t);
  const prev = moments[i] ?? win.from - hold;
  const next = Math.min(moments[i + 1] ?? win.to, win.to);
  if (t - prev < hold || next - t <= hold) return normal;
  return { t: Math.max(normal.t, t + (next - hold / 2 - t) * Math.min(1, elapsedMs / 250)), done: normal.done };
}

export type MarkTone = "error" | "warn" | "born" | "died" | "info";
const MARK_ORDER: readonly MarkTone[] = ["info", "born", "died", "warn", "error"];

/** 재생 막대 위의 표시. 같은 자리의 것은 가장 중요한 하나만 남긴다. */
export function sliderMarks(steps: readonly StoryStep[], domain: Win, bins = 160): { at: number; tone: MarkTone }[] {
  const out = new Map<number, { at: number; tone: MarkTone }>();
  for (const s of steps) {
    const at = parseTime(s.at);
    if (at === null || at < domain.from || at > domain.to) continue;
    const tone: MarkTone =
      s.type === "change" && s.change === "Deleted" ? "died"
      : s.type === "change" && s.status === "error" ? "error"
      : s.type === "change" && s.change === "Created" ? "born"
      : s.severity === "WARN" || (s.type === "change" && s.status === "degraded") ? "warn"
      : "info";
    const bin = Math.floor(((at - domain.from) / Math.max(1, domain.to - domain.from)) * bins);
    const old = out.get(bin);
    if (!old || MARK_ORDER.indexOf(tone) > MARK_ORDER.indexOf(old.tone)) out.set(bin, { at, tone });
  }
  return [...out.values()];
}
