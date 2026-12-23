import { useMemo, useState, type ReactNode } from "react";
import type { ChangeType, HistoryEntry, KubeEvent } from "../../api/types";
import { RewindIcon } from "../../components/icons";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_TEXT } from "../../components/statusClasses";
import { TimeText } from "../../components/TimeText";
import { STATUS_LABEL } from "../../lib/status";
import { parseTime } from "../../lib/time";
import { SeverityReason } from "./EventsFeed";

const CHANGE_LABEL: Record<ChangeType, string> = { Created: "생성", Updated: "변경", Deleted: "삭제" };

export function Collapsible<T>({ items, initial, render, noun }: { items: readonly T[]; initial: number; render: (item: T, i: number) => ReactNode; noun: string }) {
  const [open, setOpen] = useState(false);
  const visible = open ? items : items.slice(0, initial);
  return (
    <>
      {visible.map(render)}
      {items.length > initial ? (
        <button type="button" onClick={() => setOpen((v) => !v)} className="mt-1 inline-flex h-8 items-center text-sm font-bold text-accent hover:underline">
          {open ? "접기" : `${noun} ${items.length - initial}개 더 보기`}
        </button>
      ) : null}
    </>
  );
}


/** 상태 기록과 이벤트를 한 시간 줄로. 새것이 위. */
export function Timeline({ history, events, onJump, initial = 12, className = "px-5 py-2" }: { history: readonly HistoryEntry[]; events: readonly KubeEvent[]; onJump: (iso: string) => void; initial?: number; className?: string }) {
  const items = useMemo(
    () =>
      [
        ...history.map((h, i) => ({ key: `h-${h.observedAt}-${i}`, ts: parseTime(h.observedAt) ?? 0, iso: h.observedAt, h, e: null as KubeEvent | null })),
        ...events.map((e) => ({ key: `e-${e.id}`, ts: parseTime(e.ts) ?? 0, iso: e.ts, h: null as HistoryEntry | null, e })),
      ].sort((a, b) => b.ts - a.ts),
    [history, events],
  );
  if (items.length === 0) return <p className="px-5 py-4 text-sm text-ink-3">기록이 없습니다.</p>;
  return (
    <ol aria-label="상태와 이벤트" className={`flex flex-col ${className}`}>
      <Collapsible
        items={items}
        initial={initial}
        noun="이전 기록"
        render={(it) => (
          <li key={it.key} className="group grid grid-cols-[auto_minmax(0,1fr)_32px] items-start gap-x-3 border-b border-line py-2 last:border-b-0">
            <TimeText iso={it.iso} relative={false} className="tnum pt-0.5 text-xs" />
            {it.h ? (
              <span className="flex min-w-0 items-center gap-1.5 text-sm">
                <StatusIcon status={it.h.status} size={15} />
                <span className={`shrink-0 font-bold ${STATUS_TEXT[it.h.status]}`}>{STATUS_LABEL[it.h.status]}</span>
                {it.h.reason ? (
                  <span className="truncate text-xs text-ink-2" title={it.h.reason}>
                    {it.h.reason}
                  </span>
                ) : null}
                {it.h.change !== "Updated" ? <span className="shrink-0 text-xs text-ink-3">{CHANGE_LABEL[it.h.change]}</span> : null}
              </span>
            ) : it.e ? (
              <span className="flex min-w-0 flex-col gap-0.5">
                <SeverityReason event={it.e} />
                <span className="text-sm break-words text-ink-2">{it.e.message}</span>
                {it.e.component ? <span className="text-xs text-ink-3">보고: {it.e.component}</span> : null}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => onJump(it.iso)}
              aria-label="이 시각의 클러스터 상태 보기"
              title="이 시각의 클러스터 상태 보기"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-3 hover:bg-past-soft hover:text-past"
            >
              <RewindIcon width={15} height={15} />
            </button>
          </li>
        )}
      />
    </ol>
  );
}

