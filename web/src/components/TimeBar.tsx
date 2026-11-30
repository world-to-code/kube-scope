import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { TimelineBucket, TimelineResponse } from "../api/types";
import { useTimeline } from "../lib/useTimeline";
import { useUrlState } from "../lib/params";
import {
  TIMELINE_BUCKETS,
  availableRanges,
  axisTicks,
  formatClock,
  formatFull,
  formatRelative,
  formatTick,
  fractionOfTime,
  parseTime,
  snapCursor,
  stepCursor,
  timeAtFraction,
  toIso,
} from "../lib/time";
import { errorMessage } from "../lib/errors";

const KEY_COMMIT_MS = 220;

interface Draft {
  /** null = LIVE */
  value: number | null;
  /** URL 에 반영을 요청했을 때의 URL 값. 그 뒤로 URL 이 바뀌면 이 초안은 버린다. */
  committedFrom: number | null | undefined;
}

/** 막대 그림. 커서를 끄는 동안 다시 그리지 않도록 분리해 memo 한다. */
const Histogram = memo(function Histogram({ data, from, to }: { data: TimelineResponse | undefined; from: number; to: number }) {
  const span = to - from;
  const bars = useMemo(() => {
    if (!data || span <= 0) return { items: [], max: 1 };
    let max = 3;
    for (const b of data.buckets) max = Math.max(max, b.warnings + b.bad);
    const w = (data.bucketSeconds * 1000) / span;
    const items = data.buckets
      .map((b) => {
        const t = parseTime(b.t) ?? 0;
        return { b, x: (t - from) / span, w };
      })
      .filter((it) => it.x + it.w > 0 && it.x < 1);
    return { items, max };
  }, [data, from, span]);

  return (
    <svg className="absolute inset-0 h-full w-full" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden>
      <defs>
        <pattern id="warn-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="5" height="5" fill="var(--st-degraded)" opacity="0.28" />
          <rect width="2.2" height="5" fill="var(--st-degraded)" />
        </pattern>
      </defs>
      {bars.items.map(({ b, x, w }) => {
        const badH = (b.bad / bars.max) * 92;
        const warnH = (b.warnings / bars.max) * 92;
        const px = x * 1000 + 0.6;
        const pw = Math.max(1.2, w * 1000 - 1.2);
        return (
          <g key={b.t}>
            {b.changes + b.events > 0 ? <rect x={px} y={97} width={pw} height={3} fill="var(--line-strong)" /> : null}
            {b.bad > 0 ? <rect x={px} y={96 - badH} width={pw} height={badH} fill="var(--st-error)" /> : null}
            {b.warnings > 0 ? <rect x={px} y={96 - badH - warnH} width={pw} height={warnH} fill="url(#warn-hatch)" /> : null}
          </g>
        );
      })}
    </svg>
  );
});

function findBucket(data: TimelineResponse | undefined, t: number): TimelineBucket | null {
  if (!data) return null;
  const size = data.bucketSeconds * 1000;
  for (const b of data.buckets) {
    const start = parseTime(b.t);
    if (start !== null && t >= start && t < start + size) return b;
  }
  return null;
}

export function TimeBar() {
  const [url, update] = useUrlState();
  const { win, timeline, now, oldest } = useTimeline();
  const stepMs = (win.to - win.from) / TIMELINE_BUCKETS;

  const [draft, setDraft] = useState<Draft | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const dragging = useRef(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const keyTimer = useRef<number | null>(null);

  const draftActive = draft !== null && (draft.committedFrom === undefined || draft.committedFrom === url.atMs);
  const cursor = draftActive ? draft.value : url.atMs;
  const isLive = cursor === null;

  const commit = useCallback(
    (value: number | null) => {
      setDraft({ value, committedFrom: url.atMs });
      update({ at: value === null ? null : toIso(value) }, { replace: true });
    },
    [update, url.atMs],
  );

  useEffect(
    () => () => {
      if (keyTimer.current !== null) window.clearTimeout(keyTimer.current);
    },
    [],
  );

  const timeFromPointer = (clientX: number): number | null => {
    const el = trackRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return null;
    return timeAtFraction(win, (clientX - rect.left) / rect.width);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const t = timeFromPointer(e.clientX);
    if (t === null) return;
    dragging.current = true;
    setHover(null);
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDraft({ value: snapCursor(win, Math.round(t / 1000) * 1000, stepMs), committedFrom: undefined });
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const t = timeFromPointer(e.clientX);
    if (t === null) return;
    if (dragging.current) setDraft({ value: snapCursor(win, Math.round(t / 1000) * 1000, stepMs), committedFrom: undefined });
    else setHover(t);
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    const t = timeFromPointer(e.clientX);
    commit(t === null ? cursor : snapCursor(win, Math.round(t / 1000) * 1000, stepMs));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    let next: number | null | undefined;
    const big = e.shiftKey ? 10 : 1;
    switch (e.key) {
      case "ArrowLeft":
      case "ArrowDown":
        next = stepCursor(win, cursor, -big, stepMs);
        break;
      case "ArrowRight":
      case "ArrowUp":
        next = stepCursor(win, cursor, big, stepMs);
        break;
      case "PageDown":
        next = stepCursor(win, cursor, -10, stepMs);
        break;
      case "PageUp":
        next = stepCursor(win, cursor, 10, stepMs);
        break;
      case "Home":
        next = Math.ceil(win.from / 1000) * 1000;
        break;
      case "End":
        next = null;
        break;
      default:
        return;
    }
    e.preventDefault();
    const value = next;
    setDraft({ value, committedFrom: undefined });
    // 키를 누르고 있는 동안 매번 질의하지 않도록, 멈춘 뒤에 URL 에 반영한다.
    if (keyTimer.current !== null) window.clearTimeout(keyTimer.current);
    keyTimer.current = window.setTimeout(() => {
      keyTimer.current = null;
      commit(value);
    }, KEY_COMMIT_MS);
  };

  const ranges = availableRanges(now, oldest);
  const cursorFraction = cursor === null ? 1 : fractionOfTime(win, cursor);
  const ticks = useMemo(() => axisTicks(win, 6), [win]);
  const hoverBucket = hover === null ? null : findBucket(timeline.data, hover);
  const cursorLabel = cursor === null ? "지금 (LIVE)" : formatFull(cursor);

  return (
    <footer className={`shrink-0 border-t bg-surface ${isLive ? "border-line" : "border-past-line"}`}>
      <div className="flex h-[88px] items-stretch gap-4 px-4 py-2">
        {/* 지금 보고 있는 시각 */}
        <div className="flex w-[148px] shrink-0 flex-col justify-center">
          <span className="text-2xs text-ink-3">{isLive ? "보고 있는 시점" : "과거 시점"}</span>
          {isLive ? (
            <span className="flex items-center gap-1.5 text-lg font-semibold text-live">
              <span className="live-dot inline-block h-2 w-2 rounded-full bg-live" aria-hidden />
              지금
            </span>
          ) : (
            <span className="tnum font-mono text-lg font-medium text-past" title={formatFull(cursor)}>
              {formatClock(cursor, now)}
            </span>
          )}
          <span className="tnum truncate text-2xs text-ink-3">
            {isLive ? `${formatClock(now, now)} 기준, 10초마다 갱신` : formatRelative(cursor, now)}
          </span>
        </div>

        {/* 막대 + 커서 */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div
            ref={trackRef}
            role="slider"
            tabIndex={0}
            aria-label="시점 선택"
            aria-orientation="horizontal"
            aria-valuemin={Math.floor(win.from / 1000)}
            aria-valuemax={Math.floor(win.to / 1000)}
            aria-valuenow={Math.floor((cursor ?? win.to) / 1000)}
            aria-valuetext={cursorLabel}
            title="끌어서 과거 시점으로 이동 · ←/→ 한 칸 · Shift+←/→ 열 칸 · End 지금"
            className="relative min-h-0 flex-1 cursor-ew-resize touch-none rounded-[4px] bg-sunken select-none"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onPointerLeave={() => setHover(null)}
            onKeyDown={onKeyDown}
          >
            <Histogram data={timeline.data} from={win.from} to={win.to} />
            {timeline.isPending ? <div className="skeleton absolute inset-0 opacity-60" aria-hidden /> : null}
            {timeline.isError && !timeline.data ? (
              <div className="absolute inset-0 flex items-center justify-center gap-2 text-xs text-st-error">
                <span className="truncate">시간 막대를 불러오지 못했습니다: {errorMessage(timeline.error)}</span>
                <button
                  type="button"
                  className="rounded border border-line-strong bg-surface px-1.5 text-ink hover:bg-raised"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => void timeline.refetch()}
                >
                  다시 시도
                </button>
              </div>
            ) : null}
            {/* 커서 오른쪽(아직 "오지 않은" 시간)은 흐리게 */}
            {!isLive ? (
              <div className="past-stripes pointer-events-none absolute inset-y-0 right-0 bg-surface/70" style={{ left: `${cursorFraction * 100}%` }} aria-hidden />
            ) : null}
            {hover !== null ? (
              <div className="pointer-events-none absolute inset-y-0 w-px bg-ink-3/60" style={{ left: `${fractionOfTime(win, hover) * 100}%` }} aria-hidden>
                <div
                  className={`tnum absolute bottom-full mb-1 rounded-md border border-line bg-surface px-2 py-1 text-2xs whitespace-nowrap text-ink-2 shadow-pop ${
                    fractionOfTime(win, hover) > 0.8 ? "right-0" : "left-0"
                  }`}
                >
                  <span className="font-mono text-ink">{formatClock(hover, now)}</span>
                  {hoverBucket ? (
                    <span className="ml-2">
                      경고 {hoverBucket.warnings} · 나빠짐 {hoverBucket.bad} · 변화 {hoverBucket.changes}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}
            <div
              className={`pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 ${isLive ? "bg-live" : "bg-past"}`}
              style={{ left: `${cursorFraction * 100}%` }}
              aria-hidden
            >
              <div className={`absolute -top-1 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rotate-45 rounded-[2px] ${isLive ? "bg-live" : "bg-past"}`} />
            </div>
          </div>
          <div className="relative mt-1 h-4 text-2xs text-ink-3" aria-hidden>
            {ticks.map((t, i) => (
              <span
                key={i}
                className={`tnum absolute top-0 whitespace-nowrap ${i === 0 ? "" : i === ticks.length - 1 ? "-translate-x-full" : "-translate-x-1/2"}`}
                style={{ left: `${(i / (ticks.length - 1)) * 100}%` }}
              >
                {i === ticks.length - 1 && win.anchoredToNow ? "지금" : formatTick(t, win.to - win.from)}
              </span>
            ))}
          </div>
        </div>

        {/* 범위 + LIVE */}
        <div className="flex shrink-0 flex-col items-end justify-center gap-1.5">
          <div className="flex items-center gap-2.5 text-2xs text-ink-3" aria-hidden>
            <span className="inline-flex items-center gap-1">
              <svg width="9" height="9">
                <rect width="9" height="9" fill="var(--st-error)" />
              </svg>
              나빠진 리소스
            </span>
            <span className="inline-flex items-center gap-1">
              <svg width="9" height="9">
                <rect width="9" height="9" fill="url(#warn-hatch)" />
              </svg>
              경고 이벤트
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div role="radiogroup" aria-label="시간 범위" className="flex overflow-hidden rounded-md border border-line">
              {ranges.map((r) => {
                const active = r.key === url.range;
                return (
                  <button
                    key={r.key}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => update({ range: r.key }, { replace: true })}
                    className={`h-7 border-l border-line px-2 text-xs first:border-l-0 focus-visible:relative ${
                      active ? "bg-accent-soft font-semibold text-accent" : "text-ink-2 hover:bg-raised hover:text-ink"
                    }`}
                  >
                    {r.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              aria-pressed={isLive}
              onClick={() => commit(null)}
              className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold whitespace-nowrap ${
                isLive ? "border-transparent bg-live-soft text-live" : "border-past bg-past text-surface hover:opacity-90"
              }`}
            >
              <span className={`inline-block h-1.5 w-1.5 rounded-full ${isLive ? "live-dot bg-live" : "bg-surface"}`} aria-hidden />
              지금 (LIVE)
            </button>
          </div>
        </div>
      </div>
    </footer>
  );
}
