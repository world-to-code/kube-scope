// 재연 화면의 계산. 화면과 떼어 두어 따로 시험한다.
import type { PhaseName, Rollout, Status, StoryMember, StoryPoint, StoryResponse, StoryStep } from "../api/types";
import { STATUS_LABEL } from "./status";
import { formatClock, parseTime } from "./time";

const MIN = 60_000;

export interface Win {
  from: number;
  to: number;
}

// ---- 구간 ----

/** 배포 하나를 재연할 구간: 시작 2분 전 ~ 끝(모르면 시작 + 15분) 2분 뒤. 지금을 넘으면 끝을 비워 "지금까지" 로 둔다. */
export function rolloutWindow(r: Pick<Rollout, "startedAt" | "finishedAt">, now: number): { from: string; to: string | null } {
  const start = parseTime(r.startedAt) ?? now;
  const end = (parseTime(r.finishedAt) ?? start + 15 * MIN) + 2 * MIN;
  const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
  return { from: iso(start - 2 * MIN), to: end >= now ? null : iso(Math.ceil(end / 1000) * 1000) };
}

/** 걸린 시간: "1초 미만", "32초", "2분 5초", "1시간 3분". */
export function formatElapsed(ms: number): string {
  if (ms < 1000) return "1초 미만";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}초`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 === 0 ? `${m}분` : `${m}분 ${s % 60}초`;
  const h = Math.floor(m / 60);
  return m % 60 === 0 ? `${h}시간` : `${h}시간 ${m % 60}분`;
}

/** 배포 기록의 "걸린 시간". 끝난 시각이 없다고 실패라고 하지 않는다. */
export function rolloutDuration(r: Pick<Rollout, "startedAt" | "finishedAt">): string {
  const start = parseTime(r.startedAt);
  const end = parseTime(r.finishedAt);
  if (start === null || end === null) return "진행 중 / 끝난 시각 모름";
  return formatElapsed(Math.max(0, end - start));
}

// ---- Pod 의 생애 ----

/** 막대 한 칸의 종류. waiting = 만들어졌지만 아직 배정 전, prior = 구간 전부터 있었고 단계를 모름. */
export type SegmentKind = "waiting" | "prior" | PhaseName;

export interface Segment {
  kind: SegmentKind;
  from: number;
  to: number;
  /** 구간이 끝날 때까지 이어지는가 (다음 단계도, 삭제도 없었다) */
  open: boolean;
}

export const SEGMENT_LABEL: Record<SegmentKind, string> = {
  waiting: "대기",
  prior: "전부터 있음 (단계 모름)",
  scheduled: "배정됨",
  pulling: "이미지 받는 중",
  pulled: "이미지 준비됨",
  created: "컨테이너 생성",
  started: "시작됨",
  ready: "준비 완료",
  killing: "종료 중",
};

/** 그 단계에 머문 시간을 말할 때의 이름: "이미지 받기 4초". */
export const SEGMENT_DURATION_LABEL: Record<SegmentKind, string> = {
  waiting: "배정 대기",
  prior: "구간 전부터",
  scheduled: "배정 후 대기",
  pulling: "이미지 받기",
  pulled: "컨테이너 만들기 전",
  created: "컨테이너 생성 후 시작까지",
  started: "시작 후 준비까지",
  ready: "준비된 채로",
  killing: "종료",
};

/** 범례 순서. */
export const SEGMENT_ORDER: readonly SegmentKind[] = ["prior", "waiting", "scheduled", "pulling", "pulled", "created", "started", "ready", "killing"];

/**
 * 줄이 시작하는 곳. 구간 안에서 만들어졌으면 만든 때, 그 전부터 있었으면 구간의 왼쪽 끝(before).
 * 단, 구간이 수집 시작보다 앞에서 시작하면 첫 관측 전의 일은 알 수 없으므로 첫 관측부터 그린다.
 */
export function laneStart(m: Pick<StoryMember, "createdAt" | "points">, win: Win): { t: number; before: boolean } {
  const created = parseTime(m.createdAt);
  if (created !== null) return { t: Math.max(created, win.from), before: created < win.from };
  const first = parseTime(m.points[0]?.at);
  if (first !== null && first > win.from + 1000) return { t: Math.min(first, win.to), before: false };
  return { t: win.from, before: true };
}

/**
 * Pod 한 개의 생애를 구간 안의 이어진 칸으로 바꾼다.
 * - 구간 안에서 만들어졌으면 만든 때부터 "대기", 그 전부터 있었으면 왼쪽 끝부터 시작한다
 *   (그때 정상이었으면 "준비 완료", 아니면 단계를 알 수 없으므로 "구간 전부터 있음").
 * - 단계는 다음 단계가 올 때까지 이어진다. 일어나지 않은 단계는 그냥 없다.
 * - 지워졌으면 거기서 끝나고, 아니면 구간 끝까지 이어진다(open).
 */
export function phaseSegments(m: Pick<StoryMember, "createdAt" | "deletedAt" | "phases" | "points">, win: Win): Segment[] {
  const created = parseTime(m.createdAt);
  const deleted = parseTime(m.deletedAt);
  const end = Math.min(deleted ?? win.to, win.to);
  const start = laneStart(m, win).t;
  if (end <= start) return [];

  const marks: Array<{ kind: SegmentKind; at: number }> = [];
  const firstKind: SegmentKind = created !== null ? "waiting" : m.points[0]?.status === "healthy" ? "ready" : "prior";
  marks.push({ kind: firstKind, at: start });
  const phases = m.phases
    .map((p) => ({ kind: p.name as SegmentKind, at: parseTime(p.playAt ?? p.at) }))
    .filter((p): p is { kind: SegmentKind; at: number } => p.at !== null)
    .sort((a, b) => a.at - b.at);
  for (const p of phases) marks.push({ kind: p.kind, at: Math.min(Math.max(p.at, start), end) });

  const out: Segment[] = [];
  marks.forEach((mark, i) => {
    const next = marks[i + 1];
    const to = next ? next.at : end;
    // 같은 초에 지나간 단계는 폭이 없다. 막대에서는 빼고, 단계 표(phaseTable)에서 보여 준다.
    if (to <= mark.at) return;
    out.push({ kind: mark.kind, from: mark.at, to, open: !next && deleted === null });
  });
  return out;
}

export interface PhaseRow {
  kind: SegmentKind;
  at: number;
  /** 다음 단계까지 걸린 시간. 마지막 단계가 아직 이어지는 중이면 null */
  durationMs: number | null;
}

/** 툴팁의 단계 표: 단계마다 시작 시각과 머문 시간 (폭이 0 인 단계도 포함). */
export function phaseTable(m: Pick<StoryMember, "createdAt" | "deletedAt" | "phases" | "points">, win: Win): PhaseRow[] {
  const created = parseTime(m.createdAt);
  const deleted = parseTime(m.deletedAt);
  const rows: Array<{ kind: SegmentKind; at: number }> = [];
  if (created !== null) rows.push({ kind: "waiting", at: created });
  else rows.push({ kind: m.points[0]?.status === "healthy" ? "ready" : "prior", at: laneStart(m, win).t });
  for (const p of m.phases) {
    const at = parseTime(p.at);
    if (at !== null) rows.push({ kind: p.name, at });
  }
  return rows.map((r, i) => {
    const next = rows[i + 1];
    const until = next ? next.at : deleted;
    // Event 는 초 단위라 관측 시각(ms)보다 살짝 앞설 수 있다. 음수는 0 으로 본다.
    return { kind: r.kind, at: r.at, durationMs: until === null ? null : Math.max(0, until - r.at) };
  });
}

export interface ProblemSpan {
  from: number;
  to: number;
  status: "error" | "degraded";
  reason: string;
}

/** 상태가 오류·저하였던 시간대 (이어진 것은 하나로 합친다). */
export function problemSpans(points: readonly StoryPoint[], win: Win, deletedAt: string | null = null): ProblemSpan[] {
  const end = Math.min(parseTime(deletedAt) ?? win.to, win.to);
  const out: ProblemSpan[] = [];
  points.forEach((p, i) => {
    if (p.status !== "error" && p.status !== "degraded") return;
    const from = Math.max(parseTime(p.at) ?? win.from, win.from);
    const next = points[i + 1];
    const to = Math.min(next ? (parseTime(next.at) ?? end) : end, end);
    if (to <= from) return;
    const last = out[out.length - 1];
    if (last && last.to === from && last.status === p.status) {
      last.to = to;
      last.reason = p.reason || last.reason;
    } else out.push({ from, to, status: p.status, reason: p.reason });
  });
  return out;
}

// ---- 파드 수 흐름 ----

export type CountKey = "desired" | "ready" | "available";
export const COUNT_LABEL: Record<CountKey, string> = { desired: "원하는 수", ready: "준비됨", available: "가용" };

export interface StepSeries {
  key: CountKey;
  /** 값이 바뀐 시점들 (계단의 모서리). 마지막 값은 구간 끝까지 이어진다. */
  points: Array<{ t: number; v: number }>;
}

/** points 에서 값이 있는 수만 뽑아 계단 선으로. 값이 한 번도 없으면 그 선은 빠진다. */
export function countSeries(points: readonly StoryPoint[], win: Win): StepSeries[] {
  const keys: CountKey[] = ["desired", "ready", "available"];
  const out: StepSeries[] = [];
  for (const key of keys) {
    const pts: Array<{ t: number; v: number }> = [];
    for (const p of points) {
      const v = p[key];
      const t = parseTime(p.at);
      if (v === undefined || t === null) continue;
      const last = pts[pts.length - 1];
      if (last && last.v === v) continue;
      pts.push({ t: Math.min(Math.max(t, win.from), win.to), v });
    }
    if (pts.length > 0) out.push({ key, points: pts });
  }
  return out;
}

/** t 시점의 마지막 점. 그 전에 점이 없으면 null. */
export function pointAt(points: readonly StoryPoint[], t: number): StoryPoint | null {
  let found: StoryPoint | null = null;
  for (const p of points) {
    const at = parseTime(p.at);
    if (at === null || at > t) break;
    found = p;
  }
  return found;
}

// ---- 줄(lane) 묶기 ----

export interface LaneGroup {
  /** 묶는 소유자 (ReplicaSet, Job …). 워크로드 바로 아래 Pod 는 워크로드 자신이 된다 */
  owner: StoryMember;
  /** 구간 안에서 새로 만들어진 소유자인가 */
  fresh: boolean;
  pods: StoryMember[];
}

function firstSeen(m: StoryMember, win: Win): number {
  return parseTime(m.createdAt) ?? win.from;
}

/** 재연의 Pod 들. 재연 대상이 Pod 이면 그 자신도 넣는다 (백엔드는 대상의 단계를 workload 에 담는다). */
export function storyPods(story: Pick<StoryResponse, "workload" | "members">): StoryMember[] {
  const pods = story.members.filter((m) => m.kind === "Pod" && m.uid !== story.workload.uid);
  return story.workload.kind === "Pod" ? [story.workload, ...pods] : pods;
}

/** Pod 를 소유자별로 묶는다. 새로 만들어진 소유자가 먼저(최근 것부터), 그다음 예전 것. Pod 없는 소유자는 뺀다. */
export function laneGroups(story: Pick<StoryResponse, "workload" | "members">, win: Win): { groups: LaneGroup[]; emptyOwners: number } {
  const byUid = new Map<string, StoryMember>([[story.workload.uid, story.workload], ...story.members.map((m): [string, StoryMember] => [m.uid, m])]);
  const groups = new Map<string, LaneGroup>();
  for (const m of storyPods(story)) {
    const owner = byUid.get(m.owner) ?? story.workload;
    let g = groups.get(owner.uid);
    if (!g) {
      g = { owner, fresh: owner.uid !== story.workload.uid && owner.createdAt !== null, pods: [] };
      groups.set(owner.uid, g);
    }
    g.pods.push(m);
  }
  for (const g of groups.values()) g.pods.sort((a, b) => firstSeen(a, win) - firstSeen(b, win) || a.name.localeCompare(b.name));
  const list = [...groups.values()].sort(
    (a, b) => Number(b.fresh) - Number(a.fresh) || firstSeen(b.owner, win) - firstSeen(a.owner, win) || a.owner.name.localeCompare(b.owner.name),
  );
  const owners = story.members.filter((m) => m.kind !== "Pod" && m.owner === story.workload.uid);
  return { groups: list, emptyOwners: owners.filter((o) => !groups.has(o.uid)).length };
}

export const LANE_LIMIT = 12;

/** 줄이 많으면 새 소유자의 Pod 를 먼저 다 보여 주고, 예전 것은 남는 자리만큼만 보여 준다. */
export function limitLanes(groups: readonly LaneGroup[], limit: number = LANE_LIMIT): { groups: LaneGroup[]; hidden: number } {
  const total = groups.reduce((n, g) => n + g.pods.length, 0);
  if (total <= limit) return { groups: [...groups], hidden: 0 };
  let left = limit;
  const out: LaneGroup[] = [];
  for (const g of groups) {
    const take = g.fresh ? g.pods.length : Math.max(0, Math.min(g.pods.length, left));
    left -= take;
    if (take > 0) out.push({ ...g, pods: g.pods.slice(0, take) });
  }
  return { groups: out, hidden: total - out.reduce((n, g) => n + g.pods.length, 0) };
}

// ---- 볼 범위 ----

/**
 * 변화가 구간의 일부에만 몰려 있으면(예: 한 시간 중 30초) 그곳을 넓혀 보여 줄 범위.
 * 변화가 없거나 이미 구간을 넉넉히 채우면 구간 그대로.
 */
export function activityDomain(story: Pick<StoryResponse, "workload" | "members" | "steps">, win: Win): Win {
  let lo = Infinity;
  let hi = -Infinity;
  const see = (v: string | null | undefined) => {
    const t = parseTime(v);
    if (t === null || t < win.from || t > win.to) return;
    lo = Math.min(lo, t);
    hi = Math.max(hi, t);
  };
  for (const s of story.steps) see(s.at);
  for (const m of [story.workload, ...story.members]) {
    see(m.createdAt);
    see(m.deletedAt);
    for (const p of m.phases) see(p.at);
    m.points.slice(1).forEach((p) => see(p.at));
  }
  if (!Number.isFinite(lo)) return win;
  const pad = Math.max(10_000, (hi - lo) * 0.12);
  const from = Math.max(win.from, Math.floor((lo - pad) / 1000) * 1000);
  const to = Math.min(win.to, Math.ceil((hi + pad) / 1000) * 1000);
  return to - from >= (win.to - win.from) * 0.7 ? win : { from, to };
}

/** 범위 안의 위치 (0..100 %). */
export function pct(t: number, d: Win): number {
  const span = d.to - d.from;
  if (span <= 0) return 0;
  return Math.min(100, Math.max(0, ((t - d.from) / span) * 100));
}

// ---- 한 줄 요약 ----

export interface Headline {
  text: string;
  /** 구간에 아무 일도 없었다 — 범위를 넓히는 버튼을 보여 준다 */
  quiet: boolean;
}

/** 원하는 Pod 는 있는데 준비된 Pod 가 하나도 없던 시간의 합. */
export function outageMs(m: Pick<StoryMember, "points">, win: Win): number {
  let sum = 0;
  m.points.forEach((p, i) => {
    if (!p.desired || p.ready !== 0) return;
    const from = Math.max(parseTime(p.at) ?? win.from, win.from);
    const to = Math.min(parseTime(m.points[i + 1]?.at) ?? win.to, win.to);
    sum += Math.max(0, to - from);
  });
  return sum;
}

const podUnit = (n: number) => `Pod ${n}개`;

/** 보안 사건이 있는 구간의 요약: 들어온 길 → 막은 것 → 못 막은 것 → 누가 격리 → 새 Pod. 없으면 null. */
export function securityHeadline(story: Pick<StoryResponse, "workload" | "members" | "steps">): string | null {
  const jail = story.steps.find((s) => s.type === "event" && s.reason === "Quarantined");
  if (!jail) return null;
  const pod = jail.object.name;
  const sec = story.steps.filter((s) => s.type === "security" && s.object.uid === jail.object.uid);
  const bits: string[] = [];
  if (sec.some((s) => s.reason === "EXEC" && fromOutside(s.parent))) bits.push("컨테이너 밖에서 셸 접속");
  const blocked = new Map<string, number>();
  for (const s of sec) if (s.reason === "SIGKILL" || s.reason === "OVERRIDE") blocked.set(fileBase(s.target ?? s.message ?? ""), (blocked.get(fileBase(s.target ?? s.message ?? "")) ?? 0) + (s.count ?? 1));
  if (blocked.size > 0) bits.push(`Tetragon 이 ${[...blocked].map(([b, n]) => `${b} ${n}번`).join(", ")} 차단`);
  const ran = [...new Set(sec.filter((s) => s.reason === "EXEC" && !fromOutside(s.parent) && !/^\S*\/(ba|da|z)?sh$/.test(s.message ?? "")).map((s) => fileBase(s.message ?? "")))].filter(Boolean);
  if (ran.length > 0) bits.push(`${ran.slice(0, 3).join("·")} 실행은 막지 못함`);
  const jailAt = parseTime(jail.at) ?? 0;
  const first = sec.length > 0 ? Math.min(...sec.map((s) => parseTime(s.at) ?? jailAt)) : null;
  const who = jail.source.replace(" (격리 라벨)", "");
  const when = first !== null && jailAt > first ? `${formatElapsed(jailAt - first)} 뒤` : "";
  const by = who && who !== "kubescope" ? who : "";
  bits.push(`격리${by || when ? ` (${[by, when].filter(Boolean).join(", ")})` : ""}`);
  const next = story.members.find((m) => m.kind === "Pod" && m.uid !== jail.object.uid && m.createdAt !== null && Math.abs((parseTime(m.createdAt) ?? 0) - jailAt) < 2 * 60_000);
  if (next) bits.push(`새 Pod ${next.name} 로 교체`);
  return `${story.workload.name}: 보안 위협 — ${pod} 에서 ${bits.join(" → ")}.`;
}

export function buildHeadline(story: StoryResponse, win: Win, ref: number = Date.now()): Headline {
  const name = story.workload.name;
  const threat = securityHeadline(story);
  if (threat) return { text: threat, quiet: false };
  const pods = story.members.filter((m) => m.kind === "Pod");
  const created = pods.filter((p) => p.createdAt !== null);
  const deleted = pods.filter((p) => p.deletedAt !== null);
  const events = story.steps.filter((s) => s.type === "event");
  const warns = events.filter((s) => s.severity === "WARN");
  const changes = story.steps.filter((s) => s.type === "change");

  if (story.steps.length === 0 && created.length === 0 && deleted.length === 0 && story.workload.points.length <= 1) {
    return { text: `${name}: 이 구간에는 변화가 없습니다.`, quiet: true };
  }

  const freshOwners = story.members
    .filter((m) => m.kind === "ReplicaSet" && m.owner === story.workload.uid && m.createdAt !== null)
    .sort((a, b) => (parseTime(b.createdAt) ?? 0) - (parseTime(a.createdAt) ?? 0));
  const rs = freshOwners[0];

  if (rs) {
    const start = parseTime(rs.createdAt) ?? win.from;
    const fresh = pods.filter((p) => p.owner === rs.uid);
    const old = pods.filter((p) => p.owner !== rs.uid && (p.deletedAt !== null || p.phases.some((x) => x.name === "killing")));
    const many = freshOwners.length > 1 ? ` (이 구간의 배포 ${freshOwners.length}번 중 마지막)` : "";
    const head = `${name}: ${formatClock(start, ref)} 에 새 ReplicaSet 이 만들어지고`;
    const notReady = fresh.filter((p) => p.deletedAt === null && !p.phases.some((x) => x.name === "ready") && pointAt(p.points, win.to)?.status !== "healthy");

    if (fresh.length === 0) return { text: `${head}, 그 아래 Pod 는 이 구간에서 만들어지지 않았습니다.${many}`, quiet: false };

    if (notReady.length > 0) {
      const reasons = [...new Set(notReady.map((p) => pointAt(p.points, win.to)?.reason).filter((r): r is string => !!r && r !== "Pending"))];
      const why = reasons.length > 0 ? ` (${reasons.join(", ")})` : "";
      return {
        text: `${head} ${podUnit(fresh.length)}가 떴지만, 그중 ${notReady.length}개가 구간이 끝날 때까지 준비되지 않았습니다${why}. 배포가 끝나지 않았습니다.${many}`,
        quiet: false,
      };
    }

    const did = old.length > 0 ? `${podUnit(Math.min(fresh.length, old.length))}가 교체됐습니다` : `${podUnit(fresh.length)}가 새로 떴습니다`;
    const dying = old.filter((p) => p.deletedAt === null);
    if (dying.length > 0) return { text: `${head} ${did}. 예전 ${podUnit(dying.length)}는 아직 종료 중입니다.${many}`, quiet: false };

    // 두 가지 "끝": 새 Pod 가 다 준비된 때(배포 기록의 "걸린 시간" 과 같은 뜻)와, 예전 Pod 가 다 사라진 때.
    let readyAt = start;
    for (const p of fresh) readyAt = Math.max(readyAt, parseTime(p.phases.find((x) => x.name === "ready")?.at) ?? start);
    let goneAt = start;
    for (const p of old) goneAt = Math.max(goneAt, parseTime(p.deletedAt) ?? start);
    const took =
      old.length > 0 && goneAt > readyAt
        ? `새 Pod 가 준비되기까지 ${formatElapsed(readyAt - start)}, 예전 Pod 가 다 사라지기까지 ${formatElapsed(goneAt - start)} 걸렸습니다.`
        : `${formatElapsed(Math.max(readyAt, goneAt) - start)} 걸렸습니다.`;
    return { text: `${head} ${did}. ${took}${many}`, quiet: false };
  }

  const outage = outageMs(story.workload, win);
  const down = outage > 0 ? ` 준비된 Pod 가 하나도 없던 시간은 ${outage < 1000 ? `${(outage / 1000).toFixed(1)}초` : formatElapsed(outage)}입니다.` : "";
  const [next, prev] = [created[0], deleted[0]];
  // 늘렸다가 줄인 것은 교체가 아니다.
  const steady = new Set(story.workload.points.flatMap((p) => (p.desired === undefined ? [] : [p.desired]))).size <= 1;
  if (steady && created.length === 1 && deleted.length === 1 && next && prev && next.uid !== prev.uid && next.owner === prev.owner && prev.createdAt === null && !prev.deletedApprox) {
    const born = parseTime(next.createdAt) ?? win.from;
    const ready = parseTime(next.phases.find((x) => x.name === "ready")?.at);
    const tail = ready === null ? "새 Pod 는 구간 안에서 준비되지 않았습니다." : (ready - born < 1000 ? "새 Pod 는 1초도 안 되어 준비됐습니다." : `새 Pod 는 ${formatElapsed(ready - born)} 만에 준비됐습니다.`);
    return { text: `${name}: ${formatClock(born, ref)} 에 Pod 1개가 새 Pod 로 교체됐습니다. ${tail}${down}`, quiet: false };
  }

  if (created.length > 0 || deleted.length > 0) {
    const parts: string[] = [];
    if (created.length > 0) parts.push(`${podUnit(created.length)}가 새로 만들어지고`);
    parts.push(deleted.length > 0 ? `${deleted.length}개가 지워졌습니다` : "지워진 것은 없습니다");
    const warn = warns.length > 0 ? ` 경고 Event ${warns.length}건이 있었습니다.` : "";
    return { text: `${name}: 이 구간에 ${parts.join(" ")}.${warn}${down}`, quiet: false };
  }

  const bits: string[] = [];
  if (changes.length > 0) bits.push(`상태 변화 ${changes.length}건`);
  if (events.length > 0) bits.push(`Event ${events.length}건${warns.length > 0 ? `(경고 ${warns.length}건)` : ""}`);
  if (bits.length === 0) bits.push("파드 수의 변화");
  return { text: `${name}: 이 구간에 Pod 는 그대로였고, ${bits.join(", ")}이 있었습니다.`, quiet: false };
}

// ---- 단계 기록 ----

const ACTOR: Record<string, string> = {
  "deployment-controller": "Deployment 컨트롤러",
  "replicaset-controller": "ReplicaSet 컨트롤러",
  "statefulset-controller": "StatefulSet 컨트롤러",
  "daemonset-controller": "DaemonSet 컨트롤러",
  "job-controller": "Job 컨트롤러",
  "cronjob-controller": "CronJob 컨트롤러",
  "default-scheduler": "스케줄러",
  kubelet: "kubelet (노드)",
  "": "상태 변화",
  argocd: "Argo CD",
  "argocd-controller": "Argo CD (적용)",
  "argocd-application-controller": "Argo CD (적용)",
  "argocd-server": "Argo CD (화면·CLI)",
  "kubectl-client-side-apply": "kubectl apply",
  "kubectl-rollout": "kubectl rollout",
  "kubectl-edit": "kubectl edit",
  "kubectl-patch": "kubectl patch",
  "kubectl-scale": "kubectl scale",
  "kubectl-set": "kubectl set",
  kubectl: "kubectl apply (서버 측)",
  helm: "Helm",
  "kube-controller-manager": "컨트롤러 매니저",
  tetragon: "Tetragon (커널)",
  "n8n (격리 라벨)": "n8n 자동 대응 (격리 라벨)",
};

/** "누가": 일을 한 쿠버네티스 구성요소. 모르는 이름은 그대로 보여 준다. */
export function actorLabel(source: string): string {
  return ACTOR[source] ?? source;
}

export interface StepText {
  text: string;
  /** 자주 보는 reason 이라 한국어로 풀었는가. 아니면 원문 reason 을 그대로 쓴 것이다 */
  translated: boolean;
}

const quoted = (s: string | undefined) => s?.match(/"([^"]+)"/)?.[1];

function describeEvent(s: StoryStep): StepText {
  const msg = s.message ?? "";
  const ok = (text: string): StepText => ({ text, translated: true });
  switch (s.reason) {
    case "ScalingReplicaSet": {
      const m = msg.match(/Scaled (up|down) replica set (\S+) (?:from (\d+) )?to (\d+)/);
      if (!m) return ok("ReplicaSet 의 Pod 수를 바꿨습니다");
      const verb = m[1] === "up" ? "늘렸습니다" : "줄였습니다";
      return ok(m[3] !== undefined ? `ReplicaSet ${m[2]} 의 Pod 를 ${m[3]}개에서 ${m[4]}개로 ${verb}` : `ReplicaSet ${m[2]} 의 Pod 를 ${m[4]}개로 ${verb}`);
    }
    case "SuccessfulCreate": {
      const m = msg.match(/Created (pod|job):? (\S+)/i);
      return ok(m ? `${m[1]?.toLowerCase() === "job" ? "Job 을" : "Pod 를"} 만들었습니다: ${m[2]}` : "아래 리소스를 만들었습니다");
    }
    case "SuccessfulDelete": {
      const m = msg.match(/Deleted (pod|job):? (\S+)/i);
      return ok(m ? `${m[1]?.toLowerCase() === "job" ? "Job 을" : "Pod 를"} 지웠습니다: ${m[2]}` : "아래 리소스를 지웠습니다");
    }
    case "Scheduled": {
      const m = msg.match(/ to (\S+)$/);
      return ok(m ? `노드 ${m[1]} 에 배정했습니다` : "노드에 배정했습니다");
    }
    case "Pulling":
      return ok(quoted(msg) ? `이미지를 받기 시작했습니다 (${quoted(msg)})` : "이미지를 받기 시작했습니다");
    case "Pulled": {
      if (/already present/.test(msg)) return ok("이미지가 이미 노드에 있어 받지 않았습니다");
      const m = msg.match(/ in ([\d.]+m?s)/);
      return ok(m ? `이미지를 받았습니다 (${m[1]})` : "이미지를 받았습니다");
    }
    case "Created":
      return ok("컨테이너를 만들었습니다");
    case "Started":
      return ok("컨테이너를 시작했습니다");
    case "Killing":
      return ok("컨테이너를 멈추고 있습니다");
    case "Unhealthy":
      return ok(/Readiness/.test(msg) ? "준비 상태 검사(readiness)에 실패했습니다" : /Liveness/.test(msg) ? "생존 검사(liveness)에 실패했습니다" : /Startup/.test(msg) ? "시작 검사(startup)에 실패했습니다" : "상태 검사에 실패했습니다");
    case "BackOff":
      return ok(/pulling image/i.test(msg) ? "이미지 받기에 실패해, 간격을 늘려 가며 다시 시도합니다" : "컨테이너가 계속 죽어, 간격을 늘려 가며 다시 시작합니다");
    case "Failed":
      return ok(/pull/i.test(msg) ? "이미지를 받지 못했습니다" : "실패했습니다");
    case "FailedScheduling":
      return ok("배정할 노드를 찾지 못했습니다");
    default:
      return { text: s.reason || "기록", translated: false };
  }
}

const fileBase = (p: string) => (p.split(" ")[0] ?? "").split("/").pop() ?? "";
/** 부모가 컨테이너 런타임이면 컨테이너 밖(kubectl exec 등)에서 들어온 실행이다. */
export const fromOutside = (parent: string | undefined) => /containerd-shim|runc|conmon|crio/.test(fileBase(parent ?? ""));

/** 커널 함수로 무엇을 하려 했는지: 실행, 열기, 지우기, 권한 바꾸기, 쓰기. */
export function hookVerb(hook: string | undefined): string {
  const h = hook ?? "";
  if (/exec|bprm/.test(h)) return "실행";
  if (/unlink|rmdir/.test(h)) return "지우기";
  if (/chmod|setattr|setuid/.test(h)) return "권한 바꾸기";
  if (/write|permission/.test(h)) return "쓰기";
  if (/open/.test(h)) return "열기";
  return "실행";
}

/** Tetragon 단계: 막았는지, 무엇을 하려 했는지. */
function describeSecurity(s: StoryStep): StepText {
  // 실행은 프로그램 이름으로 (su 실행), 파일을 건드린 것은 경로로 (/sys/class/mem 열기)
  const verb = hookVerb(s.hook);
  const what = s.target ? `${verb === "실행" ? fileBase(s.target) : s.target}${s.targetsMore ? " 등" : ""} ${verb}` : "";
  switch (s.reason) {
    case "SIGKILL":
      return { text: `Tetragon 이 막았습니다 (프로세스 종료)${what ? ` — ${what}` : ""}`, translated: true };
    case "OVERRIDE":
      return { text: `Tetragon 이 호출을 거부했습니다${what ? ` — ${what}` : ""}`, translated: true };
    case "POST":
      return { text: `막지 않고 기록만 했습니다${what ? ` — ${what}` : ""}`, translated: true };
    case "EXEC":
      if (fromOutside(s.parent) && /\/\S*sh\b/.test(s.message ?? "")) return { text: "컨테이너 밖에서 셸에 접속했습니다 (kubectl exec 등)", translated: true };
      return { text: `컨테이너 안에서 ${fileBase(s.message ?? "") || "명령"} 을(를) 실행했습니다`, translated: true };
  }
  return { text: `Tetragon: ${s.reason || "기록"}`, translated: false };
}

/** "무슨 일": 자주 보는 reason 은 한국어 문장으로, 나머지는 원문 reason 그대로. */
export function describeStep(s: StoryStep): StepText {
  if (s.type === "event") return describeEvent(s);
  if (s.type === "security") return describeSecurity(s);
  if (s.type === "edit") return { text: `${s.object.kind} 의 내용(spec)을 바꿨습니다`, translated: true };
  if (s.type === "deploy") return { text: `커밋 ${shortRevision(s.message)} 의 동기화를 마쳤습니다 (앱 ${s.object.name})`, translated: true };
  if (s.type === "config") return { text: `설정 값이 바뀌었습니다 — 바뀐 키: ${changedKeysText(s)}`, translated: true };
  const status: Status | undefined = s.status;
  const now = status ? STATUS_LABEL[status] : "";
  const why = s.reason && s.reason !== "Pending" && s.reason !== "Terminating" ? ` (${s.reason})` : "";
  if (s.change === "Created") return { text: `만들어졌습니다${now ? ` — 상태: ${now}` : ""}${why}`, translated: true };
  if (s.change === "Deleted") return { text: s.reason === "GoneWhileUnwatched" ? "사라진 것을 확인했습니다 (수집이 끊긴 사이라 정확한 시각은 모름)" : "지워졌습니다", translated: true };
  if (status === "terminating" && s.prevStatus === "terminating") return { text: `종료 과정에서 컨테이너가 끝났습니다${why}`, translated: true };
  if (s.prevStatus && status && s.prevStatus !== status) return { text: `상태가 ${STATUS_LABEL[s.prevStatus]}에서 ${now}(으)로 바뀌었습니다${why}`, translated: true };
  return { text: `상태: ${now || "알 수 없음"}${why}`, translated: true };
}

const KEYS_SHOWN = 6;

/** 바뀐 ConfigMap 키. 볼 수 없거나 싣지 못한 것이 있으면 그것도 적는다. */
export function changedKeysText(c: { keys?: readonly string[]; keysMore?: boolean; keysHidden?: boolean }): string {
  const keys = c.keys ?? [];
  const rest = keys.length - KEYS_SHOWN;
  const parts = [keys.slice(0, KEYS_SHOWN).join(", ")];
  if (rest > 0) parts.push(c.keysMore ? `외 ${rest}개 이상` : `외 ${rest}개`);
  else if (c.keysMore) parts.push(keys.length > 0 ? "외 더 있음" : "이름을 기록하지 못한 키");
  if (c.keysHidden) parts.push(keys.length > 0 ? "(볼 권한이 없는 키는 빠져 있습니다)" : "볼 권한이 없는 키");
  return parts.filter(Boolean).join(" ");
}

/** 커밋 해시는 앞 7자만. 태그·차트 버전 같은 것은 그대로. */
export function shortRevision(rev: string | undefined): string {
  if (!rev) return "?";
  return /^[0-9a-f]{40}$/.test(rev) ? rev.slice(0, 7) : rev;
}

/** 저장소 주소와 리비전으로 커밋 페이지 주소를 만든다. GitHub·GitLab 류의 https 주소와 커밋 해시일 때만. */
export function commitUrl(repoURL: string | undefined, rev: string): string | null {
  if (!repoURL || !/^[0-9a-f]{40}$/.test(rev) || !/^https:\/\//.test(repoURL)) return null;
  return `${repoURL.replace(/\.git$/, "").replace(/\/$/, "")}/commit/${rev}`;
}

/** 단계를 가리키는 안정된 열쇠 (같은 초의 것들이 있으므로 순번을 붙인다). */
export function stepKey(s: StoryStep, index: number): string {
  return `${index}-${s.at}-${s.object.uid}-${s.reason}`;
}

export function filterSteps(steps: readonly StoryStep[], actor: string | null, objectUid: string | null): StoryStep[] {
  return steps.filter((s) => (actor === null || s.source === actor) && (objectUid === null || s.object.uid === objectUid));
}

/** "경고만": 구간 안의 WARN 단계만, 시간순 그대로. */
export function warnSteps(steps: readonly StoryStep[]): StoryStep[] {
  return steps.filter((s) => s.severity === "WARN");
}

// ---- 재생 ----

/** 단계가 재생에서 일어나는 시각. 화면에 적는 시각은 at 이다. */
export function stepTime(s: StoryStep): number | null {
  return parseTime(s.playAt ?? s.at);
}

/** 경고가 아니어도 무슨 일이 있었는지를 말해 주는 이벤트. 나머지는 배포마다 되풀이되거나 Pod 의 변화로 이미 보인다. */
const TELLING: ReadonlySet<string> = new Set(["ScalingReplicaSet", "SuccessfulRescale", "Quarantined", "Completed", "SawCompletedJob", "Preempted", "Evicted", "NodeNotReady", "NodeReady", "Rebooted"]);
const isBad = (s: Status | null | undefined) => s === "error" || s === "degraded";

/** 무슨 일이 있었는지를 말해 주는 단계인가. 경고와 파드 수, Pod 의 생성·준비·삭제, 나빠지거나 회복한 변화가 남는다. */
export function isKeyStep(s: StoryStep): boolean {
  if (s.type !== "event" && s.type !== "change") return true;
  if (s.type === "event") return s.severity === "WARN" || TELLING.has(s.reason);
  // ReplicaSet 의 상태는 그 아래 Pod 의 상태를 따라간다
  if (s.object.kind === "ReplicaSet") return false;
  const moved = s.status !== s.prevStatus;
  if (s.object.kind === "Pod") return s.change !== "Updated" || (moved && s.status !== "terminating");
  return moved && (isBad(s.status) || isBad(s.prevStatus));
}

/** 주요 단계만. 하나도 없으면 전부. */
export function keySteps(steps: StoryStep[]): StoryStep[] {
  const key = steps.filter(isKeyStep);
  return key.length > 0 ? key : steps;
}

/** 커서 시각까지 일어난 마지막 단계의 순번. 아직 아무 일도 없으면 -1. */
export function stepIndexAt(steps: readonly StoryStep[], t: number): number {
  let idx = -1;
  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i];
    const at = s ? stepTime(s) : null;
    if (at === null || at > t) break;
    idx = i;
  }
  return idx;
}

/**
 * 단계별 이동: 커서보다 뒤(dir 1)나 앞(dir -1)의 가장 가까운 단계 시각.
 * 같은 시각의 단계가 여럿이면 한 번에 지난다. 더 없으면 구간의 끝/처음으로 간다.
 */
export function adjacentStepTime(steps: readonly StoryStep[], t: number, dir: 1 | -1, win: Win): number {
  const times = steps.map(stepTime).filter((v): v is number => v !== null);
  if (dir > 0) {
    for (const at of times) if (at > t) return Math.min(at, win.to);
    return win.to;
  }
  for (let i = times.length - 1; i >= 0; i -= 1) {
    const at = times[i] as number;
    if (at < t) return Math.max(at, win.from);
  }
  return win.from;
}

export const SPEEDS = [1, 4, 16] as const;
export type Speed = (typeof SPEEDS)[number];

export interface PodAt {
  uid: string;
  name: string;
  owner: string;
  /** 그 시각의 단계. 막대에 칸이 없으면(같은 초에 지나간 단계 등) null */
  kind: SegmentKind | null;
  status: Status | null;
  reason: string;
}

export interface StateAt {
  t: number;
  desired: number | null;
  ready: number | null;
  available: number | null;
  upToDate: number | null;
  status: Status | null;
  reason: string;
  /** 그 시각에 있는 Pod (만들어진 뒤, 지워지기 전) */
  pods: PodAt[];
  /** 그 시각까지 일어난 마지막 단계의 순번 */
  stepIndex: number;
}

/** "이 시각의 상태": 커서 시각의 파드 수와, 그때 있는 Pod 들이 어느 단계인지. */
export function stateAt(story: StoryResponse, win: Win, t: number): StateAt {
  const p = pointAt(story.workload.points, t);
  const pods: PodAt[] = [];
  for (const m of storyPods(story)) {
    const created = parseTime(m.createdAt);
    const deleted = parseTime(m.deletedAt);
    if ((created !== null && created > t) || (deleted !== null && deleted <= t)) continue;
    const segs = phaseSegments(m, win);
    const seg = segs.find((s) => t >= s.from && t < s.to) ?? (t >= win.to ? segs[segs.length - 1] : undefined);
    const point = pointAt(m.points, t);
    pods.push({ uid: m.uid, name: m.name, owner: m.owner, kind: seg?.kind ?? null, status: point?.status ?? null, reason: point?.reason ?? "" });
  }
  return {
    t,
    desired: p?.desired ?? null,
    ready: p?.ready ?? null,
    available: p?.available ?? null,
    upToDate: p?.upToDate ?? null,
    status: p?.status ?? null,
    reason: p?.reason ?? "",
    pods,
    stepIndex: stepIndexAt(story.steps, t),
  };
}

export interface PodsAtGroup {
  /** 묶는 소유자 (ReplicaSet, Job …). 워크로드 바로 아래 Pod 는 워크로드 자신 */
  owner: StoryMember;
  pods: PodAt[];
}

/** "이 시각의 상태" 의 Pod 목록을 소유자별로 묶는다. 순서는 Pod 줄과 같다: 새로 만들어진 소유자가 먼저. */
export function podsAtByOwner(story: Pick<StoryResponse, "workload" | "members">, win: Win, pods: readonly PodAt[]): PodsAtGroup[] {
  const at = new Map(pods.map((p): [string, PodAt] => [p.uid, p]));
  const out: PodsAtGroup[] = [];
  for (const g of laneGroups(story, win).groups) {
    const here = g.pods.map((m) => at.get(m.uid)).filter((p): p is PodAt => p !== undefined);
    if (here.length > 0) out.push({ owner: g.owner, pods: here });
  }
  return out;
}

/** Pod 들을 단계별로 센 한 줄: "준비 완료 3 · 종료 중 1". */
export function summarizePods(pods: readonly PodAt[]): string {
  if (pods.length === 0) return "Pod 없음";
  const counts = new Map<string, number>();
  for (const p of pods) {
    const label = p.kind ? SEGMENT_LABEL[p.kind] : "단계 모름";
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const order = [...SEGMENT_ORDER.map((k) => SEGMENT_LABEL[k]), "단계 모름"];
  return [...counts.entries()]
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([label, n]) => `${label} ${n}`)
    .join(" · ");
}

/** 이미지 이름을 줄여서: 레지스트리 경로의 마지막 조각 + 태그(다이제스트는 앞 12자). */
export function shortImage(image: string): string {
  const [path = image, digest] = image.split("@");
  const last = path.split("/").pop() ?? path;
  if (!digest) return last;
  const hex = digest.split(":").pop() ?? digest;
  return `${last}@${hex.slice(0, 12)}`;
}

// ---- 링크 ----

const REPLAY_KINDS: ReadonlySet<string> = new Set(["Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob"]);

/** 재연 화면을 열 수 있는 종류 (워크로드). */
export function canReplay(kind: string): boolean {
  return REPLAY_KINDS.has(kind);
}

/** 재연 화면의 질의 문자열. from 이 없으면 최근 1시간, to 가 없으면 "지금까지". */
/** 재연으로 들어온 곳. 경로 표시와 왼쪽 메뉴가 이것을 따른다 (없으면 배포 기록). */
export type ReplayVia = "rollouts" | "incidents" | "graph" | "events" | "changes" | "security" | "overview";

export const VIA_LABEL: Record<ReplayVia, { label: string; pathname: string; search?: string }> = {
  rollouts: { label: "배포 기록", pathname: "/rollouts" },
  incidents: { label: "장애", pathname: "/incidents" },
  graph: { label: "관계 그래프", pathname: "/explore", search: "tab=graph" },
  events: { label: "이벤트", pathname: "/explore", search: "tab=events" },
  changes: { label: "변화 기록", pathname: "/explore", search: "tab=changes" },
  security: { label: "워크로드 보안", pathname: "/security" },
  overview: { label: "개요", pathname: "/" },
};

export function readVia(v: string | null): ReplayVia {
  return v !== null && v in VIA_LABEL ? (v as ReplayVia) : "rollouts";
}

export function replaySearch(p: { namespace?: string | null; from?: string | null; to?: string | null; t?: string | null; via?: ReplayVia | null }): string {
  const sp = new URLSearchParams();
  if (p.namespace) sp.set("namespace", p.namespace);
  if (p.from) sp.set("from", p.from);
  if (p.to) sp.set("to", p.to);
  if (p.t) sp.set("t", p.t);
  if (p.via && p.via !== "rollouts") sp.set("via", p.via);
  const s = sp.toString();
  return s ? `?${s}` : "";
}

/** 어떤 시각 앞뒤를 재연할 구간 (기본 앞뒤 10분). 지금을 넘으면 끝을 비운다. */
export function aroundWindow(t: number, now: number, padMs: number = 10 * MIN): { from: string; to: string | null } {
  const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
  return { from: iso(t - padMs), to: t + padMs >= now ? null : iso(t + padMs) };
}

/** 묶음의 처음부터 끝까지를 앞뒤 2분과 함께 재연하는 주소. 재연할 수 있는 종류가 아니면 null. 24시간을 넘으면 최근 쪽만 본다. */
export function groupReplay(root: { uid: string; kind: string }, first: number, latest: number, now: number, namespace: string | null, via: ReplayVia | null = null): { pathname: string; search: string } | null {
  if (!canReplay(root.kind) || !root.uid) return null;
  const pad = 2 * MIN;
  const win = aroundWindow(latest, now, pad);
  const from = aroundWindow(Math.max(first, latest - 23 * 60 * MIN), now, pad).from;
  return { pathname: `/replay/${encodeURIComponent(root.uid)}`, search: replaySearch({ namespace, from, to: win.to, t: from, via }) };
}
