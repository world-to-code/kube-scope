import { memo, useMemo } from "react";
import { Link } from "react-router";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { changesQuery, eventsQuery, namespacesQuery } from "../../api/queries";
import type { NamespaceSummary, Status, TimelineResponse } from "../../api/types";
import { WarnIcon } from "../../components/icons";
import { ResourceName, StatusTransition } from "../../components/ResourceBits";
import { EmptyState, ErrorState, SkeletonBlock, SkeletonRows } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_BG, STATUS_TEXT } from "../../components/statusClasses";
import { TimeText } from "../../components/TimeText";
import { namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState, type UrlState } from "../../lib/params";
import { PROBLEM_STATUSES, STATUS_LABEL, STATUS_ORDER, isProblem, statusRank } from "../../lib/status";
import { RANGES, formatClock, parseTime } from "../../lib/time";
import { mergeTrouble, type Trouble } from "../../lib/trouble";
import { useTimeline } from "../../lib/useTimeline";

// ---------- 클러스터 활동 ----------

const ActivityChart = memo(function ActivityChart({ data, from, to }: { data: TimelineResponse; from: number; to: number }) {
  const span = to - from;
  const { items, maxE, maxC } = useMemo(() => {
    let e = 4;
    let c = 4;
    for (const b of data.buckets) {
      e = Math.max(e, b.events);
      c = Math.max(c, b.changes);
    }
    const w = (data.bucketSeconds * 1000) / span;
    return {
      maxE: e,
      maxC: c,
      items: data.buckets.map((b) => ({ b, x: ((parseTime(b.t) ?? 0) - from) / span, w })).filter((it) => it.x + it.w > 0 && it.x < 1),
    };
  }, [data, from, span]);

  // 위로는 이벤트, 아래로는 리소스 변화 — 둘이 같이 솟는 구간이 "무슨 일이 있었던" 때다.
  return (
    <svg viewBox="0 0 1000 100" preserveAspectRatio="none" className="h-full w-full" role="img" aria-label="시간대별 이벤트 수와 리소스 변화 수">
      <line x1="0" x2="1000" y1="50" y2="50" stroke="var(--line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      {items.map(({ b, x, w }) => {
        const px = x * 1000 + 0.8;
        const pw = Math.max(1.2, w * 1000 - 1.6);
        const eh = (b.events / maxE) * 46;
        const wh = (b.warnings / maxE) * 46;
        const ch = (b.changes / maxC) * 46;
        return (
          <g key={b.t}>
            {b.events > 0 ? <rect x={px} y={49 - eh} width={pw} height={eh} fill="var(--ink-3)" opacity="0.55" /> : null}
            {b.warnings > 0 ? <rect x={px} y={49 - wh} width={pw} height={wh} fill="var(--st-degraded)" /> : null}
            {b.changes > 0 ? <rect x={px} y={51} width={pw} height={ch} fill="var(--accent)" opacity="0.8" /> : null}
          </g>
        );
      })}
    </svg>
  );
});

function Stat({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className={`tnum text-xl font-semibold ${tone ?? "text-ink"}`}>{value.toLocaleString("ko-KR")}</span>
      <span className="truncate text-xs text-ink-3">{label}</span>
    </div>
  );
}

function ActivityStrip() {
  const [url] = useUrlState();
  const { win, timeline, now } = useTimeline();
  const totals = useMemo(() => {
    const t = { warnings: 0, events: 0, changes: 0, bad: 0 };
    for (const b of timeline.data?.buckets ?? []) {
      t.warnings += b.warnings;
      t.events += b.events;
      t.changes += b.changes;
      t.bad += b.bad;
    }
    return t;
  }, [timeline.data]);
  const rangeLabel = RANGES.find((r) => r.key === url.range)?.label ?? "";

  return (
    <section aria-labelledby="activity-title" className="rounded-lg border border-line bg-surface">
      <div className="flex items-baseline gap-2 px-4 pt-3">
        <h2 id="activity-title" className="text-base font-semibold">
          클러스터 활동
        </h2>
        <span className="tnum text-xs text-ink-3">
          {url.namespace ? `${namespaceLabel(url.namespace)} · ` : ""}
          {formatClock(win.from, now)} ~ {win.anchoredToNow && url.atMs === null ? "지금" : formatClock(win.to, now)} ({rangeLabel} 범위)
        </span>
      </div>
      {timeline.isError && !timeline.data ? (
        <ErrorState compact error={timeline.error} onRetry={() => void timeline.refetch()} />
      ) : (
        <div className="flex items-stretch gap-6 px-4 pt-2 pb-3">
          <div className="grid shrink-0 grid-cols-2 content-center gap-x-6 gap-y-2">
            {timeline.data ? (
              <>
                <Stat label="경고 이벤트" value={totals.warnings} tone={totals.warnings > 0 ? "text-st-degraded" : undefined} />
                <Stat label="나빠진 리소스" value={totals.bad} tone={totals.bad > 0 ? "text-st-error" : undefined} />
                <Stat label="전체 이벤트" value={totals.events} />
                <Stat label="리소스 변화" value={totals.changes} />
              </>
            ) : (
              Array.from({ length: 4 }, (_, i) => <SkeletonBlock key={i} className="h-10 w-24" />)
            )}
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="h-[84px]">{timeline.data ? <ActivityChart data={timeline.data} from={win.from} to={win.to} /> : <SkeletonBlock className="h-full w-full" />}</div>
            <div className="flex items-center gap-4 text-2xs text-ink-3">
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-2 w-2 bg-ink-3 opacity-60" aria-hidden />위: 이벤트
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-2 w-2 bg-st-degraded" aria-hidden />그중 경고
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-2 w-2 bg-accent opacity-80" aria-hidden />아래: 리소스 변화
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

// ---------- 네임스페이스 상태 ----------

const NS_GRID = "grid grid-cols-[92px_minmax(120px,1.4fr)_minmax(90px,1fr)_minmax(150px,1.2fr)_56px_72px] items-center gap-3 px-4";

function sortNamespaces(items: readonly NamespaceSummary[]): NamespaceSummary[] {
  return [...items].sort(
    (a, b) =>
      statusRank(a.worst) - statusRank(b.worst) ||
      PROBLEM_STATUSES.reduce((n, s) => n + b.byStatus[s], 0) - PROBLEM_STATUSES.reduce((n, s) => n + a.byStatus[s], 0) ||
      b.warnings - a.warnings ||
      a.namespace.localeCompare(b.namespace),
  );
}

const NamespaceRow = memo(function NamespaceRow({ item, search }: { item: NamespaceSummary; search: string }) {
  const problems: Status[] = STATUS_ORDER.filter((s) => s !== "healthy" && s !== "unknown" && item.byStatus[s] > 0);
  return (
    <Link
      to={{ pathname: "/explore", search }}
      className={`${NS_GRID} h-10 border-t border-line hover:bg-raised focus-visible:relative`}
      aria-label={`${namespaceLabel(item.namespace)} 탐색기로 열기. 상태 ${STATUS_LABEL[item.worst]}, 리소스 ${item.total}개, 최근 1시간 경고 ${item.warnings}건`}
    >
      <span className={`flex items-center gap-1.5 text-xs font-medium ${STATUS_TEXT[item.worst]}`}>
        <StatusIcon status={item.worst} decorative />
        {STATUS_LABEL[item.worst]}
      </span>
      <span className="truncate font-mono text-sm text-ink" title={namespaceLabel(item.namespace)}>
        {namespaceLabel(item.namespace)}
      </span>
      <span className="flex h-2 overflow-hidden rounded-full bg-sunken" aria-hidden>
        {STATUS_ORDER.map((s) =>
          item.byStatus[s] > 0 ? <span key={s} className={`${STATUS_BG[s]} ${s === "unknown" ? "opacity-35" : ""}`} style={{ flexGrow: item.byStatus[s], minWidth: isProblem(s) ? 4 : 0 }} /> : null,
        )}
      </span>
      <span className="flex min-w-0 items-center gap-2.5 overflow-hidden">
        {problems.length === 0 ? (
          <span className="text-xs text-ink-3">문제 없음</span>
        ) : (
          problems.map((s) => (
            <span key={s} className={`tnum inline-flex shrink-0 items-center gap-1 text-xs font-medium ${STATUS_TEXT[s]}`} title={`${STATUS_LABEL[s]} ${item.byStatus[s]}개`}>
              <StatusIcon status={s} size={12} decorative />
              {STATUS_LABEL[s]} {item.byStatus[s]}
            </span>
          ))
        )}
      </span>
      <span className="tnum text-right text-xs text-ink-2">{item.total}</span>
      <span className={`tnum inline-flex items-center justify-end gap-1 text-right text-xs ${item.warnings > 0 ? "font-medium text-st-degraded" : "text-ink-3"}`}>
        {item.warnings > 0 ? <WarnIcon width={12} height={12} /> : null}
        {item.warnings}
      </span>
    </Link>
  );
});

function NamespaceTable() {
  const [url] = useUrlState();
  const q = useQuery(namespacesQuery(url.at));
  const items = useMemo(() => sortNamespaces(q.data?.items ?? []), [q.data]);
  const totals = useMemo(() => {
    let total = 0;
    let bad = 0;
    for (const it of items) {
      total += it.total;
      bad += it.byStatus.error + it.byStatus.degraded + it.byStatus.pending;
    }
    return { total, bad };
  }, [items]);

  return (
    <section aria-labelledby="ns-title" className="flex min-h-0 min-w-0 flex-col rounded-lg border border-line bg-surface">
      <div className="flex items-baseline gap-2 px-4 pt-3 pb-2">
        <h2 id="ns-title" className="text-base font-semibold">
          네임스페이스 상태
        </h2>
        {q.data ? (
          <span className="tnum text-xs text-ink-3">
            {items.length}개 · 리소스 {totals.total.toLocaleString("ko-KR")}개 · 문제 {totals.bad}개
          </span>
        ) : null}
      </div>
      <div className={`${NS_GRID} h-7 text-2xs text-ink-3`} aria-hidden>
        <span>가장 나쁜 상태</span>
        <span>네임스페이스</span>
        <span>상태 분포</span>
        <span>문제 리소스</span>
        <span className="text-right">리소스</span>
        <span className="text-right">경고 (1시간)</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {q.isPending ? (
          <SkeletonRows rows={10} height={40} />
        ) : q.isError && !q.data ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState title="이 시점에 수집된 리소스가 없습니다" hint="에이전트가 아직 데이터를 보내지 않았거나, 수집 시작 전의 시점입니다." />
        ) : (
          items.map((it) => (
            <NamespaceRow key={it.namespace} item={it} search={carrySearch(url, { namespace: namespaceParam(it.namespace) })} />
          ))
        )}
      </div>
    </section>
  );
}

// ---------- 최근 문제 ----------

function troubleSearch(url: UrlState, t: Trouble): string {
  return carrySearch(url, {
    namespace: namespaceParam(t.resource.namespace),
    uid: t.resource.uid,
    tab: t.type === "event" ? "events" : "changes",
  });
}

const TroubleRow = memo(function TroubleRow({ item, search }: { item: Trouble; search: string }) {
  return (
    <Link to={{ pathname: "/explore", search }} className="grid grid-cols-[68px_minmax(0,1fr)] gap-x-3 border-t border-line px-4 py-2 hover:bg-raised focus-visible:relative">
      <TimeText iso={item.iso} stacked />
      <span className="flex min-w-0 flex-col gap-0.5">
        <ResourceName resource={item.resource} showNamespace />
        {item.type === "event" ? (
          <span className="flex min-w-0 items-center gap-1.5 text-xs">
            <span className="inline-flex shrink-0 items-center gap-1 font-medium text-st-degraded">
              <WarnIcon width={12} height={12} />
              {item.event.reason}
            </span>
            {item.event.count > 1 ? <span className="tnum shrink-0 rounded bg-raised px-1 text-2xs text-ink-2">×{item.event.count}</span> : null}
            <span className="truncate text-ink-2" title={item.event.message}>
              {item.event.message}
            </span>
          </span>
        ) : (
          <StatusTransition prev={item.change.prevStatus} status={item.change.status} reason={item.change.reason} />
        )}
      </span>
    </Link>
  );
});

function RecentTrouble() {
  const [url] = useUrlState();
  const events = useInfiniteQuery(eventsQuery({ namespace: url.namespace, at: url.at, severity: "WARN" }));
  const changes = useInfiniteQuery(changesQuery({ namespace: url.namespace, at: url.at, onlyStatus: true }));
  const firstEvents = events.data?.pages[0]?.items;
  const firstChanges = changes.data?.pages[0]?.items;
  const items = useMemo(() => mergeTrouble(firstEvents ?? [], firstChanges ?? [], 60), [firstEvents, firstChanges]);
  const pending = events.isPending || changes.isPending;
  const error = events.error ?? changes.error;

  return (
    <section aria-labelledby="trouble-title" className="flex min-h-0 min-w-0 flex-col rounded-lg border border-line bg-surface">
      <div className="flex items-baseline gap-2 px-4 pt-3 pb-2">
        <h2 id="trouble-title" className="text-base font-semibold">
          최근 문제
        </h2>
        <span className="text-xs text-ink-3">경고 이벤트와 오류·저하·대기로 바뀐 리소스{url.namespace ? ` · ${namespaceLabel(url.namespace)}` : ""}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {pending ? (
          <SkeletonRows rows={8} height={52} />
        ) : error && items.length === 0 ? (
          <ErrorState
            error={error}
            onRetry={() => {
              void events.refetch();
              void changes.refetch();
            }}
          />
        ) : items.length === 0 ? (
          <EmptyState title="최근에 생긴 문제가 없습니다" hint="경고 이벤트도, 나쁜 상태로 바뀐 리소스도 없습니다." />
        ) : (
          items.map((it) => <TroubleRow key={it.key} item={it} search={troubleSearch(url, it)} />)
        )}
      </div>
    </section>
  );
}

export default function OverviewPage() {
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-4">
      <h1 className="sr-only">개요</h1>
      <ActivityStrip />
      <div className="grid min-h-[420px] flex-1 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <NamespaceTable />
        <RecentTrouble />
      </div>
    </div>
  );
}
