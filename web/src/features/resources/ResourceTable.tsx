import { memo, useEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Resource } from "../../api/types";
import { ShieldIcon, SortIcon, WarnIcon } from "../../components/icons";
import { Sparkline } from "../../components/Sparkline";
import { MidName } from "../../components/MidName";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_TEXT } from "../../components/statusClasses";
import { KIND_SHORT } from "../../lib/kinds";
import { gridTemplate, tableMinWidth, type Column, type TableContext } from "../../lib/resourceTable";
import { isProblem } from "../../lib/status";

export const ROW_HEIGHT = 44;
const HEADER_HEIGHT = 40;

const Row = memo(function Row({
  resource,
  columns,
  template,
  ctx,
  selected,
  index,
  onSelect,
}: {
  resource: Resource;
  columns: readonly Column[];
  template: string;
  ctx: TableContext;
  selected: boolean;
  index: number;
  onSelect: (uid: string) => void;
}) {
  const bad = isProblem(resource.status);
  return (
    <div
      role="row"
      id={`row-${resource.uid}`}
      aria-selected={selected}
      aria-rowindex={index + 2}
      onClick={() => onSelect(resource.uid)}
      style={{ gridTemplateColumns: template }}
      // 문제 줄은 줄 전체를 옅은 바탕으로, 고른 줄은 파란 바탕으로 (왼쪽 띠는 쓰지 않는다)
      className={`grid h-full cursor-pointer items-center gap-x-3 border-b border-b-line px-5 text-sm ${
        selected ? "bg-accent-soft" : bad ? "bg-st-error-soft/40 hover:bg-st-error-soft/70" : "hover:bg-raised"
      }`}
    >
      {columns.map((c) => {
        const cell = c.cell(resource, ctx);
        const align = c.align === "right" ? "justify-end text-right" : "";
        if (c.special === "status") {
          return (
            <span key={c.id} role="gridcell" title={cell.title} className={`flex min-w-0 items-center gap-2 ${bad || resource.status === "terminating" ? `font-bold ${STATUS_TEXT[resource.status]}` : "text-ink-2"}`}>
              <StatusIcon status={resource.status} reason={resource.reason} size={16} decorative={!resource.reason} />
              <span className="truncate">{cell.text}</span>
            </span>
          );
        }
        if (c.special === "name") {
          return (
            <span key={c.id} role="gridcell" title={resource.name} className={`flex min-w-0 items-center gap-2 ${bad ? "font-bold" : "font-semibold"} text-ink`}>
              <MidName name={resource.name} />
              {ctx.jailed?.has(resource.uid) ? (
                <span title="보안 탐지로 격리된 파드입니다 (서비스에서 빠지고 통신이 막힘). 보안 › 격리된 파드에서 경과를 봅니다." className="inline-flex shrink-0 items-center gap-1 rounded-full bg-st-error-soft px-1.5 py-px text-xs font-bold text-st-error">
                  <ShieldIcon width={11} height={11} aria-hidden />
                  격리
                </span>
              ) : null}
            </span>
          );
        }
        if (c.special === "owner" && resource.owner) {
          return (
            <span key={c.id} role="gridcell" title={cell.title} className="flex min-w-0 items-baseline gap-1.5 text-ink-2">
              <span className="shrink-0 text-xs font-semibold text-ink-3">{KIND_SHORT[resource.owner.kind] ?? resource.owner.kind}</span>
              <MidName name={resource.owner.name} />
            </span>
          );
        }
        if (cell.trend) {
          return (
            <span key={c.id} role="gridcell" title={cell.title} className="flex min-w-0 items-center gap-2">
              <Sparkline {...cell.trend} width={52} />
              <span className="tnum truncate font-semibold text-ink">{cell.text}</span>
            </span>
          );
        }
        if (cell.meter !== undefined) {
          const warn = cell.tone === "warn" || cell.tone === "error";
          return (
            <span key={c.id} role="gridcell" title={cell.title} className="flex min-w-0 items-center gap-2.5">
              <span className="h-2 w-16 shrink-0 overflow-hidden rounded-full bg-line" aria-hidden>
                <span className={`block h-full rounded-full transition-[width,background-color] duration-500 motion-reduce:transition-none ${warn ? "bg-st-degraded" : "bg-accent"}`} style={{ width: `${Math.max(2, cell.meter * 100)}%` }} />
              </span>
              <span className={`tnum truncate ${warn ? "font-bold text-st-degraded" : "text-ink"}`}>
                {warn ? <span className="sr-only">높음: </span> : null}
                {cell.text}
              </span>
            </span>
          );
        }
        if (cell.tone === "warn" || cell.tone === "error") {
          return (
            <span key={c.id} role="gridcell" title={cell.title} className={`tnum flex min-w-0 items-center gap-1.5 font-bold ${cell.tone === "error" ? "text-st-error" : "text-st-degraded"} ${align}`}>
              <WarnIcon width={14} height={14} className="shrink-0" />
              <span className="truncate">{cell.text}</span>
            </span>
          );
        }
        return (
          <span key={c.id} role="gridcell" title={cell.title ?? (cell.sort === null ? undefined : cell.text)} className={`tnum flex min-w-0 items-center ${align} ${cell.sort === null ? "text-ink-3" : "text-ink-2"}`}>
            <span className="truncate">{cell.text}</span>
          </span>
        );
      })}
    </div>
  );
});

/**
 * 한 종류의 리소스 표. 행은 가상화하고 머리글은 위에 붙어 있다.
 * 머리글을 누르면 정렬(오름 → 내림 → 기본)이 바뀌고, ↑/↓/Home/End 로 행을 옮긴다.
 */
export function ResourceTable({
  rows,
  columns,
  ctx,
  label,
  selectedUid,
  sort,
  dir,
  onSort,
  onSelect,
}: {
  rows: readonly Resource[];
  columns: readonly Column[];
  ctx: TableContext;
  label: string;
  selectedUid: string | null;
  sort: string;
  dir: "asc" | "desc";
  onSort: (columnId: string) => void;
  onSelect: (uid: string, opts?: { replace?: boolean }) => void;
}) {
  const template = useMemo(() => gridTemplate(columns), [columns]);
  const minWidth = useMemo(() => tableMinWidth(columns), [columns]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
    // 머리글만큼 행이 아래로 밀려 있으므로, 아래쪽으로 맞출 때 그만큼 더 내린다.
    scrollPaddingEnd: HEADER_HEIGHT,
    getItemKey: (i) => rows[i]?.uid ?? i,
  });

  const selectedIndex = useMemo(() => (selectedUid ? rows.findIndex((r) => r.uid === selectedUid) : -1), [rows, selectedUid]);

  // 다른 곳(상세 패널의 소유자 링크 등)에서 고른 행이 보이게 한다.
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    if (selectedIndex < 0 || scrolledFor.current === selectedUid) return;
    scrolledFor.current = selectedUid;
    virtualizer.scrollToIndex(selectedIndex, { align: "auto" });
  }, [selectedIndex, selectedUid, virtualizer]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return; // 머리글 버튼의 키는 건드리지 않는다
    let i: number;
    if (e.key === "ArrowDown") i = selectedIndex < 0 ? 0 : Math.min(rows.length - 1, selectedIndex + 1);
    else if (e.key === "ArrowUp") i = selectedIndex < 0 ? rows.length - 1 : Math.max(0, selectedIndex - 1);
    else if (e.key === "Home") i = 0;
    else if (e.key === "End") i = rows.length - 1;
    else if (e.key === "PageDown") i = Math.min(rows.length - 1, Math.max(0, selectedIndex) + 10);
    else if (e.key === "PageUp") i = Math.max(0, (selectedIndex < 0 ? 0 : selectedIndex) - 10);
    else return;
    e.preventDefault();
    const row = rows[i];
    if (!row) return;
    scrolledFor.current = row.uid;
    onSelect(row.uid, { replace: true });
    virtualizer.scrollToIndex(i, { align: "auto" });
  };

  return (
    <div
      ref={scrollRef}
      role="grid"
      tabIndex={0}
      aria-label={label}
      aria-rowcount={rows.length + 1}
      aria-activedescendant={selectedIndex >= 0 && selectedUid ? `row-${selectedUid}` : undefined}
      onKeyDown={onKeyDown}
      className="min-h-0 flex-1 overflow-auto focus-visible:outline-offset-[-2px]"
    >
      <div style={{ minWidth }}>
        <div role="row" aria-rowindex={1} style={{ gridTemplateColumns: template, height: HEADER_HEIGHT }} className="sticky top-0 z-10 grid items-stretch gap-x-3 border-b border-line-strong bg-raised px-5">
          {columns.map((c) => {
            const active = sort === c.id;
            return (
              <span key={c.id} role="columnheader" aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"} className={`flex min-w-0 ${c.align === "right" ? "justify-end" : ""}`}>
                <button
                  type="button"
                  onClick={() => onSort(c.id)}
                  title={`${c.label}(으)로 정렬`}
                  className={`-mx-1.5 inline-flex min-w-0 items-center gap-1 rounded px-1.5 text-xs whitespace-nowrap hover:text-ink focus-visible:outline-offset-[-2px] ${c.align === "right" ? "flex-row-reverse" : ""} ${
                    active ? "font-bold text-ink" : "font-semibold text-ink-2"
                  }`}
                >
                  <span className="truncate">{c.label}</span>
                  <SortIcon width={13} height={13} dir={active ? dir : null} className={`shrink-0 ${active ? "text-accent" : "text-ink-3"}`} />
                </button>
              </span>
            );
          })}
        </div>
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((v) => {
            const r = rows[v.index];
            if (!r) return null;
            return (
              <div key={v.key} className="absolute top-0 left-0 w-full" style={{ height: v.size, transform: `translateY(${v.start}px)` }}>
                <Row resource={r} columns={columns} template={template} ctx={ctx} selected={r.uid === selectedUid} index={v.index} onSelect={onSelect} />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
