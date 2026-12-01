import type { ReactNode } from "react";
import { Link } from "react-router";
import type { ResourceRef } from "../../api/types";
import { ChevronRightIcon, ReplayIcon } from "../../components/icons";
import { ResourceName } from "../../components/ResourceBits";
import { TimeText } from "../../components/TimeText";

/** 묶음의 머리. 한 워크로드에서 잇따라 일어난 일을 한 줄로 요약한다. */
export function FeedGroupRow({
  root,
  latest,
  count,
  partial,
  open,
  showNamespace,
  narrow,
  summary,
  detail,
  replayTo,
  onToggle,
}: {
  root: ResourceRef;
  latest: string;
  count: number;
  partial: boolean;
  open: boolean;
  showNamespace: boolean;
  narrow: boolean;
  summary: ReactNode;
  /** 이유들 */
  detail: string;
  replayTo: { pathname: string; search: string } | null;
  onToggle: () => void;
}) {
  return (
    <div className="flex h-full items-stretch border-b border-line bg-surface hover:bg-raised">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={narrow ? "flex min-w-0 flex-1 flex-col justify-center gap-1 pr-2 pl-3 text-left focus-visible:outline-offset-[-2px]" : "grid min-w-0 flex-1 grid-cols-[var(--time-col)_minmax(0,1fr)] items-center gap-3.5 pr-3 pl-5 text-left focus-visible:outline-offset-[-2px]"}
      >
        <TimeText iso={latest} stacked={!narrow} />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <ChevronRightIcon width={14} height={14} className={`shrink-0 text-ink-3 transition-transform ${open ? "rotate-90" : ""}`} />
            <ResourceName resource={root} showNamespace={showNamespace} />
            <span className="tnum shrink-0 rounded bg-raised px-1.5 text-xs font-bold text-ink-2" title={partial ? "이전 기록을 더 불러오면 늘어날 수 있습니다" : undefined}>
              {count}건{partial ? "+" : ""}
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-2 pl-[22px] text-xs text-ink-2">
            <span className="shrink-0">{summary}</span>
            <span className="truncate text-ink-3" title={detail}>
              {detail}
            </span>
          </span>
        </span>
      </button>
      {replayTo ? (
        <Link
          to={replayTo}
          aria-label={`${root.name} 에서 이때 일어난 일을 재연으로 보기`}
          title="이 묶음의 일을 순서대로 봅니다"
          className="mr-3 inline-flex h-8 shrink-0 items-center gap-1.5 self-center rounded-md border border-line px-2.5 text-xs font-semibold text-ink-2 hover:border-accent hover:bg-accent-soft hover:text-accent"
        >
          <ReplayIcon width={14} height={14} />
          <span className="hidden 2xl:inline">재연</span>
        </Link>
      ) : null}
    </div>
  );
}

/** 펼친 묶음 안의 줄은 왼쪽에 선을 그어 구분한다. */
export function InnerRow({ inner, children }: { inner: boolean; children: ReactNode }) {
  return inner ? <div className="h-full border-l-4 border-line-strong bg-sunken">{children}</div> : children;
}
