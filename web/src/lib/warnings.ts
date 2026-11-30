import type { TimelineBucket } from "../api/types";
import { formatHm, parseTime } from "./time";

export interface WarnBar {
  /** 막대가 덮는 구간의 시작 (ms) */
  start: number;
  /** 구간의 끝 (ms) */
  end: number;
  warnings: number;
}

/** 촘촘한 구간을 group 개씩 합쳐 읽을 수 있는 굵기의 막대로 만든다. */
export function warnBars(buckets: readonly TimelineBucket[], bucketSeconds: number, group: number): WarnBar[] {
  const size = bucketSeconds * 1000;
  const n = Math.max(1, Math.floor(group));
  const out: WarnBar[] = [];
  for (let i = 0; i < buckets.length; i += n) {
    const first = buckets[i];
    const start = first ? parseTime(first.t) : null;
    if (start === null) continue;
    let warnings = 0;
    let count = 0;
    for (let j = i; j < Math.min(i + n, buckets.length); j += 1) {
      warnings += buckets[j]?.warnings ?? 0;
      count += 1;
    }
    out.push({ start, end: start + size * count, warnings });
  }
  return out;
}

const NICE_SPANS = [15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400];

/** 막대 하나가 "2분", "10분" 처럼 말하기 쉬운 길이가 되고 전체가 45개를 넘지 않도록, 합칠 구간 수를 고른다. */
export function groupSize(bucketCount: number, bucketSeconds: number, maxBars = 45): number {
  if (bucketCount <= 0 || bucketSeconds <= 0) return 1;
  for (const span of NICE_SPANS) {
    const n = span / bucketSeconds;
    if (Number.isInteger(n) && n >= 1 && bucketCount / n <= maxBars) return n;
  }
  return Math.max(1, Math.ceil(bucketCount / maxBars));
}

/** 차트 위에 놓는 한 줄 결론. */
export function warningTakeaway(bars: readonly WarnBar[], rangeLabel: string, now: number): string {
  let total = 0;
  let peak: WarnBar | null = null;
  for (const b of bars) {
    total += b.warnings;
    if (b.warnings > 0 && (peak === null || b.warnings > peak.warnings)) peak = b;
  }
  if (total === 0 || peak === null) return `최근 ${rangeLabel}: 경고 이벤트가 없었습니다`;
  const n = total.toLocaleString("ko-KR");
  if (peak.warnings === total) return `최근 ${rangeLabel}: 경고 ${n}건, 모두 ${formatHm(peak.start, now)} 무렵에 발생`;
  return `최근 ${rangeLabel}: 경고 ${n}건, ${formatHm(peak.start, now)} 무렵에 가장 많았음 (${peak.warnings.toLocaleString("ko-KR")}건)`;
}

/** y 축 눈금: 0 과 "보기 좋은" 최댓값, 그 절반. */
export function niceMax(max: number): number {
  if (max <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 4, 6, 8, 10]) if (m * pow >= max) return m * pow;
  return 10 * pow;
}
