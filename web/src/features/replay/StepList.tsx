import { memo, useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { StoryStep } from "../../api/types";
import { WarnIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { actorLabel, describeStep, stepKey, stepTime } from "../../lib/replay";
import { useElementSize } from "../../lib/hooks";
import { formatClock, formatFull, parseTime } from "../../lib/time";

const ROW_HEIGHT = 60;
/** 좁은 패널에서는 네 칸을 세 줄로 접는다. */
const COMPACT_ROW_HEIGHT = 82;
const COMPACT_BELOW = 700;
const GRID = "grid grid-cols-[var(--time-col)_148px_minmax(0,0.9fr)_minmax(0,1.6fr)] items-center gap-4 px-5";

const Row = memo(function Row({ step, current, past, refTime, compact, onPick }: { step: StoryStep; current: boolean; past: boolean; refTime: number; compact: boolean; onPick: (t: number) => void }) {
  const ms = parseTime(step.at);
  const playMs = stepTime(step);
  const what = describeStep(step);
  const sec = step.type === "security";
  const warn = step.severity === "WARN" || sec;
  const detail = step.type === "event" ? step.message : sec ? `${step.message ?? ""}${step.target && step.target !== (step.message ?? "").split(" ")[0] ? ` → ${step.target}` : ""}` : undefined;
  const tone = `border-b border-l-4 border-line text-left focus-visible:outline-offset-[-2px] ${
    current ? "border-l-accent bg-accent-soft" : sec ? "border-l-st-error bg-st-error-soft/40 hover:bg-raised" : warn ? "border-l-st-degraded hover:bg-raised" : "border-l-transparent hover:bg-raised"
  } ${past || current ? "" : "opacity-60"}`;
  const warnText = sec ? "font-bold text-st-error" : "font-bold text-st-degraded";
  if (compact) {
    // 좁은 패널: 시각 · 누가 / 무슨 일 / 대상 · 원문. 읽는 순서는 넓은 표와 같다.
    return (
      <button type="button" onClick={() => (playMs === null ? undefined : onPick(playMs))} aria-current={current ? "step" : undefined} title="이 단계의 시각으로 옮기기" className={`flex h-full w-full flex-col justify-center gap-0.5 px-4 ${tone}`}>
        <span className="flex w-full min-w-0 items-baseline gap-2.5">
          <time dateTime={step.at} title={ms === null ? undefined : formatFull(ms)} className="tnum shrink-0 text-sm font-semibold whitespace-nowrap text-ink">
            {ms === null ? "—" : formatClock(ms, refTime)}
          </time>
          <span className={`truncate text-xs ${step.source === "" ? "text-ink-3" : "font-medium text-ink-2"}`} title={step.source || "구성요소의 기록이 아니라, 수집기가 관측한 상태 변화입니다"}>
            {actorLabel(step.source)}
          </span>
          {step.count !== undefined && step.count > 1 ? <span className="tnum ml-auto shrink-0 text-xs font-semibold text-ink-3">{step.count}번</span> : null}
        </span>
        <span className={`flex w-full min-w-0 items-center gap-1.5 text-sm ${warn ? warnText : "font-medium text-ink"}`}>
          {warn ? <WarnIcon width={14} height={14} className="shrink-0" /> : null}
          {warn ? <span className="sr-only">경고: </span> : null}
          <span className="truncate" title={what.text}>
            {what.text}
          </span>
        </span>
        <span className="flex w-full min-w-0 items-center gap-2 text-xs text-ink-3">
          <KindBadge kind={step.object.kind} className="h-5" />
          <span className="max-w-[55%] shrink-0 truncate text-ink-2" title={step.object.name}>
            {step.object.name}
          </span>
          <span className="truncate" title={detail ? `${step.reason}: ${detail}` : step.reason}>
            {what.translated && (step.type === "event" || sec) ? <span className="mr-1.5 font-mono">{step.reason}</span> : null}
            {detail}
          </span>
        </span>
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => (playMs === null ? undefined : onPick(playMs))}
      aria-current={current ? "step" : undefined}
      title="이 단계의 시각으로 옮기기"
      className={`${GRID} h-full w-full ${tone}`}
    >
      <time dateTime={step.at} title={ms === null ? undefined : formatFull(ms)} className="tnum text-sm font-semibold whitespace-nowrap text-ink">
        {ms === null ? "—" : formatClock(ms, refTime)}
      </time>
      <span className={`truncate text-sm ${step.source === "" ? "text-ink-3" : "font-medium text-ink-2"}`} title={step.source || "구성요소의 기록이 아니라, 수집기가 관측한 상태 변화입니다"}>
        {actorLabel(step.source)}
      </span>
      <span className="flex min-w-0 items-center gap-2">
        <KindBadge kind={step.object.kind} />
        <span className="truncate text-sm text-ink" title={step.object.name}>
          {step.object.name}
        </span>
      </span>
      <span className="flex min-w-0 flex-col justify-center">
        <span className={`flex min-w-0 items-center gap-1.5 text-sm ${warn ? warnText : "font-medium text-ink"}`}>
          {warn ? <WarnIcon width={14} height={14} className="shrink-0" /> : null}
          {warn ? <span className="sr-only">경고: </span> : null}
          <span className="truncate" title={what.text}>
            {what.text}
          </span>
          {step.count !== undefined && step.count > 1 ? <span className="tnum shrink-0 text-xs font-semibold text-ink-3">{step.count}번</span> : null}
        </span>
        <span className="truncate text-xs text-ink-3" title={detail ? `${step.reason}: ${detail}` : step.reason}>
          {what.translated && (step.type === "event" || sec) ? <span className="mr-1.5 font-mono">{step.reason}</span> : null}
          {detail}
        </span>
      </span>
    </button>
  );
});

/** 단계 기록: 시간순으로 누가 · 무엇에 · 무슨 일을. 커서까지 일어난 마지막 단계를 강조하고 그리로 스크롤한다. */
export const StepList = memo(function StepList({
  steps,
  currentIndex,
  refTime,
  smooth,
  fill = false,
  label = "단계 기록",
  onPick,
}: {
  steps: readonly StoryStep[];
  /** 커서까지 일어난 마지막 단계 (-1 이면 아직 없음) */
  currentIndex: number;
  refTime: number;
  /** 스크롤을 부드럽게 움직일지 (움직임 줄이기 설정이면 false) */
  smooth: boolean;
  /** 패널 안: 남는 높이를 다 쓰고, 폭이 좁으면 행을 세 줄로 접는다 */
  fill?: boolean;
  /** 목록의 이름 (화면 낭독기용) */
  label?: string;
  onPick: (t: number) => void;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(parentRef);
  // 탭 뒤로 숨으면 크기가 0 으로 보고된다. 그때는 마지막으로 보였던 폭을 그대로 쓴다.
  const [width, setWidth] = useState<number | null>(null);
  if (size && size.width > 0 && size.width !== width) setWidth(size.width);
  const compact = fill && width !== null && width < COMPACT_BELOW;
  const rowHeight = compact ? COMPACT_ROW_HEIGHT : ROW_HEIGHT;
  const virtualizer = useVirtualizer({
    count: steps.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => rowHeight,
    overscan: 8,
  });
  // 행 높이가 바뀌면(패널 폭이 문턱을 넘으면) 다시 잰다.
  useEffect(() => {
    virtualizer.measure();
  }, [rowHeight, virtualizer]);

  useEffect(() => {
    if (currentIndex < 0 || currentIndex >= steps.length) return;
    virtualizer.scrollToIndex(currentIndex, { align: "auto", behavior: smooth ? "smooth" : "auto" });
  }, [currentIndex, steps.length, smooth, virtualizer]);

  // 패널을 옮기거나 탭 뒤에 숨겼다 다시 보이면 목록의 DOM 이 떼였다 붙으면서 스크롤 위치가 0 으로 돌아간다.
  // 가상 목록은 그것을 모르므로(스크롤 이벤트가 없다), 크기가 바뀔 때마다 기억하던 위치를 다시 맞춘다.
  const boxW = size?.width ?? 0;
  const boxH = size?.height ?? 0;
  useEffect(() => {
    if (boxW === 0 || boxH === 0) return;
    virtualizer.scrollToOffset(virtualizer.scrollOffset ?? 0);
    if (currentIndex >= 0 && currentIndex < steps.length) virtualizer.scrollToIndex(currentIndex, { align: "auto" });
    // 크기가 바뀔 때에만 맞춘다. 커서를 따라가는 일은 위의 효과가 한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxW, boxH, virtualizer]);

  return (
    <div className={fill ? "flex h-full min-h-0 flex-col" : undefined}>
      {compact ? (
        <div className="border-t border-line" aria-hidden />
      ) : (
        <div className={`${GRID} h-9 shrink-0 border-y border-line bg-raised text-xs font-semibold text-ink-2`} aria-hidden>
          <span>시각</span>
          <span>누가</span>
          <span>대상</span>
          <span>무슨 일</span>
        </div>
      )}
      <div ref={parentRef} className={fill ? "min-h-0 flex-1 overflow-y-auto" : "max-h-[420px] overflow-y-auto"} role="list" aria-label={label}>
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((v) => {
            const step = steps[v.index];
            if (!step) return null;
            return (
              <div key={stepKey(step, v.index)} role="listitem" className="absolute top-0 left-0 w-full" style={{ height: v.size, transform: `translateY(${v.start}px)` }}>
                <Row step={step} current={v.index === currentIndex} past={v.index < currentIndex} refTime={refTime} compact={compact} onPick={onPick} />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
});
