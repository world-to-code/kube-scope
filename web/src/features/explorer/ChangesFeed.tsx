import { memo, useCallback, useMemo } from "react";
import { Link } from "react-router";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { changesQuery, resourcesQuery } from "../../api/queries";
import type { Change, ChangeType } from "../../api/types";
import { ReplayIcon, RewindIcon } from "../../components/icons";
import { ResourceName, StatusTransition } from "../../components/ResourceBits";
import { EmptyState, ErrorState, SkeletonRows, Toggle } from "../../components/States";
import { TimeText } from "../../components/TimeText";
import { VirtualFeed } from "../../components/VirtualFeed";
import { useNow } from "../../lib/clock";
import { useUrlState } from "../../lib/params";
import { aroundWindow, canReplay, replaySearch, rootWorkload } from "../../lib/replay";
import { parseTime } from "../../lib/time";

const CHANGE_LABEL: Record<ChangeType, string> = { Created: "생성", Updated: "변경", Deleted: "삭제" };
const CHANGE_CLASS: Record<ChangeType, string> = {
  Created: "border-st-healthy text-st-healthy",
  Updated: "border-line-strong text-ink-2",
  Deleted: "border-st-terminating text-st-terminating",
};
const ROW_HEIGHT = 56;

export function JumpButton({ iso, onJump }: { iso: string; onJump: (iso: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onJump(iso)}
      aria-label="이 시각의 클러스터 상태 보기"
      title="이 시각의 클러스터 상태 보기"
      className="mr-3 inline-flex h-8 shrink-0 items-center gap-1.5 self-center rounded-md border border-line px-2.5 text-xs font-semibold text-ink-2 hover:border-past hover:bg-past-soft hover:text-past"
    >
      <RewindIcon width={14} height={14} />
      <span className="hidden 2xl:inline">이때로</span>
    </button>
  );
}

export const ChangeRow = memo(function ChangeRow({
  change,
  selected,
  showNamespace,
  replayTo,
  onSelect,
  onJump,
}: {
  change: Change;
  selected: boolean;
  showNamespace: boolean;
  /** 이 리소스가 속한 워크로드의 재연 화면 (알 때만) */
  replayTo?: { pathname: string; search: string } | null;
  onSelect: (uid: string) => void;
  onJump: (iso: string) => void;
}) {
  return (
    <div className={`flex h-full items-stretch border-b border-line ${selected ? "bg-accent-soft" : "hover:bg-raised"}`}>
      <button
        type="button"
        onClick={() => onSelect(change.resource.uid)}
        aria-current={selected ? "true" : undefined}
        className="grid min-w-0 flex-1 grid-cols-[var(--time-col)_48px_minmax(0,1.1fr)_minmax(0,1fr)] items-center gap-3.5 pr-3 pl-5 text-left focus-visible:outline-offset-[-2px]"
      >
        <TimeText iso={change.observedAt} stacked />
        <span className={`inline-flex h-6 items-center justify-center rounded-[5px] border text-xs font-semibold ${CHANGE_CLASS[change.change]}`}>
          {CHANGE_LABEL[change.change]}
        </span>
        <ResourceName resource={change.resource} showNamespace={showNamespace} />
        <StatusTransition prev={change.prevStatus} status={change.status} reason={change.reason} />
      </button>
      {replayTo ? (
        <Link
          to={replayTo}
          aria-label="이 변화 앞뒤를 재연으로 보기"
          title="이 리소스가 속한 워크로드에 이때 앞뒤 10분 동안 일어난 일을 순서대로 봅니다"
          className="mr-2 inline-flex h-8 shrink-0 items-center gap-1.5 self-center rounded-md border border-line px-2.5 text-xs font-semibold text-ink-2 hover:border-accent hover:bg-accent-soft hover:text-accent"
        >
          <ReplayIcon width={14} height={14} />
          <span className="hidden 2xl:inline">재연</span>
        </Link>
      ) : (
        // 같은 크기의 빈자리를 두어, 버튼이 없는 행에서도 상태 열이 밀리지 않게 한다.
        <span aria-hidden className="invisible mr-2 inline-flex h-8 shrink-0 items-center gap-1.5 self-center border px-2.5 text-xs font-semibold">
          <ReplayIcon width={14} height={14} />
          <span className="hidden 2xl:inline">재연</span>
        </span>
      )}
      <JumpButton iso={change.observedAt} onJump={onJump} />
    </div>
  );
});

export function ChangesFeed() {
  const [url, update] = useUrlState();
  const query = useInfiniteQuery(changesQuery({ namespace: url.namespace, at: url.at, onlyStatus: !url.allChanges }));
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const onSelect = useCallback((uid: string) => update({ uid }, { replace: false }), [update]);
  const onJump = useCallback((iso: string) => update({ at: iso }, { replace: false }), [update]);
  const { fetchNextPage } = query;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  const showNamespace = url.namespace === null;

  // 변화에는 소유자가 실려 오지 않는다. 탐색기 목록이 이미 받아 둔 리소스에서 소유 사슬을 따라가
  // 맨 위 워크로드를 찾고, 못 찾으면(지워진 Pod 등) 링크를 달지 않는다.
  const resources = useQuery(resourcesQuery(url.namespace, url.at));
  const byUid = useMemo(() => new Map((resources.data?.items ?? []).map((r) => [r.uid, r])), [resources.data]);
  const now = useNow();
  const replayFor = useCallback(
    (c: Change) => {
      const root = canReplay(c.resource.kind) ? c.resource : rootWorkload(c.resource.uid, byUid);
      const t = parseTime(c.observedAt);
      if (!root || t === null) return null;
      const win = aroundWindow(t, now);
      return { pathname: `/replay/${encodeURIComponent(root.uid)}`, search: replaySearch({ namespace: url.namespace, from: win.from, to: win.to, t: c.observedAt }) };
    },
    [byUid, now, url.namespace],
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-4 border-b border-line px-5">
        <Toggle checked={!url.allChanges} onChange={(v) => update({ allChanges: !v })} title="끄면 상태가 그대로인 갱신(관측)까지 모두 보여 줍니다">
          상태가 바뀐 것만
        </Toggle>
        <span className="tnum ml-auto text-xs text-ink-3">
          {query.data ? `${items.length.toLocaleString("ko-KR")}건${query.hasNextPage ? "+" : ""}` : ""}
          {query.isError && query.data ? <span className="ml-2 text-st-error">갱신 실패, 이전 결과 표시 중</span> : null}
        </span>
      </div>
      {query.isPending ? (
        <SkeletonRows rows={12} height={ROW_HEIGHT} />
      ) : query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          title={url.at ? "이 시점까지 기록된 변화가 없습니다" : "아직 기록된 변화가 없습니다"}
          hint={url.allChanges ? "리소스 상태가 관측되면 여기에 쌓입니다." : "상태가 그대로인 갱신도 보려면 '상태가 바뀐 것만' 을 끄세요."}
        />
      ) : (
        <VirtualFeed
          items={items}
          rowHeight={ROW_HEIGHT}
          label="리소스 변화"
          getKey={(c) => c.id}
          hasMore={query.hasNextPage}
          loadingMore={query.isFetchingNextPage}
          onLoadMore={loadMore}
          renderRow={(c) => <ChangeRow change={c} selected={c.resource.uid === url.uid} showNamespace={showNamespace} replayTo={replayFor(c)} onSelect={onSelect} onJump={onJump} />}
        />
      )}
    </div>
  );
}
