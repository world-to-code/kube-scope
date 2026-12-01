import { memo } from "react";
import { areaPath, linePath, segments, type UsagePoint } from "../lib/usage";

/** 값 옆에 두는 작은 추이. 세로축은 0부터 이 Pod 의 최댓값까지라, 다른 행과 높이를 비교하지 않는다. */
export const Sparkline = memo(function Sparkline({ points, from, to, step, width = 72, height = 24 }: { points: readonly UsagePoint[]; from: number; to: number; step: number; width?: number; height?: number }) {
  const segs = segments(points, step);
  const max = Math.max(...points.map((p) => p.v), 0) || 1;
  const x = (t: number) => 2 + ((t - from) / Math.max(1, to - from)) * (width - 4);
  const y = (v: number) => height - 2 - (v / max) * (height - 4);
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden className="shrink-0">
      <line x1="0" x2={width} y1={height - 0.5} y2={height - 0.5} stroke="var(--line)" />
      <path d={areaPath(segs, x, y, height - 1)} fill="var(--chart)" opacity="0.12" />
      <path d={linePath(segs, x, y)} fill="none" stroke="var(--chart)" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
});
