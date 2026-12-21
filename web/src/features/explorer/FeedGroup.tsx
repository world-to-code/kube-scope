import type { ReactNode } from "react";
import { Link } from "react-router";
import type { ResourceRef } from "../../api/types";
import { ChevronRightIcon, ReplayIcon, RewindIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { MidName } from "../../components/MidName";
import { TimeText } from "../../components/TimeText";
import { namespaceLabel } from "../../lib/kinds";

/** 재기 전에 어림하는 접힌 줄의 높이 */
export const FEED_ROW = 65;

/** 리소스 이름. 누르면 상세 패널이 열린다. */
export function NameButton({ resource, onSelect, strong = false }: { resource: ResourceRef; onSelect: (uid: string) => void; strong?: boolean }) {
  const cls = strong ? "text-base font-bold text-ink" : "text-sm font-semibold text-ink";
  if (!resource.uid) return <MidName name={resource.name} className={cls} />;
  return (
    <button type="button" onClick={() => onSelect(resource.uid)} title={`${resource.name} 상세 보기`} className="pointer-events-auto relative flex min-w-0 rounded-sm text-left hover:underline">
      <MidName name={resource.name} className={cls} />
    </button>
  );
}

/**
 * 변화 기록과 이벤트의 한 줄. 어디서(이름), 무슨 일이(what) 있었는지를 먼저 읽는다.
 * 줄을 누르면 그 자리에서 펼치고, 이름을 누르면 상세를 연다.
 */
export function FeedItem({
  root,
  latest,
  mark,
  what,
  side,
  tags,
  open,
  selected,
  alarm = false,
  showNamespace,
  replayTo,
  onSelect,
  onJump,
  onToggle,
  children,
}: {
  root: ResourceRef;
  latest: string;
  mark: ReactNode;
  what: ReactNode;
  side: ReactNode;
  tags?: ReactNode;
  open: boolean;
  selected: boolean;
  /** 지금 손댈 보안 위협 */
  alarm?: boolean;
  showNamespace: boolean;
  replayTo: { pathname: string; search: string } | null;
  onSelect: (uid: string) => void;
  onJump: (iso: string) => void;
  onToggle: () => void;
  /** 펼친 내용 */
  children: ReactNode;
}) {
  const action = "inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-sm font-semibold text-ink-2 hover:border-accent hover:text-accent";
  return (
    <div className={`border-b border-line ${alarm ? "border-l-4 border-l-st-error" : ""} ${selected ? "bg-accent-soft" : open ? "bg-raised" : alarm ? "bg-st-error-soft/40" : ""}`}>
      <div className="relative">
        <button type="button" aria-expanded={open} aria-label={`${root.name} ${open ? "접기" : "펼치기"}`} onClick={onToggle} className="absolute inset-0 w-full hover:bg-raised/70 focus-visible:outline-offset-[-2px]" />
        <div className="pointer-events-none relative grid grid-cols-[20px_minmax(0,1fr)_16px] items-start gap-x-3 px-3 py-2.5 @2xl:grid-cols-[var(--time-col)_20px_minmax(0,1fr)_auto_16px] @2xl:px-5">
          <TimeText iso={latest} stacked className="hidden @2xl:flex" />
          <span className="flex h-6 items-center justify-center">{mark}</span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex min-h-6 min-w-0 items-center gap-2">
              <NameButton resource={root} onSelect={onSelect} strong />
              <KindBadge kind={root.kind} className="h-5! w-auto! px-1.5!" />
              {showNamespace ? <span className="max-w-[35%] shrink-0 truncate text-xs text-ink-3">{namespaceLabel(root.namespace)}</span> : null}
              {tags}
            </div>
            <div className="min-w-0 text-sm">{what}</div>
            <div className="tnum flex items-baseline gap-3 text-xs text-ink-3 @2xl:hidden">
              <TimeText iso={latest} />
              {side}
            </div>
          </div>
          <div className="tnum hidden flex-col items-end pt-0.5 text-xs text-ink-3 @2xl:flex">{side}</div>
          <ChevronRightIcon width={16} height={16} className={`mt-1 text-ink-3 transition-transform ${open ? "rotate-90" : ""}`} />
        </div>
      </div>
      {open ? (
        <div className="px-3 pb-4 pl-11 @2xl:pl-[calc(var(--time-col)+64px)] @2xl:pr-14">
          {children}
          <div className="mt-3 flex flex-wrap gap-2">
            {replayTo ? (
              <Link to={replayTo} className={action} title="이 일의 앞뒤를 순서대로 봅니다">
                <ReplayIcon width={14} height={14} />
                재연으로 보기
              </Link>
            ) : null}
            <button type="button" onClick={() => onJump(latest)} className={action} title="모든 화면을 이 시각의 상태로 봅니다">
              <RewindIcon width={14} height={14} />
              이때의 클러스터 보기
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export interface FilterChip {
  id: string;
  label: string;
  count: number;
}

/** 거르기: 고른 것 하나만. 다시 누르면 풀린다. 수는 불러온 기록에서 센 것이다. */
export function FilterChips({ label, chips, total, value, onChange }: { label: string; chips: readonly FilterChip[]; total: number; value: string; onChange: (id: string) => void }) {
  return (
    <div role="group" aria-label={label} className="flex w-full min-w-0 gap-1.5 overflow-x-auto [scrollbar-width:none] @2xl:w-auto @2xl:flex-1">
      {[{ id: "", label: "전체", count: total }, ...chips].map((c) => {
        const on = c.id === value;
        return (
          <button
            key={c.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? "" : c.id)}
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold transition-colors ${on ? "border-ink bg-ink text-surface" : "border-line text-ink-2 hover:border-line-strong hover:bg-raised"}`}
          >
            {c.label}
            <span className={`tnum text-xs ${on ? "" : "text-ink-3"}`}>{c.count}</span>
          </button>
        );
      })}
    </div>
  );
}
