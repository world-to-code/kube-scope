import { memo, useEffect, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { StoryStep } from "../../api/types";
import { WarnIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { actorLabel, describeStep, stepKey } from "../../lib/replay";
import { formatClock, formatFull, parseTime } from "../../lib/time";

const ROW_HEIGHT = 60;
const GRID = "grid grid-cols-[76px_148px_minmax(0,0.9fr)_minmax(0,1.6fr)] items-center gap-4 px-5";

const Row = memo(function Row({ step, current, past, refTime, onPick }: { step: StoryStep; current: boolean; past: boolean; refTime: number; onPick: (t: number) => void }) {
  const ms = parseTime(step.at);
  const what = describeStep(step);
  const warn = step.severity === "WARN";
  const detail = step.type === "event" ? step.message : undefined;
  return (
    <button
      type="button"
      onClick={() => (ms === null ? undefined : onPick(ms))}
      aria-current={current ? "step" : undefined}
      title="이 단계의 시각으로 옮기기"
      className={`${GRID} h-full w-full border-b border-l-4 border-line text-left focus-visible:outline-offset-[-2px] ${
        current ? "border-l-accent bg-accent-soft" : warn ? "border-l-st-degraded hover:bg-raised" : "border-l-transparent hover:bg-raised"
      } ${past || current ? "" : "opacity-60"}`}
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
        <span className={`flex min-w-0 items-center gap-1.5 text-sm ${warn ? "font-bold text-st-degraded" : "font-medium text-ink"}`}>
          {warn ? <WarnIcon width={14} height={14} className="shrink-0" /> : null}
          {warn ? <span className="sr-only">경고: </span> : null}
          <span className="truncate" title={what.text}>
            {what.text}
          </span>
          {step.count !== undefined && step.count > 1 ? <span className="tnum shrink-0 text-xs font-semibold text-ink-3">{step.count}번</span> : null}
        </span>
        <span className="truncate text-xs text-ink-3" title={detail ? `${step.reason}: ${detail}` : step.reason}>
          {what.translated && step.type === "event" ? <span className="mr-1.5 font-mono">{step.reason}</span> : null}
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
  onPick,
}: {
  steps: readonly StoryStep[];
  /** 커서까지 일어난 마지막 단계 (-1 이면 아직 없음) */
  currentIndex: number;
  refTime: number;
  /** 스크롤을 부드럽게 움직일지 (움직임 줄이기 설정이면 false) */
  smooth: boolean;
  onPick: (t: number) => void;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: steps.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  });

  useEffect(() => {
    if (currentIndex < 0 || currentIndex >= steps.length) return;
    virtualizer.scrollToIndex(currentIndex, { align: "auto", behavior: smooth ? "smooth" : "auto" });
  }, [currentIndex, steps.length, smooth, virtualizer]);

  return (
    <div>
      <div className={`${GRID} h-9 border-y border-line bg-raised text-xs font-semibold text-ink-2`} aria-hidden>
        <span>시각</span>
        <span>누가</span>
        <span>대상</span>
        <span>무슨 일</span>
      </div>
      <div ref={parentRef} className="max-h-[420px] overflow-y-auto" role="list" aria-label="단계 기록">
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((v) => {
            const step = steps[v.index];
            if (!step) return null;
            return (
              <div key={stepKey(step, v.index)} role="listitem" className="absolute top-0 left-0 w-full" style={{ height: v.size, transform: `translateY(${v.start}px)` }}>
                <Row step={step} current={v.index === currentIndex} past={v.index < currentIndex} refTime={refTime} onPick={onPick} />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
});
