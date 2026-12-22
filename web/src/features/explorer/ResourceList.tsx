import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { resourcesQuery } from "../../api/queries";
import type { Kind, Resource, Status } from "../../api/types";
import { ChevronRightIcon, CloseIcon, SearchIcon } from "../../components/icons";
import { KindGlyph } from "../../components/KindGlyph";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { MidName } from "../../components/MidName";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_SOFT_BG, STATUS_TEXT } from "../../components/statusClasses";
import { useDebouncedCallback } from "../../lib/hooks";
import { KIND_ORDER, isKind, kindLabel, namespaceLabel } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { buildRows, countByKind, filterResources, type ListRow } from "../../lib/resourceList";
import { STATUS_LABEL, STATUS_ORDER, countByStatus, isProblem } from "../../lib/status";
import { OLD_REPLICA_SETS, withoutOld } from "../../lib/oldReplicaSets";
import { useStoredFlag, useStoredSet } from "../../lib/storage";
import { parseSearch, SEARCH_HINT } from "../../lib/search";
import { SearchNote } from "../../components/SearchNote";

const ROW_HEIGHT = 38;
const NONE: ReadonlySet<string> = new Set();

const ItemRow = memo(function ItemRow({
  resource,
  selected,
  showNamespace,
  onSelect,
}: {
  resource: Resource;
  selected: boolean;
  showNamespace: boolean;
  onSelect: (uid: string) => void;
}) {
  const title = `${resource.kind} ${resource.namespace ? `${resource.namespace}/` : ""}${resource.name}, ${STATUS_LABEL[resource.status]}${resource.reason ? ` (${resource.reason})` : ""}`;
  const problem = isProblem(resource.status);
  return (
    <div
      id={`res-${resource.uid}`}
      role="option"
      aria-selected={selected}
      title={title}
      onClick={() => onSelect(resource.uid)}
      className={`flex h-full cursor-pointer items-center gap-2.5 border-l-[3px] pr-3 pl-3 ${
        selected ? "border-accent bg-accent-soft" : "border-transparent hover:bg-raised"
      }`}
    >
      <StatusIcon status={resource.status} reason={resource.reason} />
      <span data-name className={`flex min-w-0 flex-1 text-sm ${problem ? "font-bold text-ink" : "font-medium text-ink"}`}>
        <MidName name={resource.name} />
      </span>
      {resource.reason && resource.status !== "healthy" && resource.status !== "unknown" ? (
        <span className={`max-w-[46%] shrink-0 truncate text-xs font-semibold ${STATUS_TEXT[resource.status]}`}>{resource.reason}</span>
      ) : showNamespace && resource.namespace ? (
        <span className="max-w-[38%] shrink-0 truncate text-xs text-ink-3">{resource.namespace}</span>
      ) : null}
    </div>
  );
});

function GroupRow({ row, folded, onToggle }: { row: Extract<ListRow, { type: "group" }>; folded: boolean; onToggle: (kind: string) => void }) {
  return (
    <button
      type="button"
      aria-expanded={!folded}
      onClick={() => onToggle(row.kind)}
      title={folded ? `${row.kind} 펼치기` : `${row.kind} 접기`}
      className="flex h-full w-full items-center gap-2 border-t border-line bg-raised px-3 text-left text-sm hover:bg-sunken focus-visible:outline-offset-[-2px]"
    >
      <ChevronRightIcon width={14} height={14} className={`shrink-0 text-ink-3 ${folded ? "" : "rotate-90"}`} />
      <KindGlyph kind={row.kind} className="text-ink-2" />
      <span className="truncate font-bold text-ink">{kindLabel(row.kind)}</span>
      <span className="tnum ml-auto shrink-0 text-xs text-ink-3">
        {row.problems > 0 ? <span className={`mr-2 font-bold ${STATUS_TEXT[row.worst]}`}>문제 {row.problems}</span> : null}
        {row.count}개
      </span>
    </button>
  );
}

export function ResourceList() {
  const [url, update] = useUrlState();
  const parsed = useMemo(() => parseSearch(url.q), [url.q]);
  const query = useQuery(resourcesQuery(url.namespace, url.at, parsed.match));
  const [showOld, setShowOld] = useStoredFlag(OLD_REPLICA_SETS, false);
  const loaded = query.data?.items;
  const { items: all, hidden: oldHidden } = useMemo(() => withoutOld(loaded ?? [], showOld, url.uid), [loaded, showOld, url.uid]);

  // 입력은 바로 보이고, URL(=필터)에는 잠깐 멈췄을 때 반영한다.
  // URL 이 밖에서 바뀌면(뒤로 가기, 필터 지우기) 입력란을 맞추되, 방금 우리가 보낸 값이면 건드리지 않는다
  // — 그 사이에 더 친 글자가 지워지면 안 된다.
  const [text, setText] = useState(url.q);
  const [syncedQ, setSyncedQ] = useState(url.q);
  const [pushedQ, setPushedQ] = useState(url.q);
  if (syncedQ !== url.q) {
    setSyncedQ(url.q);
    if (url.q !== pushedQ) setText(url.q);
  }
  const pushQ = useDebouncedCallback((q: string) => {
    setPushedQ(q);
    update({ q }, { replace: true });
  }, 200);

  const [collapsed, toggleKind, setCollapsed] = useStoredSet("kubescope.list.collapsed");
  // 찾거나 종류를 고르는 중에는 결과가 접힌 채 숨지 않게 모두 펼친다.
  const searching = url.q !== "" || url.kinds.length > 0 || url.statuses.length > 0;
  const folded = searching ? NONE : collapsed;

  const filter = useMemo(() => ({ kinds: url.kinds, statuses: url.statuses, q: url.q }), [url.kinds, url.statuses, url.q]);
  const { rows, shown, kindCounts, statusCounts } = useMemo(() => {
    const items = all;
    // 종류 개수는 상태·검색 필터를 거친 뒤, 상태 개수는 종류·검색 필터를 거친 뒤의 값이다.
    const forKinds = filterResources(items, { ...filter, kinds: [] });
    const forStatuses = filterResources(items, { ...filter, statuses: [] });
    const filtered = filterResources(items, filter);
    return { rows: buildRows(filtered, folded, url.uid), shown: filtered.length, kindCounts: countByKind(forKinds), statusCounts: countByStatus(forStatuses) };
  }, [all, filter, folded, url.uid]);
  const kindsShown = [...kindCounts.keys()];
  const allFolded = kindsShown.length > 0 && kindsShown.every((k) => collapsed.has(k));

  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 14,
    getItemKey: (i) => rows[i]?.key ?? i,
  });

  const select = useCallback((uid: string) => update({ uid }, { replace: false }), [update]);

  const selectedIndex = useMemo(() => (url.uid ? rows.findIndex((r) => r.type === "item" && r.resource.uid === url.uid) : -1), [rows, url.uid]);

  // 다른 곳(그래프, 이벤트)에서 고른 리소스가 목록에서도 보이게 한다.
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    if (selectedIndex < 0 || scrolledFor.current === url.uid) return;
    scrolledFor.current = url.uid;
    virtualizer.scrollToIndex(selectedIndex, { align: "auto" });
  }, [selectedIndex, url.uid, virtualizer]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    let i: number;
    if (step !== 0) i = selectedIndex < 0 ? (step > 0 ? 0 : rows.length - 1) : selectedIndex + step;
    else if (e.key === "Home") i = 0;
    else if (e.key === "End") i = rows.length - 1;
    else return;
    e.preventDefault();
    const dir = step !== 0 ? step : e.key === "Home" ? 1 : -1;
    while (i >= 0 && i < rows.length && rows[i]?.type !== "item") i += dir;
    const row = rows[i];
    if (!row || row.type !== "item") return;
    scrolledFor.current = row.resource.uid;
    update({ uid: row.resource.uid }, { replace: true });
    virtualizer.scrollToIndex(i, { align: "auto" });
  };

  const toggleStatus = (s: Status) => {
    const next = url.statuses.includes(s) ? url.statuses.filter((x) => x !== s) : [...url.statuses, s];
    update({ statuses: next }, { replace: true });
  };
  const filtersActive = url.kinds.length > 0 || url.statuses.length > 0 || url.q !== "";
  const kindValue = url.kinds.length === 1 ? (url.kinds[0] as Kind) : "";
  const showNamespace = url.namespace === null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex shrink-0 flex-col gap-2 border-b border-line p-3">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <SearchIcon width={15} height={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <input
              type="search"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                pushQ(e.target.value);
              }}
              placeholder={SEARCH_HINT}
              title="이름, 라벨(app=web, l:!canary), 어노테이션(a:키=값, 값의 * 는 아무 글자), image:이미지, node:노드. 빈칸으로 나눈 것이 모두 맞아야 나온다."
              aria-label="리소스 찾기"
              className="h-9 w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-sm placeholder:text-ink-3 hover:border-ink-3"
            />
          </div>
          <select
            value={kindValue}
            onChange={(e) => update({ kinds: isKind(e.target.value) ? [e.target.value] : [] }, { replace: true })}
            aria-label="종류로 거르기"
            className="h-9 w-[128px] shrink-0 rounded-md border border-line-strong bg-surface px-2 text-sm hover:border-ink-3"
          >
            <option value="">모든 종류</option>
            {KIND_ORDER.filter((k) => kindCounts.has(k) || k === kindValue).map((k) => (
              <option key={k} value={k}>
                {kindLabel(k)} ({kindCounts.get(k) ?? 0})
              </option>
            ))}
          </select>
        </div>
        <SearchNote parsed={parsed} />
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="상태로 거르기">
          {STATUS_ORDER.map((s) => {
            const active = url.statuses.includes(s);
            return (
              <button
                key={s}
                type="button"
                aria-pressed={active}
                aria-label={`${STATUS_LABEL[s]} ${statusCounts[s]}개${active ? " (거르는 중)" : ""}`}
                title={`${STATUS_LABEL[s]} ${statusCounts[s]}개`}
                onClick={() => toggleStatus(s)}
                className={`tnum inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2 text-2xs font-semibold ${
                  active ? `border-current ${STATUS_SOFT_BG[s]} ${STATUS_TEXT[s]}` : "border-line text-ink-2 hover:bg-raised"
                } ${statusCounts[s] === 0 && !active ? "opacity-55" : ""}`}
              >
                <StatusIcon status={s} size={14} decorative />
                {STATUS_LABEL[s]} {statusCounts[s]}
              </button>
            );
          })}
        </div>
      </div>

      <div
        ref={parentRef}
        role="listbox"
        tabIndex={0}
        aria-label="리소스 목록"
        aria-activedescendant={selectedIndex >= 0 && url.uid ? `res-${url.uid}` : undefined}
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-y-auto focus-visible:outline-offset-[-2px]"
      >
        {query.isPending ? (
          <SkeletonRows rows={16} height={ROW_HEIGHT} />
        ) : query.isError && !query.data ? (
          <ErrorState compact error={query.error} onRetry={() => void query.refetch()} />
        ) : rows.length === 0 ? (
          filtersActive ? (
            <EmptyState
              title="조건에 맞는 리소스가 없습니다"
              hint="검색어나 종류·상태 필터를 풀어 보세요."
              action={
                <button
                  type="button"
                  onClick={() => {
                    setText("");
                    update({ q: "", kinds: [], statuses: [] }, { replace: true });
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong px-3 text-sm font-bold hover:bg-raised"
                >
                  <CloseIcon width={14} height={14} />
                  필터 모두 지우기
                </button>
              }
            />
          ) : (
            <EmptyState title="이 시점에 리소스가 없습니다" hint={url.namespace ? `${namespaceLabel(url.namespace)} 에 수집된 리소스가 없습니다.` : "수집된 리소스가 없습니다."} />
          )
        ) : (
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((v) => {
              const row = rows[v.index];
              if (!row) return null;
              return (
                <div key={v.key} className="absolute top-0 left-0 w-full" style={{ height: v.size, transform: `translateY(${v.start}px)` }}>
                  {row.type === "group" ? (
                    <GroupRow row={row} folded={folded.has(row.kind)} onToggle={toggleKind} />
                  ) : (
                    <ItemRow resource={row.resource} selected={row.resource.uid === url.uid} showNamespace={showNamespace} onSelect={select} />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="tnum flex h-9 shrink-0 items-center gap-2 border-t border-line px-3 text-xs text-ink-3">
        {query.data ? (
          <>
            <span>
              {filtersActive ? `${shown.toLocaleString("ko-KR")}개 표시 / ` : ""}전체 {query.data.total.toLocaleString("ko-KR")}개
            </span>
            {query.data.truncated ? (
              <span className="truncate text-st-degraded" title="네임스페이스를 골라 범위를 좁히면 전부 볼 수 있습니다.">
                앞의 {query.data.items.length.toLocaleString("ko-KR")}개만 불러옴
              </span>
            ) : null}
            {oldHidden > 0 ? (
              <button type="button" onClick={() => setShowOld(true)} title="지난 배포가 남긴, Pod 이 없는 ReplicaSet" className="shrink-0 hover:underline">
                이전 RS {oldHidden.toLocaleString("ko-KR")}개 숨김
              </button>
            ) : null}
            {!searching && kindsShown.length > 1 ? (
              <button type="button" onClick={() => setCollapsed(allFolded ? [] : kindsShown)} className="ml-auto shrink-0 font-semibold text-accent hover:underline">
                {allFolded ? "모두 펼치기" : "모두 접기"}
              </button>
            ) : null}
            {query.isError ? <span className="ml-auto truncate text-st-error">갱신 실패, 이전 결과 표시 중</span> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
