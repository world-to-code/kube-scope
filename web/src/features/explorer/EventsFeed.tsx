import { memo, useCallback, useMemo } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { eventsQuery } from "../../api/queries";
import type { KubeEvent } from "../../api/types";
import { InfoIcon, WarnIcon } from "../../components/icons";
import { ResourceName } from "../../components/ResourceBits";
import { EmptyState, ErrorState, SkeletonRows, Toggle } from "../../components/States";
import { TimeText } from "../../components/TimeText";
import { VirtualFeed } from "../../components/VirtualFeed";
import { useUrlState } from "../../lib/params";
import { JumpButton } from "./ChangesFeed";

const ROW_HEIGHT = 68;

export function SeverityReason({ event }: { event: KubeEvent }) {
  const warn = event.severity === "WARN";
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 text-sm font-bold ${warn ? "text-st-degraded" : "text-ink-2"}`}>
      {warn ? <WarnIcon width={15} height={15} className="shrink-0" /> : <InfoIcon width={15} height={15} className="shrink-0" />}
      <span className="sr-only">{warn ? "경고" : "정보"}</span>
      <span className="truncate" title={event.reason}>
        {event.reason}
      </span>
      {event.count > 1 ? (
        <span className="tnum shrink-0 rounded bg-raised px-1.5 text-xs font-medium text-ink-2" title={`${event.count}번 반복`}>
          {event.count}회
        </span>
      ) : null}
    </span>
  );
}

const EventRow = memo(function EventRow({
  event,
  selected,
  showNamespace,
  onSelect,
  onJump,
}: {
  event: KubeEvent;
  selected: boolean;
  showNamespace: boolean;
  onSelect: (uid: string) => void;
  onJump: (iso: string) => void;
}) {
  return (
    <div className={`flex h-full items-stretch border-b border-line ${selected ? "bg-accent-soft" : "hover:bg-raised"}`}>
      <button
        type="button"
        onClick={() => onSelect(event.object.uid)}
        aria-current={selected ? "true" : undefined}
        className="grid min-w-0 flex-1 grid-cols-[var(--time-col)_minmax(0,1fr)] items-center gap-3.5 pr-3 pl-5 text-left focus-visible:outline-offset-[-2px]"
      >
        <TimeText iso={event.ts} stacked />
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-3">
            <SeverityReason event={event} />
            <ResourceName resource={event.object} showNamespace={showNamespace} className="ml-auto max-w-[55%] shrink-0" />
          </span>
          <span className="truncate text-sm text-ink-2" title={event.message}>
            {event.message}
          </span>
        </span>
      </button>
      <JumpButton iso={event.ts} onJump={onJump} />
    </div>
  );
});

export function EventsFeed() {
  const [url, update] = useUrlState();
  const query = useInfiniteQuery(eventsQuery({ namespace: url.namespace, at: url.at, severity: url.includeInfo ? null : "WARN" }));
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const onSelect = useCallback((uid: string) => update({ uid }, { replace: false }), [update]);
  const onJump = useCallback((iso: string) => update({ at: iso }, { replace: false }), [update]);
  const { fetchNextPage } = query;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  const showNamespace = url.namespace === null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-4 border-b border-line px-5">
        <Toggle checked={url.includeInfo} onChange={(v) => update({ includeInfo: v })} title="기본은 경고(WARN)만 보여 줍니다">
          정보(INFO) 이벤트도 보기
        </Toggle>
        <span className="tnum ml-auto text-xs text-ink-3">
          {query.data ? `${items.length.toLocaleString("ko-KR")}건${query.hasNextPage ? "+" : ""}` : ""}
          {query.isError && query.data ? <span className="ml-2 text-st-error">갱신 실패, 이전 결과 표시 중</span> : null}
        </span>
      </div>
      {query.isPending ? (
        <SkeletonRows rows={10} height={ROW_HEIGHT} />
      ) : query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          title={url.includeInfo ? "이벤트가 없습니다" : "경고 이벤트가 없습니다"}
          hint={url.includeInfo ? "이 범위에서 수집된 이벤트가 없습니다." : "정보(INFO) 이벤트까지 보려면 위의 스위치를 켜세요."}
        />
      ) : (
        <VirtualFeed
          items={items}
          rowHeight={ROW_HEIGHT}
          label="이벤트"
          getKey={(e) => e.id}
          hasMore={query.hasNextPage}
          loadingMore={query.isFetchingNextPage}
          onLoadMore={loadMore}
          renderRow={(e) => <EventRow event={e} selected={e.object.uid === url.uid} showNamespace={showNamespace} onSelect={onSelect} onJump={onJump} />}
        />
      )}
    </div>
  );
}
