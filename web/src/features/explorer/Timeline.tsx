import { useMemo, useState, type ReactNode } from "react";
import type { ChangeType, HistoryEntry, KubeEvent } from "../../api/types";
import { RewindIcon } from "../../components/icons";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_SOFT_BG, STATUS_TEXT } from "../../components/statusClasses";
import { TimeText } from "../../components/TimeText";
import { STATUS_LABEL } from "../../lib/status";
import { parseTime } from "../../lib/time";
import { EventHeading, SeverityMark } from "./EventsFeed";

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


/** 상태·이벤트 말고 같은 줄에 끼우는 기록 (배포, 장애, 수정안). 그림과 글은 부르는 쪽이 정한다 */
export interface TimelineExtra {
  key: string;
  iso: string;
  icon: ReactNode;
  /** 그림 원의 바탕 */
  tone: string;
  title: ReactNode;
  sub?: ReactNode;
}

/** 상태 기록과 이벤트(와 extra)를 한 시간 줄로. 새것이 위. 줄마다 그림 원을 세로 선으로 잇는다. */
export function Timeline({ history, events, extra = [], onJump, initial = 12, className = "px-5 py-3" }: { history: readonly HistoryEntry[]; events: readonly KubeEvent[]; extra?: readonly TimelineExtra[]; onJump: (iso: string) => void; initial?: number; className?: string }) {
  const items = useMemo(
    () =>
      [
        ...history.map((h, i) => ({ key: `h-${h.observedAt}-${i}`, ts: parseTime(h.observedAt) ?? 0, iso: h.observedAt, h, e: null as KubeEvent | null, x: null as TimelineExtra | null })),
        ...events.map((e) => ({ key: `e-${e.id}`, ts: parseTime(e.ts) ?? 0, iso: e.ts, h: null as HistoryEntry | null, e, x: null as TimelineExtra | null })),
        ...extra.map((x) => ({ key: `x-${x.key}`, ts: parseTime(x.iso) ?? 0, iso: x.iso, h: null as HistoryEntry | null, e: null as KubeEvent | null, x })),
      ].sort((a, b) => b.ts - a.ts),
    [history, events, extra],
  );
  if (items.length === 0) return <p className="px-5 py-4 text-sm text-ink-3">기록이 없습니다.</p>;
  return (
    <ol aria-label="상태와 이벤트" className={`flex flex-col ${className}`}>
      <Collapsible
        items={items}
        initial={initial}
        noun="이전 기록"
        render={(it) => {
          const warn = it.e ? it.e.severity === "WARN" && !it.e.expected : false;
          return (
            <li key={it.key} className="group relative grid grid-cols-[auto_28px_minmax(0,1fr)_32px] items-start gap-x-3 pb-4 last:pb-0">
              <TimeText iso={it.iso} relative={false} className="tnum min-w-[52px] pt-1 text-right text-xs [&>span]:font-normal [&>span]:text-ink-3" />
              <span className="relative flex h-full justify-center">
                <span aria-hidden className="absolute top-7 -bottom-4 w-px bg-line group-last:hidden" />
                <span className={`relative grid h-7 w-7 place-items-center rounded-full ${it.x ? it.x.tone : it.h ? STATUS_SOFT_BG[it.h.status] : warn ? "bg-st-degraded-soft" : "bg-raised"}`}>
                  {it.x ? it.x.icon : it.h ? <StatusIcon status={it.h.status} size={14} /> : it.e ? <SeverityMark warn={warn} size={14} /> : null}
                </span>
              </span>
              {it.x ? (
                <span className="flex min-w-0 flex-col gap-0.5 pt-0.5">
                  <span className="min-w-0 text-sm font-bold text-ink">{it.x.title}</span>
                  {it.x.sub ? <span className="line-clamp-2 text-xs break-words text-ink-2">{it.x.sub}</span> : null}
                </span>
              ) : it.h ? (
                <span className="flex min-w-0 flex-col gap-0.5 pt-0.5">
                  <span className={`text-sm font-bold ${STATUS_TEXT[it.h.status]}`}>
                    {STATUS_LABEL[it.h.status]}
                    {it.h.change !== "Updated" ? <span className="ml-1.5 text-xs font-normal text-ink-3">{CHANGE_LABEL[it.h.change]}</span> : null}
                  </span>
                  {it.h.reason ? (
                    <span className="truncate text-xs text-ink-2" title={it.h.reason}>
                      {it.h.reason}
                    </span>
                  ) : null}
                </span>
              ) : it.e ? (
                <span className="flex min-w-0 flex-col gap-0.5 pt-0.5" title={it.e.component ? `보고: ${it.e.component}` : undefined}>
                  <EventHeading event={it.e} />
                  <span className="line-clamp-2 text-xs break-words text-ink-2">{it.e.message}</span>
                </span>
              ) : null}
              <button
                type="button"
                onClick={() => onJump(it.iso)}
                aria-label="이 시각의 클러스터 상태 보기"
                title="이 시각의 클러스터 상태 보기"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-3 opacity-60 group-hover:opacity-100 hover:bg-past-soft hover:text-past focus-visible:opacity-100"
              >
                <RewindIcon width={14} height={14} />
              </button>
            </li>
          );
        }}
      />
    </ol>
  );
}
