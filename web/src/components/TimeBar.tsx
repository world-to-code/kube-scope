import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { TimelineBucket, TimelineResponse } from "../api/types";
import { errorMessage } from "../lib/errors";
import type { Clip } from "../lib/moments";
import { formatElapsed } from "../lib/replay";
import { useUrlState, type UrlPatch } from "../lib/params";
import { refreshLabel, useRefreshSetting } from "../lib/refresh";
import { useStoredFlag } from "../lib/storage";
import {
  RANGES,
  TIMELINE_BUCKETS,
  adjacentBadTime,
  availableRanges,
  axisTicks,
  formatClock,
  formatFull,
  formatRelative,
  formatSpan,
  formatTick,
  fractionOfTime,
  parseTime,
  snapCursor,
  stepCursor,
  timeAtFraction,
  toIso,
} from "../lib/time";
import { useTimeline } from "../lib/useTimeline";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, RewindIcon } from "./icons";
import { MomentPanel } from "./MomentPanel";
import { useNarrow } from "../lib/useNarrow";

const KEY_COMMIT_MS = 220;
/** 이만큼 넘게 끌면 구간 선택, 덜 움직였으면 시점 클릭으로 본다 (px). */
const DRAG_PX = 5;
/** 손잡이를 잡은 것으로 볼 거리 (px). */
const GRAB_PX = 7;
const LANE_H = 24;
const LANE_GAP = 4;

interface Draft {
  /** null = LIVE */
  value: number | null;
  /** URL 에 반영을 요청했을 때의 URL 값. 그 뒤로 URL 이 바뀌면 이 초안은 버린다. */
  committedFrom: number | null | undefined;
}

/**
 * 두 줄짜리 막대. 윗줄 = 경고 이벤트 수, 아랫줄 = 나빠진 리소스 수. 줄마다 뜻이 하나다.
 * 커서를 끄는 동안 다시 그리지 않도록 분리해 memo 한다.
 */
const Lanes = memo(function Lanes({ data, from, to }: { data: TimelineResponse | undefined; from: number; to: number }) {
  const span = to - from;
  const bars = useMemo(() => {
    if (!data || span <= 0) return { items: [], maxWarn: 1, maxBad: 1 };
    let maxWarn = 2;
    let maxBad = 2;
    for (const b of data.buckets) {
      maxWarn = Math.max(maxWarn, b.warnings);
      maxBad = Math.max(maxBad, b.bad);
    }
    const w = (data.bucketSeconds * 1000) / span;
    const items = data.buckets
      .filter((b) => b.warnings > 0 || b.bad > 0)
      .map((b) => ({ b, x: ((parseTime(b.t) ?? 0) - from) / span, w }))
      .filter((it) => it.x + it.w > 0 && it.x < 1);
    return { items, maxWarn, maxBad };
  }, [data, from, span]);

  const total = LANE_H * 2 + LANE_GAP;
  return (
    <svg className="absolute inset-0 h-full w-full" viewBox={`0 0 1000 ${total}`} preserveAspectRatio="none" aria-hidden>
      <rect x="0" y="0" width="1000" height={LANE_H} fill="var(--sunken)" />
      <rect x="0" y={LANE_H + LANE_GAP} width="1000" height={LANE_H} fill="var(--sunken)" />
      {bars.items.map(({ b, x, w }) => {
        const px = x * 1000 + 0.5;
        const pw = Math.max(1.6, w * 1000 - 1);
        const wh = b.warnings > 0 ? Math.max(4, (b.warnings / bars.maxWarn) * (LANE_H - 3)) : 0;
        const bh = b.bad > 0 ? Math.max(4, (b.bad / bars.maxBad) * (LANE_H - 3)) : 0;
        return (
          <g key={b.t}>
            {wh > 0 ? <rect x={px} y={LANE_H - wh} width={pw} height={wh} fill="var(--st-degraded)" /> : null}
            {bh > 0 ? <rect x={px} y={total - bh} width={pw} height={bh} fill="var(--st-error)" /> : null}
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

const btn = "inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-line-strong bg-surface px-2.5 text-sm font-semibold text-ink hover:bg-raised disabled:border-line disabled:text-ink-3 disabled:opacity-60 disabled:hover:bg-surface";

export function TimeBar() {
  const [url, update] = useUrlState();
  const { win, timeline, now, oldest } = useTimeline();
  const stepMs = (win.to - win.from) / TIMELINE_BUCKETS;

  const [draft, setDraft] = useState<Draft | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  // scrub = 손잡이를 끌어 시점을 옮긴다, select = 빈 곳을 끌어 구간을 고른다 (덜 움직였으면 클릭)
  const drag = useRef<{ mode: "scrub" | "select"; x: number; t: number; moved: boolean } | null>(null);
  const [picking, setPicking] = useState<Clip | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const keyTimer = useRef<number | null>(null);
  const [openPref, setOpenPref] = useStoredFlag("kubescope.timebar.open", false);
  const refresh = useRefreshSetting();
  const [hintSeen, setHintSeen] = useStoredFlag("kubescope.timebar.hintSeen", false);

  const draftActive = draft !== null && (draft.committedFrom === undefined || draft.committedFrom === url.atMs);
  const cursor = draftActive ? draft.value : url.atMs;
  const isLive = cursor === null;
  // 과거를 보는 중이면 항상 펼친다. LIVE 에서는 사용자가 고른 대로.
  const open = openPref || url.atMs !== null || !isLive;

  const commit = useCallback(
    (value: number | null, patch?: UrlPatch) => {
      setDraft({ value, committedFrom: url.atMs });
      // 구간 밖으로 나가면(지금으로 돌아가는 것 포함) 구간을 놓는다.
      const leaves = url.clip !== null && (value === null || value < url.clip.from || value > url.clip.to);
      update({ at: value === null ? null : toIso(value), ...(leaves ? { clip: null } : {}), ...patch }, { replace: true });
    },
    [update, url.atMs, url.clip],
  );
  const commitClip = useCallback(
    (clip: Clip) => {
      setDraft({ value: clip.from, committedFrom: url.atMs });
      update({ clip, at: toIso(clip.from) }, { replace: true });
    },
    [update, url.atMs],
  );

  useEffect(
    () => () => {
      if (keyTimer.current !== null) window.clearTimeout(keyTimer.current);
    },
    [],
  );

  const totals = useMemo(() => {
    let warnings = 0;
    let bad = 0;
    for (const b of timeline.data?.buckets ?? []) {
      warnings += b.warnings;
      bad += b.bad;
    }
    return { warnings, bad };
  }, [timeline.data]);

  const timeFromPointer = (clientX: number): number | null => {
    const el = trackRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return null;
    return timeAtFraction(win, (clientX - rect.left) / rect.width);
  };

  const second = (t: number) => Math.round(t / 1000) * 1000;
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const t = timeFromPointer(e.clientX);
    const rect = trackRef.current?.getBoundingClientRect();
    if (t === null || !rect) return;
    const handleX = rect.left + rect.width * (cursor === null ? 1 : fractionOfTime(win, cursor));
    const onHandle = Math.abs(e.clientX - handleX) <= GRAB_PX || (e.target as Element).closest("[data-handle]") !== null;
    drag.current = { mode: onHandle ? "scrub" : "select", x: e.clientX, t, moved: false };
    setHover(null);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const t = timeFromPointer(e.clientX);
    if (t === null) return;
    const d = drag.current;
    if (!d) {
      setHover(t);
      return;
    }
    if (Math.abs(e.clientX - d.x) > DRAG_PX) d.moved = true;
    if (!d.moved) return;
    if (d.mode === "scrub") setDraft({ value: snapCursor(win, second(t), stepMs), committedFrom: undefined });
    else setPicking({ from: second(Math.min(d.t, t)), to: second(Math.max(d.t, t)) });
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setPicking(null);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    const t = timeFromPointer(e.clientX);
    if (t === null) {
      setDraft(null);
      return;
    }
    if (d.mode === "select" && d.moved) {
      const clip = { from: second(Math.min(d.t, t)), to: second(Math.max(d.t, t)) };
      if (clip.to > clip.from) commitClip(clip);
      return;
    }
    if (d.mode === "scrub" && !d.moved) return; // 손잡이를 누르기만 했다
    commit(snapCursor(win, second(t), stepMs));
  };
  const onPointerCancel = () => {
    if (drag.current?.mode === "scrub") setDraft(null);
    drag.current = null;
    setPicking(null);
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
  const rangeLabel = RANGES.find((r) => r.key === url.range)?.label ?? "";
  const shownClip = picking ?? url.clip;
  const cursorFraction = cursor === null ? 1 : fractionOfTime(win, cursor);
  // 좁으면 눈금 글자가 겹치므로 처음, 가운데, 끝만 적는다.
  const [axisRef, axisNarrow] = useNarrow(480);
  const ticks = useMemo(() => axisTicks(win, axisNarrow ? 2 : 6), [win, axisNarrow]);
  const hoverBucket = hover === null ? null : findBucket(timeline.data, hover);
  const cursorLabel = cursor === null ? "지금 (LIVE)" : formatFull(cursor);

  const bucketMs = (timeline.data?.bucketSeconds ?? 0) * 1000;
  const here = cursor ?? win.to;
  const prevBad = timeline.data ? adjacentBadTime(timeline.data.buckets, bucketMs, here, -1) : null;
  const nextBad = timeline.data && cursor !== null ? adjacentBadTime(timeline.data.buckets, bucketMs, here, 1) : null;
  const jump = (t: number | null) => {
    if (t !== null) commit(snapCursor(win, Math.round(t / 1000) * 1000, stepMs));
  };

  const summary = timeline.data
    ? totals.warnings === 0 && totals.bad === 0
      ? `최근 ${rangeLabel} 동안 경고 이벤트도, 나빠진 리소스도 없었습니다.`
      : `최근 ${rangeLabel}: 경고 이벤트 ${totals.warnings.toLocaleString("ko-KR")}건, 나빠진 리소스 ${totals.bad.toLocaleString("ko-KR")}건`
    : timeline.isError
      ? "시간 기록을 불러오지 못했습니다."
      : "시간 기록을 불러오는 중…";

  if (!open) {
    return (
      <footer className="flex h-12 shrink-0 items-center gap-3 border-t border-line bg-surface px-3 sm:px-5">
        <span className="inline-flex shrink-0 items-center gap-2 text-base font-bold text-live">
          <span className="live-dot inline-block h-2.5 w-2.5 rounded-full bg-live" aria-hidden />
          지금 (LIVE)
        </span>
        <span className="hidden shrink-0 text-sm font-semibold text-ink-2 sm:inline">{refreshLabel(refresh)}</span>
        <span className="hidden min-w-0 truncate sm:inline text-sm text-ink-2">{summary}</span>
        <button type="button" onClick={() => setOpenPref(true)} aria-expanded={false} className={`${btn} ml-auto`}>
          <RewindIcon width={15} height={15} />
          과거 시점 보기
        </button>
      </footer>
    );
  }

  const trackH = LANE_H * 2 + LANE_GAP;

  return (
    <footer className={`shrink-0 border-t bg-surface px-5 pt-2.5 pb-2 ${isLive ? "border-line" : "border-past-line"}`} aria-label="시점 이동">
      {/* 제목과 조작 */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h2 className="display text-lg">시점 이동</h2>
        <span className="text-sm text-ink-2">{summary}</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1" role="group" aria-label="문제가 생긴 시점으로 이동">
            <button type="button" className={btn} disabled={prevBad === null} onClick={() => jump(prevBad)} title="경고가 있었거나 리소스가 나빠진 바로 앞 시점으로 갑니다">
              <ChevronLeftIcon width={14} height={14} />
              이전 문제 시점
            </button>
            <button type="button" className={btn} disabled={nextBad === null} onClick={() => jump(nextBad)} title="경고가 있었거나 리소스가 나빠진 바로 다음 시점으로 갑니다">
              다음 문제 시점
              <ChevronRightIcon width={14} height={14} />
            </button>
          </div>
          <div role="radiogroup" aria-label="보이는 시간 범위" className="flex overflow-hidden rounded-md border border-line-strong">
            {ranges.map((r) => {
              const active = r.key === url.range;
              return (
                <button
                  key={r.key}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => update({ range: r.key }, { replace: true })}
                  className={`h-8 border-l border-line-strong px-2.5 text-sm first:border-l-0 focus-visible:relative ${
                    active ? "bg-ink font-bold text-surface" : "font-medium text-ink-2 hover:bg-raised hover:text-ink"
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
            className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm font-bold whitespace-nowrap ${
              isLive ? "border-transparent bg-live-soft text-live" : "border-past bg-past text-surface hover:opacity-90"
            }`}
          >
            <span className={`inline-block h-2 w-2 rounded-full ${isLive ? "live-dot bg-live" : "bg-surface"}`} aria-hidden />
            지금 (LIVE)
          </button>
          {isLive ? (
            <button type="button" onClick={() => setOpenPref(false)} aria-expanded aria-label="시점 이동 접기" title="접기" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-3 hover:bg-raised hover:text-ink">
              <ChevronDownIcon />
            </button>
          ) : null}
        </div>
      </div>

      {!hintSeen ? (
        <p className="mt-1.5 flex items-center gap-2 rounded-md bg-accent-soft px-3 py-1.5 text-sm font-medium text-accent">
          <span className="min-w-0">막대를 클릭하면 그 시각의 클러스터와 그 무렵 일어난 일을 봅니다. 빈 곳을 끌면 구간을 골라 재생할 수 있고, 손잡이를 끌면 시점만 옮깁니다. 키보드로는 ←/→ 로 한 칸씩, End 로 지금으로 돌아옵니다.</span>
          <button type="button" onClick={() => setHintSeen(true)} aria-label="안내 닫기" className="ml-auto inline-flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-surface">
            <CloseIcon width={14} height={14} />
          </button>
        </p>
      ) : null}

      {/* 줄 이름 + 막대 */}
      <div className="mt-7 flex items-stretch gap-3">
        <div className="flex w-[132px] shrink-0 flex-col text-sm font-semibold" style={{ gap: LANE_GAP }} aria-hidden>
          <span className="flex items-center gap-2 text-st-degraded" style={{ height: LANE_H }}>
            <span className="inline-block h-3 w-3 shrink-0 bg-st-degraded" />
            경고 이벤트
          </span>
          <span className="flex items-center gap-2 text-st-error" style={{ height: LANE_H }}>
            <span className="inline-block h-3 w-3 shrink-0 bg-st-error" />
            나빠진 리소스
          </span>
        </div>

        <div className="min-w-0 flex-1">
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
            className="relative cursor-crosshair touch-none select-none"
            style={{ height: trackH }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onPointerLeave={() => setHover(null)}
            onKeyDown={onKeyDown}
          >
            <Lanes data={timeline.data} from={win.from} to={win.to} />
            {timeline.isPending ? <div className="skeleton absolute inset-0 opacity-60" aria-hidden /> : null}
            {timeline.isError && !timeline.data ? (
              <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-st-error">
                <span className="truncate">불러오지 못했습니다: {errorMessage(timeline.error)}</span>
                <button type="button" className={btn} onPointerDown={(e) => e.stopPropagation()} onClick={() => void timeline.refetch()}>
                  다시 시도
                </button>
              </div>
            ) : null}
            {/* 커서 오른쪽(고른 시점 이후)은 흐리게 */}
            {!isLive ? <div className="past-stripes pointer-events-none absolute inset-y-0 right-0 bg-surface/75" style={{ left: `${cursorFraction * 100}%` }} aria-hidden /> : null}

            {/* 고른 구간 (끄는 중이면 그 구간) */}
            {shownClip ? (
              <div
                className="pointer-events-none absolute -inset-y-1 z-10 rounded-sm border-x-2 border-accent bg-accent/20"
                style={{ left: `${fractionOfTime(win, shownClip.from) * 100}%`, width: `${(fractionOfTime(win, shownClip.to) - fractionOfTime(win, shownClip.from)) * 100}%` }}
                data-testid="clip"
                aria-hidden
              >
                {picking ? (
                  <span className="tnum absolute top-full left-0 mt-1 rounded-md border border-line-strong bg-surface px-2.5 py-1 text-sm font-semibold whitespace-nowrap text-ink shadow-pop">
                    {formatClock(picking.from, now)} ~ {formatClock(picking.to, now)} ({formatElapsed(picking.to - picking.from)})
                  </span>
                ) : null}
              </div>
            ) : null}

            {hover !== null ? (
              <div className="pointer-events-none absolute inset-y-0 z-10 w-px bg-ink-3" style={{ left: `${fractionOfTime(win, hover) * 100}%` }} aria-hidden>
                <div
                  className={`tnum absolute top-full mt-1 rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-sm whitespace-nowrap text-ink shadow-pop ${
                    fractionOfTime(win, hover) > 0.75 ? "right-0" : "left-0"
                  }`}
                >
                  <span className="font-bold">{formatClock(hover, now)}</span>
                  {hoverBucket && timeline.data ? (
                    <span className="ml-2 text-ink-2">
                      이 {formatSpan(timeline.data.bucketSeconds)} 동안 경고 {hoverBucket.warnings}건, 나빠진 리소스 {hoverBucket.bad}건
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* 손잡이: 고른 시각이 적혀 있다 */}
            <div className={`pointer-events-none absolute -top-1 -bottom-1 z-20 w-[3px] -translate-x-1/2 rounded-full ${isLive ? "bg-live" : "bg-past"}`} style={{ left: `${cursorFraction * 100}%` }} aria-hidden>
              <div
                data-handle
                className={`tnum pointer-events-auto absolute bottom-full mb-0.5 flex h-6 cursor-ew-resize items-center gap-1 rounded-md px-2 text-sm font-bold whitespace-nowrap text-surface ${isLive ? "bg-live" : "bg-past"} ${
                  cursorFraction > 0.9 ? "right-[-6px]" : cursorFraction < 0.1 ? "left-[-6px]" : "left-1/2 -translate-x-1/2"
                }`}
              >
                <svg width="8" height="12" viewBox="0 0 8 12" fill="currentColor" aria-hidden>
                  <circle cx="2" cy="2" r="1.2" />
                  <circle cx="6" cy="2" r="1.2" />
                  <circle cx="2" cy="6" r="1.2" />
                  <circle cx="6" cy="6" r="1.2" />
                  <circle cx="2" cy="10" r="1.2" />
                  <circle cx="6" cy="10" r="1.2" />
                </svg>
                {isLive ? "지금" : formatClock(cursor, now)}
              </div>
            </div>
          </div>

          <div ref={axisRef} className="relative mt-1.5 h-4 text-2xs text-ink-3" aria-hidden>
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
      </div>
      {!isLive ? <MomentPanel now={now} cursor={cursor} onSeek={commit} /> : null}
      {!isLive ? <p className="sr-only">고른 시점은 {formatRelative(cursor, now)}입니다.</p> : null}
    </footer>
  );
}
