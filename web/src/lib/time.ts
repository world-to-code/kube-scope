export type RangeKey = "15m" | "1h" | "6h" | "24h" | "7d";

export interface RangePreset {
  key: RangeKey;
  ms: number;
  label: string;
}

const MIN = 60_000;
const HOUR = 60 * MIN;

export const RANGES: readonly RangePreset[] = [
  { key: "15m", ms: 15 * MIN, label: "15분" },
  { key: "1h", ms: HOUR, label: "1시간" },
  { key: "6h", ms: 6 * HOUR, label: "6시간" },
  { key: "24h", ms: 24 * HOUR, label: "24시간" },
  { key: "7d", ms: 7 * 24 * HOUR, label: "7일" },
];

export const DEFAULT_RANGE: RangeKey = "1h";
export const TIMELINE_BUCKETS = 120;

export function isRangeKey(v: string | null): v is RangeKey {
  return v !== null && RANGES.some((r) => r.key === v);
}

export function rangeMs(key: RangeKey): number {
  return RANGES.find((r) => r.key === key)?.ms ?? HOUR;
}

/** RFC 3339 UTC, 초 단위 (API 형식). */
export function toIso(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
}

/** ISO 문자열 → epoch ms. 해석할 수 없으면 null. */
export function parseTime(v: string | null | undefined): number | null {
  if (!v) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

export interface TimeWindow {
  from: number;
  to: number;
  /** 창의 오른쪽 끝이 "지금" 인가. 그렇다면 커서를 끝까지 밀면 LIVE 로 돌아간다. */
  anchoredToNow: boolean;
}

/**
 * 시간 막대가 보여 줄 창을 정한다.
 * - 기본은 [now - range, now].
 * - `at` 이 그 창보다 과거면 `at` 을 가운데 두도록 창을 옮긴다 (딥링크로 들어온 경우).
 * - 수집 시작(`oldest`)보다 앞은 볼 것이 없으므로 왼쪽 끝을 oldest 로 자른다.
 */
export function resolveWindow(input: { now: number; rangeMs: number; at: number | null; oldest: number | null }): TimeWindow {
  const { now, rangeMs: span, at, oldest } = input;
  let to = now;
  let anchoredToNow = true;
  if (at !== null && at < now - span) {
    to = Math.min(now, at + span / 2);
    anchoredToNow = to >= now;
  }
  let from = to - span;
  if (oldest !== null && from < oldest) {
    from = Math.min(oldest, to - 1000);
    if (!anchoredToNow) {
      // 왼쪽이 잘리면 남는 폭만큼 오른쪽으로 민다.
      to = Math.min(now, from + span);
      anchoredToNow = to >= now;
    }
  }
  return { from, to, anchoredToNow };
}

/** 프리셋이 수집 범위 안에서 쓸모 있는가 (직전 프리셋보다 더 과거를 볼 수 있을 때만). */
export function availableRanges(now: number, oldest: number | null): readonly RangePreset[] {
  if (oldest === null) return RANGES.slice(0, 2);
  const have = now - oldest;
  return RANGES.filter((_r, i) => {
    const prev = RANGES[i - 1];
    return i === 0 || (prev !== undefined && have > prev.ms);
  });
}

/** 0..1 비율 → 창 안의 시각. */
export function timeAtFraction(w: TimeWindow, fraction: number): number {
  const f = Math.min(1, Math.max(0, fraction));
  return w.from + (w.to - w.from) * f;
}

export function fractionOfTime(w: TimeWindow, t: number): number {
  const span = w.to - w.from;
  if (span <= 0) return 1;
  return Math.min(1, Math.max(0, (t - w.from) / span));
}

/**
 * 커서를 `delta` 걸음(걸음 = stepMs) 옮긴 결과. null 은 LIVE.
 * 지금에 고정된 창에서 오른쪽 끝에 닿으면 LIVE 로 돌아간다.
 */
export function stepCursor(w: TimeWindow, at: number | null, delta: number, stepMs: number): number | null {
  const current = at ?? w.to;
  const next = Math.round((current + delta * stepMs) / 1000) * 1000;
  return snapCursor(w, next, stepMs);
}

/** 창 밖으로 나가지 않게 자르고, 오른쪽 끝(지금)에 붙으면 LIVE(null). */
export function snapCursor(w: TimeWindow, t: number, stepMs: number): number | null {
  if (w.anchoredToNow && t >= w.to - stepMs / 2) return null;
  return Math.min(w.to, Math.max(w.from, t));
}

// ---- 표시 ----

const pad = (n: number) => String(n).padStart(2, "0");

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** 브라우저 로컬 시간대, 초까지. 기준 시각과 날짜가 다르면 월-일을 붙인다. */
export function formatClock(ms: number, ref: number = Date.now()): string {
  const d = new Date(ms);
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return sameDay(d, new Date(ref)) ? clock : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clock}`;
}

/** 날짜를 늘 붙인 시각 (로컬): 월-일 시:분:초, 기준 시각과 해가 다르면 연도까지. 장애처럼 나중에 다시 보는 기록에 쓴다. */
export function formatDated(ms: number, ref: number = Date.now()): string {
  const d = new Date(ms);
  const clock = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return d.getFullYear() === new Date(ref).getFullYear() ? clock : `${d.getFullYear()}-${clock}`;
}

/** 연-월-일 시:분:초 (로컬). 툴팁과 배너용. */
export function formatFull(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 축 눈금용. 창이 하루를 넘으면 날짜를, 아니면 시:분을 쓴다. */
export function formatTick(ms: number, spanMs: number): string {
  const d = new Date(ms);
  if (spanMs > 24 * HOUR) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}시`;
  if (spanMs <= 15 * MIN) return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 기준 시각에서 본 상대 시간. */
export function formatRelative(ms: number, ref: number): string {
  const diff = ref - ms;
  const abs = Math.abs(diff);
  const suffix = diff >= 0 ? "전" : "후";
  // 화면의 "지금" 은 10초 단위로 움직이므로, 살짝 앞선 시각도 "방금" 으로 본다.
  if (abs < 5_000 || (diff < 0 && abs < 30_000)) return "방금";
  if (abs < MIN) return `${Math.floor(abs / 1000)}초 ${suffix}`;
  if (abs < HOUR) return `${Math.floor(abs / MIN)}분 ${suffix}`;
  if (abs < 24 * HOUR) return `${Math.floor(abs / HOUR)}시간 ${suffix}`;
  return `${Math.floor(abs / (24 * HOUR))}일 ${suffix}`;
}

/** 목록을 나누는 때: 최근 1시간, 오늘, 어제, 그 앞은 날짜. */
export function formatWhen(ms: number, ref: number): string {
  if (ref - ms < HOUR) return "최근 1시간";
  const d = new Date(ms);
  const day = new Date(ref);
  if (sameDay(d, day)) return "오늘";
  day.setDate(day.getDate() - 1);
  return sameDay(d, day) ? "어제" : `${d.getMonth() + 1}월 ${d.getDate()}일`;
}

/** 눈금 위치(창 안에서 고르게 n 개). */
export function axisTicks(w: TimeWindow, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= n; i += 1) out.push(w.from + ((w.to - w.from) * i) / n);
  return out;
}

/** 이어진 시간: "35분째", "1시간 35분째", "2일 3시간째". */
export function formatDuration(ms: number): string {
  const m = Math.max(0, Math.floor(ms / MIN));
  if (m < 1) return "방금부터";
  if (m < 60) return `${m}분째`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 === 0 ? `${h}시간째` : `${h}시간 ${m % 60}분째`;
  const d = Math.floor(h / 24);
  return h % 24 === 0 ? `${d}일째` : `${d}일 ${h % 24}시간째`;
}

/** 끝난 일의 길이: "35분", "1시간 35분", "2일 3시간". 1분이 안 되면 "1분 안". */
export function formatLasted(ms: number): string {
  const m = Math.max(0, Math.floor(ms / MIN));
  if (m < 1) return "1분 안";
  if (m < 60) return `${m}분`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 === 0 ? `${h}시간` : `${h}시간 ${m % 60}분`;
  const d = Math.floor(h / 24);
  return h % 24 === 0 ? `${d}일` : `${d}일 ${h % 24}시간`;
}

/** 구간 길이를 말로: 15초, 1분, 6분, 2.8시간. */
export function formatSpan(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}초`;
  if (seconds < 3600) {
    const m = seconds / 60;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}분`;
  }
  const h = seconds / 3600;
  return `${Number.isInteger(h) ? h : h.toFixed(1)}시간`;
}

/**
 * 커서에서 가장 가까운 "경고가 있었거나 리소스가 나빠진 구간" 의 끝 시각. dir -1 은 이전, +1 은 다음. 없으면 null.
 * 구간의 끝으로 가는 이유: 그 구간에서 나빠진 것이 이미 반영된 상태를 보기 위해서다.
 */
export function adjacentBadTime(
  buckets: ReadonlyArray<{ t: string; bad: number; warnings: number }>,
  bucketMs: number,
  cursor: number,
  dir: -1 | 1,
): number | null {
  let best: number | null = null;
  for (const b of buckets) {
    if (b.bad <= 0 && b.warnings <= 0) continue;
    const start = parseTime(b.t);
    if (start === null) continue;
    const end = start + bucketMs;
    if (dir < 0 && end < cursor - 500 && (best === null || end > best)) best = end;
    if (dir > 0 && end > cursor + 500 && (best === null || end < best)) best = end;
  }
  return best;
}

/** 시:분 (로컬). 기준 시각과 날짜가 다르면 월-일을 붙인다. */
export function formatHm(ms: number, ref: number = Date.now()): string {
  const d = new Date(ms);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return sameDay(d, new Date(ref)) ? hm : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}
