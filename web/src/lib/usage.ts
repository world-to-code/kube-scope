import type { PodUsage, UsageResponse } from "../api/types";

export type UsageMetric = "cpu" | "memory";
export const METRIC_LABEL: Record<UsageMetric, string> = { cpu: "CPU", memory: "메모리" };

/** 그래프의 점 하나. CPU 는 코어, 메모리는 바이트다. */
export interface UsagePoint {
  t: number;
  v: number;
}

export function pointsOf(p: PodUsage | undefined, metric: UsageMetric): UsagePoint[] {
  return (p?.points ?? []).map(([t, cpu, memory]) => ({ t: t * 1000, v: metric === "cpu" ? cpu / 1e6 : memory }));
}

/** 측정이 끊긴 곳에서 나눈다. 없는 값을 선으로 잇지 않는다. */
export function segments(points: readonly UsagePoint[], stepSeconds: number): UsagePoint[][] {
  const gap = Math.max(stepSeconds, 30) * 2500;
  const out: UsagePoint[][] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    const prev = last?.[last.length - 1];
    if (last && prev && p.t - prev.t <= gap) last.push(p);
    else out.push([p]);
  }
  return out;
}

/** 최근 3분 안의 마지막 값. 더 오래됐으면 "지금" 이 아니므로 null 이다. */
export function latest(points: readonly UsagePoint[], to: number): UsagePoint | null {
  const p = points[points.length - 1];
  return p && to - p.t <= 180_000 ? p : null;
}

/** CPU(코어): 0.25 → "250m", 1.5 → "1.50". 메모리(바이트): "154.2Mi". */
export function formatUsage(v: number, metric: UsageMetric): string {
  if (metric === "cpu") {
    if (v >= 1) return v >= 10 ? v.toFixed(1) : v.toFixed(2);
    const m = v * 1000;
    return m === 0 ? "0m" : m < 0.1 ? "<0.1m" : m < 10 ? `${Number(m.toFixed(1))}m` : `${Math.round(m)}m`;
  }
  for (const [unit, size] of [["Gi", 2 ** 30], ["Mi", 2 ** 20], ["Ki", 2 ** 10]] as const) {
    if (v >= size) return `${Number((v / size).toFixed(v >= 100 * size ? 0 : 1))}${unit}`;
  }
  return `${Math.round(v)}B`;
}

/** 축의 끝값: 1, 2, 5 배수로 올린다. 메모리는 2의 거듭제곱으로 올려 눈금이 Mi·Gi 로 딱 떨어지게 한다. */
export function niceMax(v: number, metric: UsageMetric): number {
  if (!(v > 0)) return metric === "cpu" ? 0.001 : 2 ** 20;
  if (metric === "memory") return 2 ** Math.ceil(Math.log2(v));
  const base = 10 ** Math.floor(Math.log10(v));
  return base * ([1, 2, 5, 10].find((m) => v <= base * m * (1 + 1e-9)) ?? 10);
}

/** SVG path. 가로는 0~100(%), 세로는 0~height. 점이 하나뿐인 조각은 길이 0 인 선이라 둥근 끝이 점으로 보인다. */
export function linePath(segs: readonly UsagePoint[][], x: (t: number) => number, y: (v: number) => number): string {
  return segs.map((s) => s.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.t).toFixed(2)} ${y(p.v).toFixed(2)}`).join("") + (s.length === 1 ? "h0" : "")).join("");
}

export function areaPath(segs: readonly UsagePoint[][], x: (t: number) => number, y: (v: number) => number, bottom: number): string {
  return segs
    .filter((s) => s.length > 1)
    .map((s) => {
      const first = s[0] as UsagePoint;
      const last = s[s.length - 1] as UsagePoint;
      return `${linePath([s], x, y)}L${x(last.t).toFixed(2)} ${bottom}L${x(first.t).toFixed(2)} ${bottom}Z`;
    })
    .join("");
}

/** 목록에서 uid 로 찾는다. */
export interface UsageIndex {
  from: number;
  to: number;
  step: number;
  pods: ReadonlyMap<string, PodUsage>;
}

export function indexUsage(r: UsageResponse | undefined): UsageIndex | undefined {
  return r ? { from: Date.parse(r.from), to: Date.parse(r.to), step: r.stepSeconds, pods: new Map(r.items.map((p) => [p.uid, p])) } : undefined;
}

/** 사용량을 보여 줄 종류: Pod 와, Pod 를 만드는 것. */
export const USAGE_KINDS: ReadonlySet<string> = new Set(["Pod", "Deployment", "ReplicaSet", "StatefulSet", "DaemonSet", "Job", "CronJob", "Cluster", "InferenceService", "Workflow"]);

/** 48시간이 넘는 기간은 Prometheus 를 연결했을 때만 나온다 (meta.usageMaxMinutes). */
export const USAGE_RANGES = [
  { minutes: 15, label: "15분" },
  { minutes: 60, label: "1시간" },
  { minutes: 360, label: "6시간" },
  { minutes: 1440, label: "24시간" },
  { minutes: 4320, label: "3일" },
  { minutes: 10080, label: "7일" },
] as const;
