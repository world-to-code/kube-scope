import { memo, useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { formatClock, formatTick } from "../lib/time";
import { areaPath, formatUsage, latest, linePath, METRIC_LABEL, niceMax, segments, type UsageMetric, type UsagePoint } from "../lib/usage";

const H = 128;
const TOP = 8;

/** Pod 하나의 CPU 나 메모리 추이. 마우스나 ←/→ 로 시점마다 값을 보고, 표로도 볼 수 있다. */
export const UsageChart = memo(function UsageChart({
  metric,
  points,
  from,
  to,
  step,
  request,
  live,
  limit = null,
  marks = [],
  requestLabel = "요청",
}: {
  metric: UsageMetric;
  points: readonly UsagePoint[];
  from: number;
  to: number;
  step: number;
  /** Pod 의 요청량. 모르면 null */
  request: number | null;
  live: boolean;
  /** 한도 (넘으면 OOM·스로틀링). 주면 선을 긋는다 */
  limit?: number | null;
  /** request 선의 이름. 추천 값을 그릴 때 "추천" */
  requestLabel?: string;
  /** 세로 표시 (재시작 등) */
  marks?: readonly { t: number; label: string; tone: "error" | "warn" }[];
}) {
  const [picked, setPicked] = useState<number | null>(null);
  const titleId = useId();
  const peak = points.reduce((a, p) => Math.max(a, p.v), 0);
  // 요청량이 실제 사용량보다 훨씬 크면 선을 그리지 않는다. 그리면 사용량이 바닥에 붙어 변화가 보이지 않는다.
  const showRequest = request !== null && request > 0 && request <= peak * 3;
  const showLimit = limit !== null && limit > 0;
  const max = niceMax(Math.max(peak, showRequest ? request : 0, showLimit ? limit : 0), metric);
  const x = (t: number) => ((t - from) / Math.max(1, to - from)) * 100;
  const y = (v: number) => TOP + (1 - v / max) * (H - TOP);
  const d = useMemo(() => {
    const segs = segments(points, step);
    return { line: linePath(segs, x, y), area: areaPath(segs, x, y, H) };
    // x, y 는 아래 값에만 달려 있다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, step, from, to, max]);

  const now = latest(points, to);
  const hover = picked === null ? undefined : points[Math.min(picked, points.length - 1)];
  const span = to - from;

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width <= 0 || points.length === 0) return;
    const t = from + ((e.clientX - r.left) / r.width) * span;
    setPicked(points.reduce((best, p, i) => (Math.abs(p.t - t) < Math.abs((points[best] as UsagePoint).t - t) ? i : best), 0));
  };
  const onKey = (e: KeyboardEvent) => {
    const last = points.length - 1;
    if (last < 0 || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const cur = picked ?? last;
    setPicked(e.key === "Home" ? 0 : e.key === "End" ? last : Math.max(0, Math.min(last, cur + (e.key === "ArrowLeft" ? -1 : 1))));
  };

  return (
    <figure className="min-w-0" aria-labelledby={titleId}>
      <figcaption className="mb-1 flex flex-wrap items-baseline gap-x-2 text-sm">
        <span id={titleId} className="font-bold text-ink">
          {METRIC_LABEL[metric]}
        </span>
        <span className="tnum text-base font-bold text-ink">{now ? formatUsage(now.v, metric) : "—"}</span>
        <span className="tnum text-xs text-ink-3">
          최고 {formatUsage(peak, metric)}
          {request !== null ? ` · ${requestLabel} ${formatUsage(request, metric)}` : ""}
          {request !== null && request > 0 && now ? ` (${requestLabel}의 ${Math.round((now.v / request) * 100)}%)` : ""}
          {showLimit ? ` · 한도 ${formatUsage(limit, metric)} (최고가 한도의 ${Math.round((peak / limit) * 100)}%)` : ""}
        </span>
      </figcaption>
      <div className="grid grid-cols-[52px_minmax(0,1fr)]">
        <div className="relative" style={{ height: H }} aria-hidden>
          {[0, max / 2, max].map((v) => (
            <span key={v} className="tnum absolute right-2 -translate-y-1/2 text-xs text-ink-3" style={{ top: y(v) }}>
              {v === 0 ? "0" : formatUsage(v, metric)}
            </span>
          ))}
        </div>
        <div
          className="relative cursor-crosshair touch-pan-y rounded-sm"
          style={{ height: H }}
          tabIndex={0}
          role="slider"
          aria-label={`${METRIC_LABEL[metric]} 사용량, 좌우 화살표로 시점 이동`}
          aria-valuemin={0}
          aria-valuemax={Math.max(0, points.length - 1)}
          aria-valuenow={Math.min(picked ?? points.length - 1, points.length - 1)}
          aria-valuetext={((p) => (p ? `${formatClock(p.t, to)}, ${formatUsage(p.v, metric)}` : "측정값 없음"))(hover ?? points[points.length - 1])}
          onPointerMove={onMove}
          onPointerDown={onMove}
          onPointerLeave={() => setPicked(null)}
          onKeyDown={onKey}
          onBlur={() => setPicked(null)}
        >
          {[0, max / 2, max].map((v) => (
            <span key={v} className={`absolute inset-x-0 border-t ${v === 0 ? "border-line-strong" : "border-line"}`} style={{ top: y(v) }} />
          ))}
          <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" aria-hidden className="absolute inset-0 h-full w-full overflow-visible">
            <path d={d.area} fill="var(--chart)" opacity="0.1" />
            <path d={d.line} fill="none" stroke="var(--chart)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </svg>
          {showRequest ? (
            <span className="pointer-events-none absolute inset-x-0 border-t-2 border-dotted border-ink-3" style={{ top: y(request) }}>
              <span className="absolute left-1 bottom-0.5 rounded-sm bg-surface px-1 text-xs text-ink-2">{requestLabel}</span>
            </span>
          ) : null}
          {showLimit ? (
            <span className="pointer-events-none absolute inset-x-0 border-t-2 border-dashed border-st-error" style={{ top: y(limit) }}>
              <span className="absolute right-1 bottom-0.5 rounded-sm bg-surface px-1 text-xs font-semibold text-st-error">한도</span>
            </span>
          ) : null}
          {marks.map((m, i) =>
            m.t < from || m.t > to ? null : (
              <span
                key={`${m.t}-${i}`}
                title={m.label}
                className={`pointer-events-none absolute inset-y-0 w-0.5 ${m.tone === "error" ? "bg-st-error" : "bg-st-degraded"} opacity-80`}
                style={{ left: `${x(m.t)}%` }}
              />
            ),
          )}
          {now ? (
            <span
              aria-hidden
              className={`pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface bg-[var(--chart)] ${live ? "usage-now" : ""}`}
              style={{ left: `${x(now.t)}%`, top: y(now.v) }}
            />
          ) : null}
          {hover ? (
            <>
              <span className="pointer-events-none absolute inset-y-0 w-px bg-ink-3" style={{ left: `${x(hover.t)}%` }} />
              <span className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface bg-[var(--chart)]" style={{ left: `${x(hover.t)}%`, top: y(hover.v) }} />
              <span
                className="tnum pointer-events-none absolute top-1 z-10 rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-xs whitespace-nowrap shadow-[var(--shadow-pop)]"
                style={x(hover.t) > 55 ? { right: `${100 - x(hover.t)}%`, marginRight: 8 } : { left: `${x(hover.t)}%`, marginLeft: 8 }}
              >
                <span className="block text-sm font-bold text-ink">{formatUsage(hover.v, metric)}</span>
                <span className="text-ink-2">{formatClock(hover.t, to)}</span>
              </span>
            </>
          ) : null}
        </div>
        <span />
        <div className="tnum flex justify-between pt-1 text-xs text-ink-3" aria-hidden>
          <span>{formatTick(from, span)}</span>
          <span>{formatTick(from + span / 2, span)}</span>
          <span>{live ? "지금" : formatTick(to, span)}</span>
        </div>
      </div>
    </figure>
  );
});
