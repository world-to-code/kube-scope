import { useMemo, useState } from "react";
import { ErrorState, SkeletonBlock } from "../../components/States";
import { useUrlState } from "../../lib/params";
import { RANGES, formatHm, formatSpan, formatTick } from "../../lib/time";
import { useTimeline } from "../../lib/useTimeline";
import { groupSize, niceMax, warnBars, warningTakeaway } from "../../lib/warnings";
import { CARD } from "./card";

const CHART_H = 96;

/** 경고 이벤트 추이 */
export function WarningChart() {
  const [url] = useUrlState();
  const { win, timeline, now } = useTimeline();
  const [hover, setHover] = useState<number | null>(null);
  const rangeLabel = RANGES.find((r) => r.key === url.range)?.label ?? "";

  const bars = useMemo(() => {
    const d = timeline.data;
    return d ? warnBars(d.buckets, d.bucketSeconds, groupSize(d.buckets.length, d.bucketSeconds)) : [];
  }, [timeline.data]);
  const max = useMemo(() => niceMax(bars.reduce((m, b) => Math.max(m, b.warnings), 0)), [bars]);
  const barSeconds = bars[0] ? (bars[0].end - bars[0].start) / 1000 : 0;
  const span = win.to - win.from;
  const hovered = hover === null ? null : (bars[hover] ?? null);
  const ticks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <section aria-labelledby="warn-title" className={`${CARD} flex flex-col px-5 py-4`}>
      <h2 id="warn-title" className="text-base font-bold text-ink" title={barSeconds > 0 ? `막대 하나가 ${formatSpan(barSeconds)}` : undefined}>
        경고 이벤트
      </h2>
      {timeline.isError && !timeline.data ? (
        <ErrorState compact error={timeline.error} onRetry={() => void timeline.refetch()} />
      ) : !timeline.data ? (
        <SkeletonBlock className="mt-3 h-[130px] w-full" />
      ) : (
        <>
          <p className="mt-0.5 text-sm text-ink-2">{warningTakeaway(bars, rangeLabel, now)}</p>
          <div className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
            <div className="tnum relative w-9 text-right text-2xs text-ink-3" style={{ height: CHART_H }} aria-hidden>
              <span className="absolute top-0 right-0 -translate-y-1/2">{max}건</span>
              <span className="absolute top-1/2 right-0 -translate-y-1/2">{max / 2}</span>
              <span className="absolute right-0 bottom-0 translate-y-1/2">0</span>
            </div>
            <div
              className="relative border-b border-line-strong"
              style={{ height: CHART_H }}
              role="img"
              aria-label={warningTakeaway(bars, rangeLabel, now)}
              onPointerLeave={() => setHover(null)}
            >
              <span className="absolute inset-x-0 top-0 border-t border-dashed border-line" aria-hidden />
              <span className="absolute inset-x-0 top-1/2 border-t border-dashed border-line" aria-hidden />
              <div className="absolute inset-0 flex items-end">
                {bars.map((b, i) => (
                  <div key={b.start} className="flex h-full min-w-0 flex-1 items-end px-px" onPointerEnter={() => setHover(i)}>
                    <div
                      className={`w-full rounded-t-[2px] ${hover === i ? "bg-ink" : "bg-st-degraded"}`}
                      style={{ height: b.warnings > 0 ? `${Math.max(3, (b.warnings / max) * 100)}%` : hover === i ? 2 : 0 }}
                    />
                  </div>
                ))}
              </div>
              {hovered !== null && hover !== null ? (
                <div
                  className={`tnum pointer-events-none absolute bottom-full z-10 mb-1 rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-sm whitespace-nowrap shadow-pop ${hover > bars.length / 2 ? "right-0" : "left-0"}`}
                >
                  <span className="font-bold">
                    {formatHm(hovered.start, now)} ~ {formatHm(hovered.end, now)}
                  </span>
                  <span className="ml-2 text-ink-2">경고 {hovered.warnings}건</span>
                </div>
              ) : null}
            </div>
            <span />
            <div className="tnum relative mt-1.5 h-4 text-2xs text-ink-3" aria-hidden>
              {ticks.map((f, i) => (
                <span key={f} className={`absolute top-0 whitespace-nowrap ${i === 0 ? "" : i === ticks.length - 1 ? "-translate-x-full" : "-translate-x-1/2"}`} style={{ left: `${f * 100}%` }}>
                  {i === ticks.length - 1 && win.anchoredToNow && url.atMs === null ? "지금" : formatTick(win.from + span * f, span)}
                </span>
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
