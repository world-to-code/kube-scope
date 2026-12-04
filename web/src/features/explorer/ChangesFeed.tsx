import { memo, useCallback, useMemo } from "react";
import { Link } from "react-router";
import { useInfiniteQuery } from "@tanstack/react-query";
import { changesQuery } from "../../api/queries";
import type { Change, ChangeType } from "../../api/types";
import { ReplayIcon, RewindIcon } from "../../components/icons";
import { ResourceName, StatusTransition } from "../../components/ResourceBits";
import { EmptyState, ErrorState, SkeletonRows, Toggle } from "../../components/States";
import { TimeText } from "../../components/TimeText";
import { VirtualFeed } from "../../components/VirtualFeed";
import { useNow } from "../../lib/clock";
import { useUrlState } from "../../lib/params";
import { changeType } from "../../lib/moments";
import { aroundWindow, canReplay, groupReplay, replaySearch } from "../../lib/replay";
import { parseTime } from "../../lib/time";
import { NARROW_FEED, NARROW_ROW, useNarrow } from "../../lib/useNarrow";
import { useFeedGroups } from "../../lib/useFeedGroups";
import { FeedGroupRow, InnerRow } from "./FeedGroup";

const CHANGE_LABEL: Record<ChangeType, string> = { Created: "생성", Updated: "변경", Deleted: "삭제" };
const CHANGE_CLASS: Record<ChangeType, string> = {
  Created: "border-st-healthy text-st-healthy",
  Updated: "border-line-strong text-ink-2",
  Deleted: "border-st-terminating text-st-terminating",
};
const ROW_HEIGHT = 56;

function ChangeBadge({ change }: { change: ChangeType }) {
  return <span className={`inline-flex h-6 w-12 shrink-0 items-center justify-center rounded-[5px] border text-xs font-semibold ${CHANGE_CLASS[change]}`}>{CHANGE_LABEL[change]}</span>;
}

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
  narrow = false,
  replayTo,
  onSelect,
  onJump,
}: {
  change: Change;
  selected: boolean;
  showNamespace: boolean;
  /** 칸이 좁아 세 줄로 나눈다 */
  narrow?: boolean;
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
        className={
          narrow
            ? "flex min-w-0 flex-1 flex-col justify-center gap-1 pr-2 pl-3 text-left focus-visible:outline-offset-[-2px]"
            : "grid min-w-0 flex-1 grid-cols-[var(--time-col)_48px_minmax(0,1.1fr)_minmax(0,1fr)] items-center gap-3.5 pr-3 pl-5 text-left focus-visible:outline-offset-[-2px]"
        }
      >
        {narrow ? (
          <span className="flex min-w-0 items-center gap-2">
            <ChangeBadge change={change.change} />
            <TimeText iso={change.observedAt} />
          </span>
        ) : (
          <>
            <TimeText iso={change.observedAt} stacked />
            <ChangeBadge change={change.change} />
          </>
        )}
        <ResourceName resource={change.resource} showNamespace={showNamespace} />
        {change.transient ? (
          <span className="flex min-w-0 items-center gap-2 opacity-60">
            <StatusTransition prev={change.prevStatus} status={change.status} reason={change.reason} />
            <span className="shrink-0 rounded border border-line px-1.5 text-[11px] font-semibold text-ink-3" title="배포나 재시작 중에 잠깐 생겼다가 곧 회복한 상태입니다. 장애로 세지 않습니다.">
              잠깐
            </span>
          </span>
        ) : (
          <StatusTransition prev={change.prevStatus} status={change.status} reason={change.reason} />
        )}
      </button>
      <div className={narrow ? "flex shrink-0 flex-col items-end justify-center gap-1.5" : "contents"}>
        {replayTo ? (
          <Link
            to={replayTo}
            aria-label="이 변화 앞뒤를 재연으로 보기"
            title="이 리소스가 속한 워크로드에 이때 앞뒤 10분 동안 일어난 일을 순서대로 봅니다"
            className={`${narrow ? "mr-3" : "mr-2"} inline-flex h-8 shrink-0 items-center gap-1.5 self-center rounded-md border border-line px-2.5 text-xs font-semibold text-ink-2 hover:border-accent hover:bg-accent-soft hover:text-accent`}
          >
            <ReplayIcon width={14} height={14} />
            <span className="hidden 2xl:inline">재연</span>
          </Link>
        ) : narrow ? null : (
          // 같은 크기의 빈자리를 두어, 버튼이 없는 행에서도 상태 열이 밀리지 않게 한다.
          <span aria-hidden className="invisible mr-2 inline-flex h-8 shrink-0 items-center gap-1.5 self-center border px-2.5 text-xs font-semibold">
            <ReplayIcon width={14} height={14} />
            <span className="hidden 2xl:inline">재연</span>
          </span>
        )}
        <JumpButton iso={change.observedAt} onJump={onJump} />
      </div>
    </div>
  );
});

const readChange = (c: Change) => ({ key: c.id, ts: parseTime(c.observedAt) ?? 0, root: c.root ?? c.resource });

/** 묶음 안의 변화를 세어 나쁜 것부터 적는다. */
function ChangeSummary({ changes }: { changes: readonly Change[] }) {
  const n = { bad: 0, recovered: 0, other: 0, transient: 0 };
  for (const c of changes) {
    const type = changeType(c);
    if (c.transient) n.transient += 1;
    else if (type !== "warn") n[type] += 1;
  }
  return (
    <span className="tnum flex gap-2">
      {n.bad > 0 ? <span className="font-bold text-st-error">나빠짐 {n.bad}</span> : null}
      {n.recovered > 0 ? <span className="font-bold text-st-healthy">회복 {n.recovered}</span> : null}
      {n.transient > 0 ? (
        <span className="text-ink-3" title="배포나 재시작 중에 잠깐 생겼다가 곧 회복한 상태 전환">
          배포 중 잠깐 {n.transient}
        </span>
      ) : null}
      {n.other > 0 ? <span>그 밖의 변화 {n.other}</span> : null}
    </span>
  );
}

export function ChangesFeed() {
  const [url, update] = useUrlState();
  const query = useInfiniteQuery(changesQuery({ namespace: url.namespace, at: url.at, onlyStatus: !url.allChanges }));
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const onSelect = useCallback((uid: string) => update({ uid }, { replace: false }), [update]);
  const onJump = useCallback((iso: string) => update({ at: iso }, { replace: false }), [update]);
  const { fetchNextPage } = query;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  const showNamespace = url.namespace === null;

  const { grouped, setGrouped, rows, toggle } = useFeedGroups(items, readChange, query.hasNextPage);
  const now = useNow();
  const [feedRef, narrow] = useNarrow(NARROW_FEED);
  const rowHeight = narrow ? NARROW_ROW : ROW_HEIGHT;
  const replayFor = useCallback(
    (c: Change) => {
      // 소유 사슬의 맨 위는 이미 지워진 리소스에도 실려 온다.
      const root = [c.resource, c.root].find((r) => r && canReplay(r.kind));
      const t = parseTime(c.observedAt);
      if (!root || t === null) return null;
      const win = aroundWindow(t, now);
      return { pathname: `/replay/${encodeURIComponent(root.uid)}`, search: replaySearch({ namespace: url.namespace, from: win.from, to: win.to, t: c.observedAt, via: "changes" }) };
    },
    [now, url.namespace],
  );

  return (
    <div ref={feedRef} className="flex h-full min-h-0 flex-col">
      <div className={`flex min-h-12 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line py-1.5 ${narrow ? "px-3" : "px-5"}`}>
        <Toggle checked={!url.allChanges} onChange={(v) => update({ allChanges: !v })} title="끄면 상태가 그대로인 갱신(관측)까지 모두 보여 줍니다">
          상태가 바뀐 것만
        </Toggle>
        <Toggle checked={grouped} onChange={setGrouped} title="같은 워크로드에서 10분 안에 잇따라 일어난 변화를 한 줄로 묶습니다">
          워크로드별로 묶기
        </Toggle>
        <span className="tnum ml-auto text-xs text-ink-3">
          {query.data ? `${items.length.toLocaleString("ko-KR")}건${query.hasNextPage ? "+" : ""}` : ""}
          {query.isError && query.data ? <span className="ml-2 text-st-error">갱신 실패, 이전 결과 표시 중</span> : null}
        </span>
      </div>
      {query.isPending ? (
        <SkeletonRows rows={12} height={rowHeight} />
      ) : query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          title={url.at ? "이 시점까지 기록된 변화가 없습니다" : "아직 기록된 변화가 없습니다"}
          hint={url.allChanges ? "리소스 상태가 관측되면 여기에 쌓입니다." : "상태가 그대로인 갱신도 보려면 '상태가 바뀐 것만' 을 끄세요."}
        />
      ) : (
        <VirtualFeed
          items={rows}
          rowHeight={rowHeight}
          label="리소스 변화"
          getKey={(r) => r.key}
          hasMore={query.hasNextPage}
          loadingMore={query.isFetchingNextPage}
          onLoadMore={loadMore}
          renderRow={(r) =>
            r.type === "group" ? (
              <FeedGroupRow
                root={r.group.root}
                latest={r.group.latest.observedAt}
                count={r.group.items.length}
                partial={r.partial}
                open={r.open}
                showNamespace={showNamespace}
                narrow={narrow}
                summary={<ChangeSummary changes={r.group.items} />}
                detail={[...new Set(r.group.items.map((c) => c.reason).filter(Boolean))].join(", ")}
                replayTo={groupReplay(r.group.root, readChange(r.group.first).ts, readChange(r.group.latest).ts, now, url.namespace, "changes")}
                onToggle={() => toggle(r.group.items, !r.open)}
              />
            ) : (
              <InnerRow inner={r.inner}>
                <ChangeRow change={r.item} selected={r.item.resource.uid === url.uid} showNamespace={showNamespace} narrow={narrow} replayTo={replayFor(r.item)} onSelect={onSelect} onJump={onJump} />
              </InnerRow>
            )
          }
        />
      )}
    </div>
  );
}
