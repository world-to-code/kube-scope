import { useCallback, useMemo } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { eventsQuery, quarantineQuery } from "../../api/queries";
import type { KubeEvent, Quarantine } from "../../api/types";
import { InfoIcon, ShieldIcon, WarnIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { Dot, Tag } from "../../components/Tag";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { VirtualFeed } from "../../components/VirtualFeed";
import { useNow } from "../../lib/clock";
import { eventLines, eventName, reasonName, type EventLine } from "../../lib/feedText";
import { named, withHeads } from "../../lib/feedList";
import { useUrlState } from "../../lib/params";
import { groupReplay } from "../../lib/replay";
import { formatClock, formatFull, parseTime, toIso } from "../../lib/time";
import { useFeedGroups } from "../../lib/useFeedGroups";
import { useRefTime } from "../../lib/useRefTime";
import { NothingLoaded } from "./ChangesFeed";
import { useSearchText } from "../../lib/useSearchText";
import { FEED_ROW, FeedBar, FeedCard, FeedItem, FilterChips, HourBars, NameButton, hourBuckets } from "./FeedGroup";

/** 새 Pod 가 뜨거나 예전 Pod 가 내려가는 동안의 정상적인 실패 */
function Expected({ event }: { event: KubeEvent }) {
  if (!event.expected) return null;
  return (
    <Tag tone="neutral" title="새 Pod 가 뜨거나 예전 Pod 가 내려가는 동안 잠깐 준비되지 않은 것이라 경고로 세지 않습니다.">
      {event.expected === "starting" ? "시작하는 동안, 정상" : "종료하는 동안, 정상"}
    </Tag>
  );
}

/** 우리말 이름과 쿠버네티스의 이유 코드. */
function EventTitle({ event }: { event: KubeEvent }) {
  const name = eventName(event);
  return (
    <>
      <b className={`shrink-0 font-bold ${event.severity === "WARN" && !event.expected ? "text-ink" : "text-ink-2"}`}>{name ?? event.reason}</b>
      {name ? <span className="font-mono text-xs text-ink-3">{event.reason}</span> : null}
    </>
  );
}

export const SeverityMark = ({ warn, size }: { warn: boolean; size: number }) => (
  <>
    {warn ? <WarnIcon width={size} height={size} className="shrink-0 text-st-degraded" /> : <InfoIcon width={size} height={size} className="shrink-0 text-ink-3" />}
    <span className="sr-only">{warn ? "경고" : "정보"}</span>
  </>
);

/** 점 없이 이름·이유 코드·정상 표시·반복 수 (시간 줄처럼 표시를 따로 그리는 곳) */
export function EventHeading({ event }: { event: KubeEvent }) {
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5 text-sm">
      <EventTitle event={event} />
      <Expected event={event} />
      {event.count > 1 ? <span className="tnum shrink-0 rounded bg-raised px-1.5 text-xs font-medium text-ink-2" title={`${event.count}번 반복`}>{`${event.count}회`}</span> : null}
    </span>
  );
}

export function SeverityReason({ event }: { event: KubeEvent }) {
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5 text-sm">
      <SeverityMark warn={event.severity === "WARN"} size={15} />
      <EventTitle event={event} />
      <Expected event={event} />
      {event.count > 1 ? <span className="tnum shrink-0 rounded bg-raised px-1.5 text-xs font-medium text-ink-2" title={`${event.count}번 반복`}>{`${event.count}회`}</span> : null}
    </span>
  );
}

/** 보안 위협으로 판단된 이벤트: 격리(보안 탐지로 원래 라벨을 떼고 통신을 막음). 일반 경고와 섞이지 않게 따로 보인다. */
const isThreat = (e: Pick<KubeEvent, "reason">) => e.reason === "Quarantined";

function ThreatChip() {
  return <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-st-error-soft px-2 py-0.5 text-xs font-bold text-st-error"><ShieldIcon width={12} height={12} />보안 위협</span>;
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

/** 펼친 내용: 대상과 메시지마다 하나. 메시지는 자르지 않는다. */
function EventDetail({ line, titled, named, onSelect }: { line: EventLine; /** 줄의 머리가 이미 말한 이름과 대상은 되풀이하지 않는다 */ titled: boolean; named: boolean; onSelect: (uid: string) => void }) {
  const ref = useRefTime();
  const e = line.latest;
  const from = parseTime(line.firstTs) ?? 0;
  const to = parseTime(e.ts) ?? 0;
  return (
    <li className="flex flex-col gap-1 border-t border-line py-2.5 first:border-t-0">
      {titled ? (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm">
          <SeverityMark warn={e.severity === "WARN"} size={15} />
          <EventTitle event={e} />
          <Expected event={e} />
        </span>
      ) : null}
      <span className="text-sm break-words text-ink">{e.message}</span>
      {named ? (
        <span className="flex min-w-0 items-center gap-2">
          <KindBadge kind={e.object.kind} />
          <NameButton resource={e.object} onSelect={onSelect} />
        </span>
      ) : null}
      <span className="tnum text-xs text-ink-3" title={`${formatFull(from)} ~ ${formatFull(to)}`}>
        {[line.count > 1 && from < to ? `${formatClock(from, ref)} ~ ${formatClock(to, ref)}` : formatClock(to, ref), line.count > 1 ? `${line.count}회` : "", e.component ? `보고: ${e.component}` : ""].filter(Boolean).join(" · ")}
      </span>
    </li>
  );
}

const LEGEND = [
  { tone: "error", label: "격리" },
  { tone: "degraded", label: "경고" },
  { tone: "quiet", label: "정보" },
] as const;

const readEvent = (e: KubeEvent) => ({ key: e.id, ts: parseTime(e.ts) ?? 0, root: e.root ?? e.object });
/** 거르기 단추로 보이는 이유의 수 */
const REASONS = 6;

export function EventsFeed() {
  const [url, update] = useUrlState();
  const query = useInfiniteQuery(eventsQuery({ namespace: url.namespace, at: url.at, severity: url.includeInfo ? null : "WARN" }));
  const [text, setText] = useSearchText();
  const found = text.trim();
  const loaded = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const items = useMemo(() => {
    const hit = named(found);
    return found ? loaded.filter((e) => hit(e.root, e.object)) : loaded;
  }, [loaded, found]);
  const only = url.only;
  const picked = useMemo(() => (only ? items.filter((e) => e.reason === only) : items), [items, only]);
  const chips = useMemo(() => {
    const n = new Map<string, number>();
    for (const e of items) n.set(e.reason, (n.get(e.reason) ?? 0) + 1);
    const top = [...n].sort((a, b) => Number(b[0] === "Quarantined") - Number(a[0] === "Quarantined") || b[1] - a[1]).slice(0, REASONS);
    if (only && !top.some(([r]) => r === only)) top.push([only, n.get(only) ?? 0]);
    return top.map(([id, count]) => ({ id, label: reasonName(id) ?? id, count }));
  }, [items, only]);
  const onSelect = useCallback((uid: string) => update({ uid }, { replace: false }), [update]);
  const onJump = useCallback((iso: string) => update({ at: iso }, { replace: false }), [update]);
  const { fetchNextPage } = query;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  const { grouped, setGrouped, rows, toggle } = useFeedGroups(picked, readEvent, query.hasNextPage);
  const jails = useQuery({ ...quarantineQuery(url.namespace, url.at), enabled: items.some(isThreat) });
  const jailOf = useMemo(() => new Map((jails.data?.items ?? []).map((q) => [q.pod.uid, q] as const)), [jails.data]);
  const now = useNow();
  const ref = useRefTime();
  const rowsShown = useMemo(() => withHeads(rows, (r) => readEvent(r.group.latest).ts, ref), [rows, ref]);

  return (
    <div className="@container flex h-full min-h-0 flex-col">
      <FeedBar
        label="이벤트 찾기"
        text={text}
        onText={setText}
        stale={query.isError && query.data !== undefined}
        toggles={[
          { label: "정보 이벤트도 보기", title: "기본은 경고(WARN)만 보여 줍니다", on: url.includeInfo, onChange: (v) => update({ includeInfo: v }) },
          { label: "워크로드별로 묶기", title: "같은 워크로드에서 10분 안에 잇따라 일어난 이벤트를 한 줄로 묶습니다", on: grouped, onChange: setGrouped },
        ]}
        legend={LEGEND}
        chips={loaded.length > 0 ? <FilterChips label="이유로 거르기" chips={chips} total={items.length} value={only} onChange={(id) => update({ only: id })} /> : null}
        bars={loaded.length > 0 ? <HourBars onPick={(ms) => onJump(toIso(ms))} label="시간마다 이벤트 수" refTime={ref} buckets={hourBuckets(items, (e) => ({ ts: parseTime(e.ts) ?? 0, tone: isThreat(e) ? "error" : e.severity === "WARN" ? "degraded" : "quiet" }), ref)} /> : null}
      />
      {query.isPending ? (
        <SkeletonRows rows={10} height={FEED_ROW} />
      ) : query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : loaded.length === 0 ? (
        <EmptyState
          title={url.includeInfo ? "이벤트가 없습니다" : "경고 이벤트가 없습니다"}
          hint={url.includeInfo ? "이 범위에서 수집된 이벤트가 없습니다." : "정보 이벤트까지 보려면 위의 스위치를 켜세요."}
        />
      ) : rows.length === 0 ? (
        <NothingLoaded label={[found, reasonName(only) ?? only].filter(Boolean).join(", ")} more={query.hasNextPage} loading={query.isFetchingNextPage} onMore={loadMore} onClear={() => update({ only: "", q: "" })} />
      ) : (
        <FeedCard>
        <VirtualFeed
          items={rowsShown}
          rowHeight={FEED_ROW}
          label="이벤트"
          getKey={(r) => r.key}
          hasMore={query.hasNextPage}
          loadingMore={query.isFetchingNextPage}
          onLoadMore={loadMore}
          renderRow={({ group, open, head, headCount }) => {
            const lines = eventLines(group.items);
            const lead = lines[0];
            if (!lead) return null;
            const e = lead.latest;
            const root = grouped ? group.root : e.object;
            const threat = group.items.find(isThreat);
            const jail = threat ? jailOf.get(threat.object.uid) : undefined;
            // 끝난 격리(지워짐·풀림)는 강조하지 않는다. 상태를 모르면(목록 기간 밖, 권한 없음) 강조한다.
            const alarm = group.items.some((x) => isThreat(x) && (jailOf.get(x.object.uid)?.state ?? "held") === "held");
            const others = [...new Set(lines.slice(1).map((l) => eventName(l.latest) ?? l.latest.reason))].filter((n) => n !== (eventName(e) ?? e.reason));
            const count = lines.reduce((n, l) => n + l.count, 0);
            return (
              <FeedItem
                head={head}
                headCount={headCount}
                root={root}
                latest={group.latest.ts}
                // 시작·종료하는 동안의 정상 경고는 점을 회색으로 낮춘다
                mark={(() => {
                  const warn = lines.some((l) => l.latest.severity === "WARN" && !l.latest.expected);
                  return <Dot tone={threat ? "error" : warn ? "warn" : "neutral"} label={warn ? "경고" : "정보"} />;
                })()}
                what={
                  <span className="flex min-w-0 flex-col gap-0.5" title={e.message}>
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <EventTitle event={e} />
                      <Expected event={e} />
                      {others.length > 0 ? <span className="text-xs text-ink-2">{`함께: ${others.join(", ")}`}</span> : null}
                    </span>
                    {open ? null : <span className="min-w-0 truncate text-xs text-ink-2">{e.message}</span>}
                  </span>
                }
                count={count > 1 ? <span>{`${count}회`}</span> : null}
                tags={
                  threat ? (
                    <>
                      <ThreatChip />
                      {jail ? <JailNow state={jail.state} by={jail.deletedBy} /> : null}
                    </>
                  ) : null
                }
                open={open}
                alarm={alarm}
                selected={url.uid !== null && group.items.some((x) => x.object.uid === url.uid)}
                showNamespace={url.namespace === null}
                replayTo={groupReplay(group.root, readEvent(group.first).ts, readEvent(group.latest).ts, now, url.namespace, "events")}
                onSelect={onSelect}
                onJump={onJump}
                onToggle={() => toggle(group.items, !open)}
              >
                <ul className="flex flex-col">
                  {lines.map((line) => (
                    <EventDetail key={line.key} line={line} titled={lines.length > 1} named={line.latest.object.uid !== root.uid} onSelect={onSelect} />
                  ))}
                </ul>
              </FeedItem>
            );
          }}
        />
        </FeedCard>
      )}
    </div>
  );
}
