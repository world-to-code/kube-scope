import { useCallback, useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { changesQuery } from "../../api/queries";
import type { Change } from "../../api/types";
import { ArrowRightIcon, RolloutIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_TEXT } from "../../components/statusClasses";
import { VirtualFeed } from "../../components/VirtualFeed";
import { useNow } from "../../lib/clock";
import { OUTCOMES, OUTCOME_LABEL, reasonLine, stepLabel, strandsOf, summarizeChanges, type ChangeSummary, type Strand } from "../../lib/feedText";
import { named, whenHeads } from "../../lib/feedList";
import { useUrlState } from "../../lib/params";
import { groupReplay } from "../../lib/replay";
import { isProblem } from "../../lib/status";
import { formatClock, formatFull, parseTime, toIso } from "../../lib/time";
import { useFeedGroups } from "../../lib/useFeedGroups";
import { useRefTime } from "../../lib/useRefTime";
import { useSearchText } from "../../lib/useSearchText";
import { FEED_ROW, FeedBar, FeedItem, FilterChips, HourBars, NameButton, hourBuckets, type BarTone } from "./FeedGroup";

const OUTCOME_TONE: Record<ChangeSummary["outcome"], BarTone> = { bad: "error", recovered: "healthy", rollout: "accent", brief: "quiet", other: "quiet" };

const PASSING = {
  rollout: "배포로 새 파드가 뜨고 예전 파드가 빠지는 동안의 상태입니다. 장애로 세지 않습니다.",
  brief: "몇 분 안에 스스로 회복했습니다. 장애로 세지 않습니다.",
} as const;

function OutcomeMark({ s }: { s: ChangeSummary }) {
  if (s.outcome === "bad") return <StatusIcon status={s.lead.status} size={18} decorative />;
  if (s.outcome === "recovered") return <StatusIcon status="healthy" size={18} decorative />;
  if (s.outcome === "rollout") return <RolloutIcon width={17} height={17} className="text-ink-2" />;
  return <span aria-hidden className="h-2 w-2 rounded-full bg-line-strong" />;
}

/** 묶음의 결과를 한 문장으로. */
export function ChangeText({ s }: { s: ChangeSummary }) {
  const tone = s.outcome === "bad" ? STATUS_TEXT[s.lead.status] : s.outcome === "recovered" ? "text-st-healthy" : "text-ink-2";
  const title = s.outcome === "rollout" || s.outcome === "brief" ? PASSING[s.outcome] : undefined;
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2" title={title}>
      {s.outcome === "other" ? null : <span className={`shrink-0 font-bold ${tone}`}>{OUTCOME_LABEL[s.outcome]}</span>}
      <span className={s.outcome === "bad" ? "font-medium text-ink" : "text-ink-2"}>{s.text}</span>
      {s.code ? <span className="text-xs text-ink-3">{s.code}</span> : null}
    </span>
  );
}

/** 흐름의 한 걸음. 시각을 누르면 그때의 클러스터로 간다. */
function Step({ change, onJump }: { change: Change; onJump: (iso: string) => void }) {
  const ref = useRefTime();
  const ms = parseTime(change.observedAt) ?? 0;
  const calm = change.transient || change.change === "Deleted" || !isProblem(change.status);
  return (
    <button type="button" onClick={() => onJump(change.observedAt)} title={`${formatFull(ms)} 의 클러스터 보기`} className="inline-flex items-baseline gap-1.5 rounded px-1 hover:bg-accent-soft">
      <span className={`text-sm font-semibold ${calm ? "text-ink-2" : STATUS_TEXT[change.status]}`}>{stepLabel(change)}</span>
      <span className="tnum text-xs text-ink-3">{formatClock(ms, ref)}</span>
    </button>
  );
}

const SHOWN = 6;

/** 리소스 하나의 흐름. 두 상태를 오간 것은 횟수로 줄인다. */
export function StrandLine({ strand, named = true, onSelect, onJump }: { strand: Strand; /** 줄의 머리와 같은 리소스면 이름을 되풀이하지 않는다 */ named?: boolean; onSelect: (uid: string) => void; onJump: (iso: string) => void }) {
  const [all, setAll] = useState(false);
  const ref = useRefTime();
  const { steps, flap, reasons } = strand;
  const clock = (c: Change | undefined) => formatClock(parseTime(c?.observedAt) ?? 0, ref);
  const shown = all ? steps : steps.slice(-SHOWN);
  const hidden = steps.length - shown.length;
  return (
    <li className="flex flex-col gap-1 border-t border-line py-2.5 first:border-t-0">
      {named ? (
        <span className="flex min-w-0 items-center gap-2">
          <KindBadge kind={strand.resource.kind} />
          <NameButton resource={strand.resource} onSelect={onSelect} />
        </span>
      ) : null}
      <span className="flex flex-wrap items-center gap-x-1 gap-y-1">
        {flap && !all ? (
          <span className="tnum px-1 text-sm text-ink-2">
            <b className="font-semibold">{`${flap.a} ↔ ${flap.b} ${flap.times}번`}</b>
            <span className="ml-2 text-xs text-ink-3">{`${clock(steps[0])} ~ ${clock(steps.at(-1))}`}</span>
          </span>
        ) : (
          <>
            {hidden > 0 ? <span className="px-1 text-xs text-ink-3">{`앞의 ${hidden}번 줄임`}</span> : strand.before ? <span className="px-1 text-sm text-ink-3">{strand.before}</span> : null}
            {shown.map((c, i) => (
              <span key={c.id} className="inline-flex items-center gap-1">
                {i > 0 || hidden > 0 || strand.before ? <ArrowRightIcon width={13} height={13} className="shrink-0 text-ink-3" /> : null}
                <Step change={c} onJump={onJump} />
              </span>
            ))}
          </>
        )}
        {all || flap || hidden > 0 ? (
          <button type="button" onClick={() => setAll(!all)} className="rounded px-1.5 text-xs font-semibold text-accent hover:underline">
            {all ? "줄여 보기" : `${steps.length}번 모두 보기`}
          </button>
        ) : null}
      </span>
      {reasons.length > 0 ? (
        <span className="px-1 text-xs break-words text-ink-3">
          {/* 이유는 그 이유가 붙은 상태와 짝지어 적는다 */}
          {reasons.map((r) => [steps.find((c) => c.reason === r), r] as const).map(([c, r]) => (c ? `${stepLabel(c)}: ${reasonLine(r)}` : reasonLine(r))).join(" · ")}
        </span>
      ) : null}
    </li>
  );
}

const readChange = (c: Change) => ({ key: c.id, ts: parseTime(c.observedAt) ?? 0, root: c.root ?? c.resource });

export function ChangesFeed() {
  const [url, update] = useUrlState();
  const query = useInfiniteQuery(changesQuery({ namespace: url.namespace, at: url.at, onlyStatus: !url.allChanges }));
  const [text, setText] = useSearchText();
  const found = text.trim();
  const loaded = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const items = useMemo(() => {
    const hit = named(found);
    return found ? loaded.filter((c) => hit(c.root, c.resource)) : loaded;
  }, [loaded, found]);
  const onSelect = useCallback((uid: string) => update({ uid }, { replace: false }), [update]);
  const onJump = useCallback((iso: string) => update({ at: iso }, { replace: false }), [update]);
  const { fetchNextPage } = query;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  const { grouped, setGrouped, rows, toggle } = useFeedGroups(items, readChange, query.hasNextPage);
  const now = useNow();
  const ref = useRefTime();

  const all = useMemo(() => rows.flatMap((r) => { const s = summarizeChanges(r.group.items); return s ? [{ ...r, s }] : []; }), [rows]);
  const only = OUTCOMES.find((o) => o === url.only) ?? "";
  const shown = useMemo(() => (only ? all.filter((r) => r.s.outcome === only) : all), [all, only]);
  const rowsShown = useMemo(() => {
    const heads = whenHeads(shown.map((r) => readChange(r.group.latest).ts), ref);
    return shown.map((r, i) => ({ ...r, head: heads[i] ?? null }));
  }, [shown, ref]);
  const chips = OUTCOMES.map((id) => ({ id, label: OUTCOME_LABEL[id], count: all.filter((r) => r.s.outcome === id).length })).filter((c) => c.count > 0 || c.id === only);

  return (
    <div className="@container flex h-full min-h-0 flex-col">
      <FeedBar
        label="변화 기록 찾기"
        text={text}
        onText={setText}
        stale={query.isError && query.data !== undefined}
        toggles={[
          { label: "상태가 바뀐 것만", title: "끄면 상태가 그대로인 갱신(관측)까지 모두 보여 줍니다", on: !url.allChanges, onChange: (v) => update({ allChanges: !v }) },
          { label: "워크로드별로 묶기", title: "같은 워크로드에서 10분 안에 잇따라 일어난 변화를 한 줄로 묶습니다", on: grouped, onChange: setGrouped },
        ]}
        chips={query.data ? <FilterChips label="결과로 거르기" chips={chips} total={all.length} value={only} onChange={(id) => update({ only: id })} /> : null}
        bars={query.data ? <HourBars onPick={(ms) => onJump(toIso(ms))} label="시간마다 변화 수" refTime={ref} buckets={hourBuckets(all, (r) => ({ ts: readChange(r.group.latest).ts, tone: OUTCOME_TONE[r.s.outcome] }), ref)} /> : null}
      />
      {query.isPending ? (
        <SkeletonRows rows={12} height={FEED_ROW} />
      ) : query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : loaded.length === 0 ? (
        <EmptyState
          title={url.at ? "이 시점까지 기록된 변화가 없습니다" : "아직 기록된 변화가 없습니다"}
          hint={url.allChanges ? "리소스 상태가 관측되면 여기에 쌓입니다." : "상태가 그대로인 갱신도 보려면 '상태가 바뀐 것만' 을 끄세요."}
        />
      ) : shown.length === 0 ? (
        <NothingLoaded label={[found, only ? OUTCOME_LABEL[only] : ""].filter(Boolean).join(", ")} more={query.hasNextPage} loading={query.isFetchingNextPage} onMore={loadMore} onClear={() => update({ only: "", q: "" })} />
      ) : (
        <VirtualFeed
          items={rowsShown}
          rowHeight={FEED_ROW}
          label="리소스 변화"
          getKey={(r) => r.key}
          hasMore={query.hasNextPage}
          loadingMore={query.isFetchingNextPage}
          onLoadMore={loadMore}
          renderRow={({ group, open, partial, s, head }) => {
            const root = group.items.length === 1 ? group.latest.resource : group.root;
            return (
              <FeedItem
                head={head}
                root={root}
                latest={group.latest.observedAt}
                mark={<OutcomeMark s={s} />}
                what={<ChangeText s={s} />}
                count={group.items.length > 1 ? <span title={partial ? "이전 기록을 더 불러오면 늘어날 수 있습니다" : undefined}>{`변화 ${group.items.length}회${partial ? " 이상" : ""}`}</span> : null}
                open={open}
                selected={url.uid !== null && group.items.some((c) => c.resource.uid === url.uid)}
                showNamespace={url.namespace === null}
                replayTo={groupReplay(group.root, readChange(group.first).ts, readChange(group.latest).ts, now, url.namespace, "changes")}
                onSelect={onSelect}
                onJump={onJump}
                onToggle={() => toggle(group.items, !open)}
              >
                <ul className="flex flex-col">
                  {strandsOf(group.items).map((strand) => (
                    <StrandLine key={strand.resource.uid} strand={strand} named={strand.resource.uid !== root.uid} onSelect={onSelect} onJump={onJump} />
                  ))}
                </ul>
              </FeedItem>
            );
          }}
        />
      )}
    </div>
  );
}

/** 고른 것이 불러온 기록에 없을 때. */
export function NothingLoaded({ label, more, loading, onMore, onClear }: { label: string; more: boolean; loading: boolean; onMore: () => void; onClear: () => void }) {
  const cls = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-semibold hover:bg-raised disabled:opacity-60";
  return (
    <EmptyState
      title={`${more ? "불러온 기록에는" : "기록에"} '${label}' 이 없습니다`}
      action={
        <span className="flex gap-2">
          {more ? (
            <button type="button" className={cls} disabled={loading} onClick={onMore}>
              {loading ? "불러오는 중…" : "이전 기록 더 불러오기"}
            </button>
          ) : null}
          <button type="button" className={cls} onClick={onClear}>
            전체 보기
          </button>
        </span>
      }
    />
  );
}
