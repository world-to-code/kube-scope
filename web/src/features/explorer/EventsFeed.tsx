import { memo, useCallback, useMemo } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { eventsQuery, quarantineQuery } from "../../api/queries";
import type { KubeEvent, Quarantine } from "../../api/types";
import { InfoIcon, ReplayIcon, WarnIcon } from "../../components/icons";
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

/** 보안 위협으로 판단된 이벤트: 격리(보안 탐지로 원래 라벨을 떼고 통신을 막음). 일반 경고와 섞이지 않게 따로 보인다. */
const isThreat = (e: Pick<KubeEvent, "reason">) => e.reason === "Quarantined";

function ThreatChip() {
  return <span className="inline-flex shrink-0 items-center gap-1 rounded border border-st-error bg-st-error-soft px-1.5 text-xs font-bold text-st-error">🔒 보안 위협</span>;
}

type JailState = Quarantine["state"];

/**
 * 격리 이벤트는 지난 기록이라 조사 뒤 지운 파드의 것도 남는다. 그래서 이벤트 수는 지금 격리 중인 파드 수와 다르다.
 * 줄마다 그 파드가 지금 어떤지(격리 중, 격리 후 지워짐, 격리 풀림)를 붙이고, 끝난 것은 빨간 강조를 뺀다.
 */
const JAIL_NOW: Record<JailState, { text: string; tone: string; title: string }> = {
  held: { text: "지금 격리 중", tone: "bg-st-error-soft text-st-error", title: "이 파드는 지금도 격리돼 있습니다. 조사를 마치면 격리 파드를 지웁니다." },
  gone: { text: "격리 후 지워짐", tone: "bg-raised text-ink-2", title: "조사를 마치고 격리된 파드를 지웠습니다. 이벤트는 기록으로 남습니다." },
  released: { text: "격리 풀림", tone: "bg-raised text-ink-2", title: "격리 라벨이 빠졌습니다." },
};

function JailNow({ state, by }: { state: JailState; by?: string }) {
  const s = JAIL_NOW[state];
  // 지운 쪽이 이름을 남겼으면 짧게 붙인다 (예: "attack-runner (시험 파드 …)" → attack-runner)
  const who = state === "gone" && by ? by.split(" (")[0] : "";
  return (
    <span title={by && state === "gone" ? `${s.title}\n지운 쪽: ${by}` : s.title} className={`shrink-0 rounded px-1.5 text-xs font-bold ${s.tone}`}>
      {who ? `${s.text} · ${who}` : s.text}
    </span>
  );
}

const EventRow = memo(function EventRow({
  event,
  selected,
  showNamespace,
  narrow,
  replayTo,
  jail,
  onSelect,
  onJump,
}: {
  event: KubeEvent;
  jail?: Pick<Quarantine, "state" | "deletedBy">;
  selected: boolean;
  showNamespace: boolean;
  narrow: boolean;
  replayTo: { pathname: string; search: string } | null;
  onSelect: (uid: string) => void;
  onJump: (iso: string) => void;
}) {
  const isJail = isThreat(event);
  // 끝난 격리(지워짐·풀림)는 강조하지 않는다. 상태를 모르면(목록 기간 밖, 권한 없음) 예전처럼 강조한다.
  const threat = isJail && (jail === undefined || jail.state === "held");
  return (
    <div className={`flex h-full items-stretch border-b border-line ${threat ? "border-l-4 border-l-st-error" : ""} ${selected ? "bg-accent-soft" : threat ? "bg-st-error-soft/40 hover:bg-raised" : "hover:bg-raised"}`}>
      <button
        type="button"
        onClick={() => onSelect(event.object.uid)}
        aria-current={selected ? "true" : undefined}
        className={narrow ? "flex min-w-0 flex-1 flex-col justify-center gap-1 pr-2 pl-3 text-left focus-visible:outline-offset-[-2px]" : "grid min-w-0 flex-1 grid-cols-[var(--time-col)_minmax(0,1fr)] items-center gap-3.5 pr-3 pl-5 text-left focus-visible:outline-offset-[-2px]"}
      >
        <TimeText iso={event.ts} stacked={!narrow} />
        <span className="flex w-full min-w-0 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-3">
            <ResourceName resource={event.object} showNamespace={showNamespace} />
            {isJail ? <ThreatChip /> : null}
            {isJail && jail ? <JailNow state={jail.state} by={jail.deletedBy} /> : null}
          </span>
          <span className="flex min-w-0 items-baseline gap-2.5">
            <span className="flex max-w-[45%] shrink-0">
              <SeverityReason event={event} />
            </span>
            <span className="min-w-0 truncate text-sm text-ink-2" title={event.message}>
              {event.message}
            </span>
          </span>
        </span>
      </button>
      {replayTo ? (
        <Link
          to={replayTo}
          aria-label={`${event.root?.name ?? event.object.name} 에서 이때 일어난 일을 재연으로 보기`}
          title={threat ? "공격 시도, Tetragon 차단, 격리, 새 파드까지 순서대로 봅니다" : "이 리소스가 속한 워크로드에 이때 앞뒤로 일어난 일을 순서대로 봅니다"}
          className="mr-1 inline-flex h-8 shrink-0 items-center gap-1.5 self-center rounded-md border border-line px-2.5 text-xs font-semibold text-ink-2 hover:border-accent hover:bg-accent-soft hover:text-accent"
        >
          <ReplayIcon width={14} height={14} />
          <span className="hidden 2xl:inline">재연</span>
        </Link>
      ) : null}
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
  const jails = useQuery({ ...quarantineQuery(url.namespace, url.at), enabled: items.some(isThreat) });
  const jailOf = useMemo(() => new Map((jails.data?.items ?? []).map((q) => [q.pod.uid, q] as const)), [jails.data]);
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
                  <EventRow
                    event={r.item}
                    selected={r.item.object.uid === url.uid}
                    showNamespace={showNamespace}
                    narrow={narrow}
                    replayTo={r.inner ? null : groupReplay(readEvent(r.item).root, readEvent(r.item).ts, readEvent(r.item).ts, now, url.namespace, "events")}
                    jail={jailOf.get(r.item.object.uid)}
                    onSelect={onSelect}
                    onJump={onJump}
                  />
                </InnerRow>
              );
            const { root, items: inside, latest, first } = r.group;
            const warn = inside.filter((e) => e.severity === "WARN").length;
            const threats = inside.filter(isThreat).length;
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
                    {threats > 0 ? <ThreatChip /> : null}
                    {warn > 0 ? <span className="font-bold text-st-degraded">경고 {warn}</span> : null}
                    {inside.length > warn ? <span>정보 {inside.length - warn}</span> : null}
                  </span>
                }
                detail={[...new Set(inside.map((e) => e.reason))].join(", ")}
                replayTo={groupReplay(root, readEvent(first).ts, readEvent(latest).ts, now, url.namespace, "events")}
                onToggle={() => toggle(inside, !r.open)}
              />
            );
          }}
        />
      )}
    </div>
  );
}
