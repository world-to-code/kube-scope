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
import { useNow } from "../../lib/clock";
import { groupReplay } from "../../lib/replay";
import { parseTime } from "../../lib/time";
import { JumpButton } from "./ChangesFeed";
import { NARROW_FEED, NARROW_ROW, useNarrow } from "../../lib/useNarrow";
import { useFeedGroups } from "../../lib/useFeedGroups";
import { FeedGroupRow, InnerRow } from "./FeedGroup";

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
      {event.expected ? (
        <span className="shrink-0 rounded bg-raised px-1.5 text-xs font-medium text-ink-2" title="새 Pod 가 뜨거나 예전 Pod 가 내려가는 동안 잠깐 준비되지 않은 것이라 경고로 세지 않습니다.">
          {event.expected === "starting" ? "시작하는 동안, 정상" : "종료하는 동안, 정상"}
        </span>
      ) : null}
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
  narrow,
  onSelect,
  onJump,
}: {
  event: KubeEvent;
  selected: boolean;
  showNamespace: boolean;
  narrow: boolean;
  onSelect: (uid: string) => void;
  onJump: (iso: string) => void;
}) {
  return (
    <div className={`flex h-full items-stretch border-b border-line ${selected ? "bg-accent-soft" : "hover:bg-raised"}`}>
      <button
        type="button"
        onClick={() => onSelect(event.object.uid)}
        aria-current={selected ? "true" : undefined}
        className={narrow ? "flex min-w-0 flex-1 flex-col justify-center gap-1 pr-2 pl-3 text-left focus-visible:outline-offset-[-2px]" : "grid min-w-0 flex-1 grid-cols-[var(--time-col)_minmax(0,1fr)] items-center gap-3.5 pr-3 pl-5 text-left focus-visible:outline-offset-[-2px]"}
      >
        <TimeText iso={event.ts} stacked={!narrow} />
        <span className="flex w-full min-w-0 flex-col gap-1">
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

const readEvent = (e: KubeEvent) => ({ key: e.id, ts: parseTime(e.ts) ?? 0, root: e.root ?? e.object });

export function EventsFeed() {
  const [url, update] = useUrlState();
  const query = useInfiniteQuery(eventsQuery({ namespace: url.namespace, at: url.at, severity: url.includeInfo ? null : "WARN" }));
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const onSelect = useCallback((uid: string) => update({ uid }, { replace: false }), [update]);
  const onJump = useCallback((iso: string) => update({ at: iso }, { replace: false }), [update]);
  const { fetchNextPage } = query;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  const showNamespace = url.namespace === null;
  const { grouped, setGrouped, rows, toggle } = useFeedGroups(items, readEvent, query.hasNextPage);
  const now = useNow();
  const [feedRef, narrow] = useNarrow(NARROW_FEED);
  const rowHeight = narrow ? NARROW_ROW : ROW_HEIGHT;

  return (
    <div ref={feedRef} className="flex h-full min-h-0 flex-col">
      <div className={`flex min-h-12 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line py-1.5 ${narrow ? "px-3" : "px-5"}`}>
        <Toggle checked={url.includeInfo} onChange={(v) => update({ includeInfo: v })} title="기본은 경고(WARN)만 보여 줍니다">
          정보(INFO) 이벤트도 보기
        </Toggle>
        <Toggle checked={grouped} onChange={setGrouped} title="같은 워크로드에서 10분 안에 잇따라 일어난 이벤트를 한 줄로 묶습니다">
          워크로드별로 묶기
        </Toggle>
        <span className="tnum ml-auto text-xs text-ink-3">
          {query.data ? `${items.length.toLocaleString("ko-KR")}건${query.hasNextPage ? "+" : ""}` : ""}
          {query.isError && query.data ? <span className="ml-2 text-st-error">갱신 실패, 이전 결과 표시 중</span> : null}
        </span>
      </div>
      {query.isPending ? (
        <SkeletonRows rows={10} height={rowHeight} />
      ) : query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          title={url.includeInfo ? "이벤트가 없습니다" : "경고 이벤트가 없습니다"}
          hint={url.includeInfo ? "이 범위에서 수집된 이벤트가 없습니다." : "정보(INFO) 이벤트까지 보려면 위의 스위치를 켜세요."}
        />
      ) : (
        <VirtualFeed
          items={rows}
          rowHeight={rowHeight}
          label="이벤트"
          getKey={(r) => r.key}
          hasMore={query.hasNextPage}
          loadingMore={query.isFetchingNextPage}
          onLoadMore={loadMore}
          renderRow={(r) => {
            if (r.type === "item")
              return (
                <InnerRow inner={r.inner}>
                  <EventRow event={r.item} selected={r.item.object.uid === url.uid} showNamespace={showNamespace} narrow={narrow} onSelect={onSelect} onJump={onJump} />
                </InnerRow>
              );
            const { root, items: inside, latest, first } = r.group;
            const warn = inside.filter((e) => e.severity === "WARN").length;
            return (
              <FeedGroupRow
                root={root}
                latest={latest.ts}
                count={inside.length}
                partial={r.partial}
                open={r.open}
                showNamespace={showNamespace}
                narrow={narrow}
                summary={
                  <span className="tnum flex gap-2">
                    {warn > 0 ? <span className="font-bold text-st-degraded">경고 {warn}</span> : null}
                    {inside.length > warn ? <span>정보 {inside.length - warn}</span> : null}
                  </span>
                }
                detail={[...new Set(inside.map((e) => e.reason))].join(", ")}
                replayTo={groupReplay(root, readEvent(first).ts, readEvent(latest).ts, now, url.namespace)}
                onToggle={() => toggle(inside, !r.open)}
              />
            );
          }}
        />
      )}
    </div>
  );
}
