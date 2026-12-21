import type { ReactNode } from "react";
import { Link } from "react-router";
import type { ResourceRef } from "../../api/types";
import { ChevronRightIcon, ReplayIcon, RewindIcon, SearchIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { MidName } from "../../components/MidName";
import { Toggle } from "../../components/States";
import { namespaceLabel } from "../../lib/kinds";
import { formatClock, formatFull, formatRelative, parseTime } from "../../lib/time";
import { useRefTime } from "../../lib/useRefTime";

/** 재기 전에 어림하는 접힌 줄의 높이 */
export const FEED_ROW = 69;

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
  head,
  root,
  latest,
  mark,
  what,
  count,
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
  /** 이 줄 위에 놓을 때의 제목 */
  head: string | null;
  root: ResourceRef;
  latest: string;
  mark: ReactNode;
  what: ReactNode;
  /** 묶인 수 */
  count: ReactNode;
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
  const ref = useRefTime();
  const ms = parseTime(latest) ?? 0;
  const action = "inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-sm font-semibold text-ink-2 hover:border-accent hover:text-accent";
  return (
    <>
    {head ? <h2 className="border-b border-line bg-raised px-4 py-1.5 text-sm font-bold text-ink-2 @2xl:px-5">{head}</h2> : null}
    <div className={`border-b border-line ${alarm ? "border-l-4 border-l-st-error" : ""} ${selected ? "bg-accent-soft" : open ? "bg-raised" : alarm ? "bg-st-error-soft/40" : ""}`}>
      <div className="relative">
        <button type="button" aria-expanded={open} aria-label={`${root.name} ${open ? "접기" : "펼치기"}`} onClick={onToggle} className="absolute inset-0 w-full hover:bg-raised/70 focus-visible:outline-offset-[-2px]" />
        <div className="pointer-events-none relative grid grid-cols-[20px_minmax(0,1fr)_16px] items-start gap-x-3 px-4 py-3 @2xl:grid-cols-[20px_minmax(0,1fr)_auto_16px] @2xl:px-5">
          <span className="flex h-6 items-center justify-center">{mark}</span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex min-h-6 min-w-0 items-center gap-2">
              <NameButton resource={root} onSelect={onSelect} strong />
              <KindBadge kind={root.kind} className="h-5! w-auto! px-1.5!" />
              {showNamespace ? <span className="max-w-[35%] shrink-0 truncate text-xs text-ink-3">{namespaceLabel(root.namespace)}</span> : null}
              {tags}
            </div>
            <div className="min-w-0 text-sm">{what}</div>
            <div className="tnum flex items-baseline gap-2 text-xs text-ink-3 @2xl:hidden">
              <time dateTime={latest}>{`${formatRelative(ms, ref)} · ${formatClock(ms, ref)}`}</time>
              {count}
            </div>
          </div>
          <div className="tnum hidden flex-col items-end @2xl:flex">
            <time dateTime={latest} title={formatFull(ms)} className="text-sm leading-6 font-semibold text-ink-2">
              {formatRelative(ms, ref)}
            </time>
            <span className="flex gap-2 text-xs text-ink-3">
              {count}
              <span>{formatClock(ms, ref)}</span>
            </span>
          </div>
          <ChevronRightIcon width={16} height={16} className={`mt-1 text-ink-3 transition-transform ${open ? "rotate-90" : ""}`} />
        </div>
      </div>
      {open ? (
        <div className="px-4 pb-4 pl-12 @2xl:pr-14 @2xl:pl-[52px]">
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
    </>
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
    <div role="group" aria-label={label} className="flex w-full min-w-0 gap-1.5 overflow-x-auto [scrollbar-width:none] @2xl:flex-wrap">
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

/** 목록 위의 줄: 이름으로 찾기, 보기 스위치, 거르기 단추. */
export function FeedBar({ label, text, onText, toggles, stale, chips }: { label: string; text: string; onText: (v: string) => void; toggles: ReadonlyArray<{ label: string; title: string; on: boolean; onChange: (v: boolean) => void }>; stale: boolean; chips: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-col gap-2.5 border-b border-line px-4 py-3 @2xl:px-5">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <div className="relative w-full @2xl:w-72">
          <SearchIcon width={15} height={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
          <input
            type="search"
            aria-label={label}
            placeholder="이름이나 네임스페이스로 찾기"
            maxLength={120}
            value={text}
            onChange={(e) => onText(e.target.value)}
            className="h-9 w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-sm text-ink placeholder:text-ink-3 hover:border-ink-3"
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 @2xl:ml-auto">
          {stale ? <span className="text-xs font-semibold text-st-error">갱신 실패, 이전 결과 표시 중</span> : null}
          {toggles.map((t) => (
            <Toggle key={t.label} checked={t.on} onChange={t.onChange} title={t.title}>
              {t.label}
            </Toggle>
          ))}
        </div>
      </div>
      {chips}
    </div>
  );
}
