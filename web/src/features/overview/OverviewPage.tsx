import { memo, useCallback, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  changesQuery,
  eventsQuery,
  kindCountsQuery,
  metaQuery,
  namespacesQuery,
  problemContextQuery,
  problemsQuery,
} from "../../api/queries";
import type {
  Kind,
  KubeEvent,
  NamespaceSummary,
  Status,
} from "../../api/types";
import { CloseIcon, ReplayIcon, WarnIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { ResourceName, StatusTransition } from "../../components/ResourceBits";
import {
  EmptyState,
  ErrorState,
  SkeletonBlock,
  SkeletonRows,
} from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import {
  STATUS_BG,
  STATUS_SOFT_BG,
  STATUS_TEXT,
} from "../../components/statusClasses";
import { TimeText } from "../../components/TimeText";
import { useRefTime } from "../../lib/useRefTime";
import {
  CLUSTER_NAMESPACE_PARAM,
  namespaceLabel,
  namespaceParam,
} from "../../lib/kinds";
import { groupOfKind } from "../../lib/resourceTable";
import { carrySearch, useUrlState, type UrlState } from "../../lib/params";
import {
  explainReason,
  groupProblems,
  latestEventFor,
  sinceIsKnown,
  summarize,
  type ProblemGroup,
} from "../../lib/problems";
import { canReplay, replaySearch } from "../../lib/replay";
import {
  PROBLEM_STATUSES,
  STATUS_LABEL,
  STATUS_ORDER,
  isProblem,
  statusRank,
  worstStatus,
} from "../../lib/status";
import {
  RANGES,
  formatDuration,
  formatFull,
  formatHm,
  formatSpan,
  formatTick,
  parseTime,
  toIso,
} from "../../lib/time";
import {
  groupTrouble,
  mergeTrouble,
  type Trouble,
  type TroubleGroup,
} from "../../lib/trouble";
import { dismiss, loadDismissed, saveDismissed } from "../../lib/dismissed";
import { useTimeline } from "../../lib/useTimeline";
import {
  groupSize,
  niceMax,
  warnBars,
  warningTakeaway,
} from "../../lib/warnings";
import { ProblemChain } from "./ProblemChain";
import { SharedProblems } from "./SharedProblems";

const section = "min-w-0 rounded-xl border border-line bg-surface";
const openBtn =
  "inline-flex h-9 shrink-0 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold whitespace-nowrap text-ink group-hover:border-accent group-hover:bg-accent group-hover:text-accent-ink";

// ---------- 지금 무엇이 잘못됐나 ----------

const STATUS_BAR: Record<Status, string> = {
  error: "bg-st-error",
  degraded: "bg-st-degraded",
  pending: "bg-st-pending",
  terminating: "bg-st-terminating",
  healthy: "bg-st-healthy",
  unknown: "bg-st-unknown",
};

const ProblemRow = memo(function ProblemRow({
  group,
  event,
  search,
  refTime,
  oldest,
  namespace,
  at,
}: {
  group: ProblemGroup;
  event: KubeEvent | null;
  search: string;
  refTime: number;
  oldest: number | null;
  namespace: string | null;
  at: string | null;
}) {
  const first = group.reasons[0];
  const words = first ? explainReason(first.reason) : null;
  const what = summarize(group);
  // 문제가 시작된 때가 6시간 안이면 그 조금 전부터, 아니면 최근 1시간을 재연한다 (끝은 보고 있는 시각).
  const replay = useMemo(() => {
    if (!canReplay(group.root.kind)) return null;
    const recent =
      group.since !== null && refTime - group.since < 6 * 3_600_000;
    const atMs = parseTime(at);
    const from =
      recent && group.since !== null
        ? toIso(group.since - 5 * 60_000)
        : atMs !== null
          ? toIso(atMs - 3_600_000)
          : null;
    return {
      pathname: `/replay/${encodeURIComponent(group.root.uid)}`,
      search: replaySearch({ namespace, from, to: at }),
    };
    // refTime 은 10초마다 움직인다. "6시간 안인가" 만 쓰므로 링크는 그대로다.
  }, [group.root.kind, group.root.uid, group.since, refTime, namespace, at]);
  const [chain, setChain] = useState(false);
  const chainable = group.since !== null && sinceIsKnown(group.since, oldest);
  return (
    <li className="border-t border-line first:border-t-0">
      <div className="flex flex-col md:flex-row md:items-stretch">
        <Link
          to={{ pathname: "/explore", search }}
          className={`group relative grid min-w-0 flex-1 grid-cols-1 items-center md:grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-2 py-4 pl-7 hover:bg-raised focus-visible:relative ${replay ? "pr-3" : "pr-5"}`}
        >
          <span
            className={`absolute top-3 bottom-3 left-2.5 w-1.5 rounded-full ${STATUS_BAR[group.worst]}`}
            aria-hidden
          />
          <span className="flex min-w-0 flex-col gap-1.5">
            <span className="flex min-w-0 items-center gap-2.5">
              <KindBadge kind={group.root.kind} />
              <span
                className="truncate text-lg font-bold text-ink"
                title={group.root.name}
              >
                {group.root.name}
              </span>
              <span className="shrink-0 text-sm text-ink-3">
                {namespaceLabel(group.root.namespace)}
              </span>
            </span>
            <span
              className={`flex min-w-0 items-baseline gap-2 text-base font-semibold ${STATUS_TEXT[group.worst]}`}
            >
              <StatusIcon
                status={group.worst}
                size={16}
                decorative
                className="translate-y-0.5"
              />
              <span className="min-w-0">
                {words ?? what}
                {words ? (
                  <span className="ml-2 font-medium text-ink-2">{what}</span>
                ) : null}
              </span>
            </span>
            {event ? (
              <span className="flex min-w-0 items-baseline gap-2 text-sm text-ink-2">
                <span className="shrink-0 text-ink-3">최근 경고</span>
                <span className="line-clamp-2 min-w-0" title={event.message}>
                  {event.message}
                </span>
              </span>
            ) : null}
          </span>
          <span className="flex shrink-0 items-center gap-5">
            {group.since === null ? null : sinceIsKnown(group.since, oldest) ? (
              <span
                className="flex flex-col items-start md:items-end"
                title={`${formatFull(group.since)}부터 문제가 이어지고 있습니다`}
              >
                <span className="tnum text-lg font-bold text-ink">
                  {formatDuration(refTime - group.since)}
                </span>
                <span className="tnum text-xs text-ink-3">
                  {formatHm(group.since, refTime)}부터
                </span>
              </span>
            ) : (
              <span
                className="flex flex-col items-start md:items-end"
                title={`수집을 시작한 ${formatFull(group.since)}에 이미 이 상태였습니다. 실제로 언제 시작됐는지는 알 수 없습니다.`}
              >
                <span className="text-lg font-bold text-ink">
                  수집 시작 전부터
                </span>
                <span className="tnum text-xs text-ink-3">
                  {formatDuration(refTime - group.since).replace(/째$/, "")}{" "}
                  넘게 이어짐
                </span>
              </span>
            )}
            <span className={`${openBtn} max-md:hidden`}>탐색기에서 열기</span>
          </span>
        </Link>
        {replay ? (
          <Link
            to={replay}
            aria-label={`${group.root.name} 재연`}
            title={`${group.root.name} 에 일어난 일을 순서대로 다시 봅니다`}
            className="mb-4 ml-7 inline-flex h-9 shrink-0 items-center gap-1.5 self-start rounded-md md:mr-5 md:mb-0 md:ml-0 md:self-center border border-line-strong bg-surface px-3 text-sm font-bold whitespace-nowrap text-ink hover:border-accent hover:bg-accent hover:text-accent-ink"
          >
            <ReplayIcon width={15} height={15} />
            재연
          </Link>
        ) : null}
        {chainable ? (
          <button
            type="button"
            aria-expanded={chain}
            aria-label={`${group.root.name} 앞뒤 보기`}
            title="문제가 시작되기 전후에 이 워크로드와 이어진 일을 시간 순서로 봅니다"
            onClick={() => setChain(!chain)}
            className={`mb-4 ml-7 inline-flex h-9 shrink-0 items-center self-start rounded-md border px-3 text-sm font-bold whitespace-nowrap md:mr-5 md:mb-0 md:ml-0 md:self-center ${
              chain
                ? "border-accent bg-accent-soft text-accent"
                : "border-line-strong bg-surface text-ink hover:border-accent"
            }`}
          >
            앞뒤 보기
          </button>
        ) : null}
      </div>
      {chain ? <ProblemChain group={group} refTime={refTime} /> : null}
    </li>
  );
});

const SHOWN_GROUPS = 12;

function Problems() {
  const [url] = useUrlState();
  const refTime = useRefTime();
  const q = useQuery(problemsQuery(url.namespace, url.at));
  const meta = useQuery(metaQuery(url.at));
  const oldest = parseTime(meta.data?.oldest);
  const events = useInfiniteQuery(
    eventsQuery({ namespace: url.namespace, at: url.at, severity: "WARN" }),
  );
  const warnEvents = events.data?.pages[0]?.items;
  const [showAll, setShowAll] = useState(false);

  const starts = useQuery(problemContextQuery(url.namespace, url.at)).data
    ?.since;
  const groups = useMemo(
    () =>
      q.data
        ? groupProblems(q.data.items, new Map(q.data.ancestors), starts ?? {})
        : [],
    [q.data, starts],
  );
  const namespaces = useMemo(
    () =>
      new Set(groups.map((g) => g.root.namespace).filter((ns) => ns !== ""))
        .size,
    [groups],
  );
  const scope = url.namespace ? `${namespaceLabel(url.namespace)}에 ` : "";
  const when = url.atMs === null ? "지금" : "이 시점에";
  const shown = showAll ? groups : groups.slice(0, SHOWN_GROUPS);

  if (q.isPending) {
    return (
      <section aria-busy="true" className="flex flex-col gap-4">
        <SkeletonBlock className="h-11 w-[420px] max-w-full" />
        <div className={section}>
          <SkeletonRows rows={3} height={84} />
        </div>
      </section>
    );
  }
  if (q.isError && !q.data) {
    return (
      <section className={section}>
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </section>
    );
  }

  if (groups.length === 0) {
    return (
      <section
        aria-labelledby="headline"
        className="flex items-center gap-4 py-2"
      >
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-st-healthy-soft text-st-healthy">
          <StatusIcon status="healthy" size={30} decorative />
        </span>
        <div className="min-w-0">
          <h2 id="headline" className="display text-3xl text-balance">
            {url.namespace
              ? `${namespaceLabel(url.namespace)}의 모든 리소스가 정상입니다`
              : "모든 리소스가 정상입니다"}
          </h2>
          <p className="mt-1 text-base text-ink-2">
            {url.atMs === null
              ? "오류, 저하, 대기 상태인 리소스가 하나도 없습니다."
              : "이 시점에는 오류, 저하, 대기 상태인 리소스가 없었습니다."}
          </p>
        </div>
      </section>
    );
  }

  const worst = groups[0]?.worst ?? "degraded";
  return (
    <section aria-labelledby="headline" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-x-5 gap-y-2">
        <h2 id="headline" className="display text-3xl">
          {when} {scope}
          <span className={STATUS_TEXT[worst]}>
            문제 {groups.length.toLocaleString("ko-KR")}건
          </span>
          {!url.namespace && namespaces > 1
            ? `, ${namespaces}개 네임스페이스`
            : ""}
        </h2>
        <p className="pb-1 text-base text-ink-2">
          같은 워크로드에 속한 리소스는 한 건으로 묶었습니다. 리소스로는{" "}
          {q.data.total.toLocaleString("ko-KR")}개입니다.
        </p>
        <Link
          to={{
            pathname: "/explore",
            search: carrySearch(url, { problemsOnly: true }),
          }}
          className="mb-0.5 ml-auto inline-flex h-9 items-center rounded-md px-3 text-sm font-bold text-accent hover:bg-accent-soft"
        >
          그래프에서 문제만 보기
        </Link>
      </div>
      <SharedProblems refTime={refTime} oldest={oldest} />
      <ul className={`${section} overflow-hidden`}>
        {shown.map((g) => (
          <ProblemRow
            key={g.key}
            group={g}
            namespace={url.namespace}
            at={url.at}
            event={warnEvents ? latestEventFor(g, warnEvents) : null}
            refTime={refTime}
            oldest={oldest}
            search={carrySearch(url, {
              namespace: url.namespace ?? namespaceParam(g.root.namespace),
              uid: g.focusUid,
              tab: "graph",
            })}
          />
        ))}
      </ul>
      {groups.length > SHOWN_GROUPS ? (
        <button
          type="button"
          onClick={() => setShowAll(!showAll)}
          className="h-9 self-start rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised"
        >
          {showAll
            ? "위의 12건만 보기"
            : `나머지 ${groups.length - SHOWN_GROUPS}건 더 보기`}
        </button>
      ) : null}
    </section>
  );
}

// ---------- 경고 이벤트 추이 ----------

const CHART_H = 132;

function WarningChart() {
  const [url] = useUrlState();
  const { win, timeline, now } = useTimeline();
  const [hover, setHover] = useState<number | null>(null);
  const rangeLabel = RANGES.find((r) => r.key === url.range)?.label ?? "";

  const bars = useMemo(() => {
    const d = timeline.data;
    return d
      ? warnBars(
          d.buckets,
          d.bucketSeconds,
          groupSize(d.buckets.length, d.bucketSeconds),
        )
      : [];
  }, [timeline.data]);
  const max = useMemo(
    () => niceMax(bars.reduce((m, b) => Math.max(m, b.warnings), 0)),
    [bars],
  );
  const barSeconds = bars[0] ? (bars[0].end - bars[0].start) / 1000 : 0;
  const span = win.to - win.from;
  const hovered = hover === null ? null : (bars[hover] ?? null);
  const ticks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <section
      aria-labelledby="warn-title"
      className={`${section} flex flex-col px-5 py-4`}
    >
      <h2 id="warn-title" className="display text-lg">
        {barSeconds > 0
          ? `${formatSpan(barSeconds)}마다 발생한 경고 이벤트`
          : "경고 이벤트 추이"}
      </h2>
      {timeline.isError && !timeline.data ? (
        <ErrorState
          compact
          error={timeline.error}
          onRetry={() => void timeline.refetch()}
        />
      ) : !timeline.data ? (
        <SkeletonBlock className="mt-3 h-[180px] w-full" />
      ) : (
        <>
          <p className="mt-0.5 text-base text-ink-2">
            {warningTakeaway(bars, rangeLabel, now)}
          </p>
          <div className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
            <div
              className="tnum relative w-9 text-right text-2xs text-ink-3"
              style={{ height: CHART_H }}
              aria-hidden
            >
              <span className="absolute top-0 right-0 -translate-y-1/2">
                {max}건
              </span>
              <span className="absolute top-1/2 right-0 -translate-y-1/2">
                {max / 2}
              </span>
              <span className="absolute right-0 bottom-0 translate-y-1/2">
                0
              </span>
            </div>
            <div
              className="relative border-b border-line-strong"
              style={{ height: CHART_H }}
              role="img"
              aria-label={warningTakeaway(bars, rangeLabel, now)}
              onPointerLeave={() => setHover(null)}
            >
              <span
                className="absolute inset-x-0 top-0 border-t border-dashed border-line"
                aria-hidden
              />
              <span
                className="absolute inset-x-0 top-1/2 border-t border-dashed border-line"
                aria-hidden
              />
              <div className="absolute inset-0 flex items-end">
                {bars.map((b, i) => (
                  <div
                    key={b.start}
                    className="flex h-full min-w-0 flex-1 items-end px-px"
                    onPointerEnter={() => setHover(i)}
                  >
                    <div
                      className={`w-full rounded-t-[2px] ${hover === i ? "bg-ink" : "bg-st-degraded"}`}
                      style={{
                        height:
                          b.warnings > 0
                            ? `${Math.max(3, (b.warnings / max) * 100)}%`
                            : hover === i
                              ? 2
                              : 0,
                      }}
                    />
                  </div>
                ))}
              </div>
              {hovered !== null && hover !== null ? (
                <div
                  className={`tnum pointer-events-none absolute bottom-full z-10 mb-1 rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-sm whitespace-nowrap shadow-pop ${hover > bars.length / 2 ? "right-0" : "left-0"}`}
                >
                  <span className="font-bold">
                    {formatHm(hovered.start, now)} ~{" "}
                    {formatHm(hovered.end, now)}
                  </span>
                  <span className="ml-2 text-ink-2">
                    경고 {hovered.warnings}건
                  </span>
                </div>
              ) : null}
            </div>
            <span />
            <div
              className="tnum relative mt-1.5 h-4 text-2xs text-ink-3"
              aria-hidden
            >
              {ticks.map((f, i) => (
                <span
                  key={f}
                  className={`absolute top-0 whitespace-nowrap ${i === 0 ? "" : i === ticks.length - 1 ? "-translate-x-full" : "-translate-x-1/2"}`}
                  style={{ left: `${f * 100}%` }}
                >
                  {i === ticks.length - 1 &&
                  win.anchoredToNow &&
                  url.atMs === null
                    ? "지금"
                    : formatTick(win.from + span * f, span)}
                </span>
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

// ---------- 네임스페이스 상태 ----------

const NS_GRID =
  "grid grid-cols-[84px_minmax(120px,1.4fr)_minmax(56px,0.7fr)_minmax(150px,1.3fr)_52px_84px] items-center gap-3 px-5";

function sortNamespaces(
  items: readonly NamespaceSummary[],
): NamespaceSummary[] {
  return [...items].sort(
    (a, b) =>
      statusRank(a.worst) - statusRank(b.worst) ||
      PROBLEM_STATUSES.reduce((n, s) => n + b.byStatus[s], 0) -
        PROBLEM_STATUSES.reduce((n, s) => n + a.byStatus[s], 0) ||
      b.warnings - a.warnings ||
      a.namespace.localeCompare(b.namespace),
  );
}

const NamespaceRow = memo(function NamespaceRow({
  item,
  search,
}: {
  item: NamespaceSummary;
  search: string;
}) {
  const problems: Status[] = STATUS_ORDER.filter(
    (s) => s !== "healthy" && s !== "unknown" && item.byStatus[s] > 0,
  );
  const quiet = !isProblem(item.worst);
  return (
    <Link
      to={{ pathname: "/explore", search }}
      className={`${NS_GRID} h-11 border-t border-line hover:bg-raised focus-visible:relative`}
      aria-label={`${namespaceLabel(item.namespace)} 탐색기로 열기. 상태 ${STATUS_LABEL[item.worst]}, 리소스 ${item.total}개, 최근 1시간 경고 ${item.warnings}건`}
    >
      <span
        className={`flex items-center gap-2 text-sm font-semibold ${STATUS_TEXT[item.worst]}`}
      >
        <StatusIcon status={item.worst} decorative />
        {STATUS_LABEL[item.worst]}
      </span>
      <span
        className={`truncate text-base ${quiet ? "font-medium text-ink-2" : "font-bold text-ink"}`}
        title={namespaceLabel(item.namespace)}
      >
        {namespaceLabel(item.namespace)}
      </span>
      <span
        className="flex h-2.5 overflow-hidden rounded-full bg-sunken"
        aria-hidden
      >
        {STATUS_ORDER.map((s) =>
          item.byStatus[s] > 0 ? (
            <span
              key={s}
              className={`${STATUS_BG[s]} ${s === "unknown" ? "opacity-35" : s === "healthy" ? "opacity-70" : ""}`}
              style={{
                flexGrow: item.byStatus[s],
                minWidth: isProblem(s) ? 6 : 0,
              }}
            />
          ) : null,
        )}
      </span>
      <span className="flex min-w-0 items-center gap-3 overflow-hidden">
        {problems.length === 0 ? (
          <span className="text-sm text-ink-3">문제 없음</span>
        ) : (
          problems.map((s) => (
            <span
              key={s}
              className={`tnum inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold ${STATUS_TEXT[s]}`}
              title={`${STATUS_LABEL[s]} ${item.byStatus[s]}개`}
            >
              <StatusIcon status={s} size={14} decorative />
              {STATUS_LABEL[s]} {item.byStatus[s]}
            </span>
          ))
        )}
      </span>
      <span className="tnum text-right text-sm text-ink-2">{item.total}</span>
      <span
        className={`tnum inline-flex items-center justify-end gap-1.5 text-right text-sm ${item.warnings > 0 ? "font-bold text-st-degraded" : "text-ink-3"}`}
      >
        {item.warnings > 0 ? <WarnIcon width={14} height={14} /> : null}
        {item.warnings}
      </span>
    </Link>
  );
});

/** Node, PV, Namespace. 네임스페이스 안에 있지 않으므로 목록과 개수에 넣지 않고 아래에 따로 둔다. */
function ClusterResources({ item }: { item: NamespaceSummary }) {
  const [url] = useUrlState();
  const counts = useQuery(kindCountsQuery(CLUSTER_SCOPES, url.at));
  const total = new Map(counts.data ?? []);
  const problems = PROBLEM_STATUSES.reduce((n, s) => n + item.byStatus[s], 0);
  const link = "font-bold text-accent underline-offset-2 hover:underline";
  const label = (name: string, n: number | undefined) =>
    n === undefined ? name : `${name} ${n.toLocaleString("ko-KR")}개`;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line-strong px-5 py-3 text-sm">
      <span className="text-ink-2">네임스페이스에 속하지 않는 리소스</span>
      <Link
        className={link}
        to={{
          pathname: "/resources/cluster",
          search: carrySearch(url, { kinds: ["Node"] }),
        }}
      >
        {label("Node", total.get("Node")?.total)}
      </Link>
      <Link
        className={link}
        to={{
          pathname: "/resources/storage",
          search: carrySearch(url, { kinds: ["PersistentVolume"] }),
        }}
      >
        {label("PV", total.get("PersistentVolume")?.total)}
      </Link>
      {OPTIONAL_CLUSTER_KINDS.filter((k) => (total.get(k)?.total ?? 0) > 0).map(
        (k) => (
          <Link
            key={k}
            className={link}
            to={{
              pathname: `/resources/${groupOfKind(k)?.key ?? "cluster"}`,
              search: carrySearch(url, { kinds: [k] }),
            }}
          >
            {label(k, total.get(k)?.total)}
          </Link>
        ),
      )}
      <span
        className={
          problems > 0 ? `font-bold ${STATUS_TEXT[item.worst]}` : "text-ink-3"
        }
      >
        {problems > 0 ? `문제 ${problems}개` : "문제 없음"}
      </span>
      {item.warnings > 0 ? (
        <Link
          className="ml-auto inline-flex items-center gap-1.5 font-semibold text-st-degraded underline-offset-2 hover:underline"
          title="최근 1시간. Kyverno 정책처럼 네임스페이스가 없는 대상에 남은 이벤트도 들어 있습니다"
          to={{
            pathname: "/explore",
            search: carrySearch(url, {
              namespace: CLUSTER_NAMESPACE_PARAM,
              tab: "events",
            }),
          }}
        >
          <WarnIcon width={14} height={14} />
          네임스페이스 없는 경고 {item.warnings}건
        </Link>
      ) : null}
    </div>
  );
}

const OPTIONAL_CLUSTER_KINDS: readonly Kind[] = [
  "Namespace",
  "StorageClass",
  "VolumeAttachment",
  "PriorityClass",
  "IngressClass",
  "GatewayClass",
];
const CLUSTER_SCOPES: Parameters<typeof kindCountsQuery>[0] = [
  {
    kinds: ["Node", "PersistentVolume", ...OPTIONAL_CLUSTER_KINDS],
    namespace: null,
  },
];

function NamespaceTable() {
  const [url] = useUrlState();
  const q = useQuery(namespacesQuery(url.at));
  const all = useMemo(
    () =>
      sortNamespaces((q.data?.items ?? []).filter((it) => it.namespace !== "")),
    [q.data],
  );
  const cluster = q.data?.items.find((it) => it.namespace === "");
  const [showOthers, setShowOthers] = useState(false);
  // 네임스페이스를 골랐으면 그 줄만 보여 주고 나머지는 접어 둔다 (다른 곳으로 옮겨 가는 용도로만 남긴다)
  const selected = url.namespace;
  const items = useMemo(
    () =>
      selected && !showOthers
        ? all.filter((it) => namespaceParam(it.namespace) === selected)
        : all,
    [all, selected, showOthers],
  );
  const others = all.length - items.length;
  const total = useMemo(
    () => items.reduce((n, it) => n + it.total, 0),
    [items],
  );

  return (
    <section aria-labelledby="ns-title" className={`${section} flex flex-col`}>
      <div className="flex flex-wrap items-baseline gap-x-3 px-5 pt-4 pb-2">
        <h2 id="ns-title" className="display text-lg">
          네임스페이스
        </h2>
        {q.data ? (
          <span className="tnum text-sm text-ink-2">
            {selected && !showOthers
              ? selected === CLUSTER_NAMESPACE_PARAM
                ? "네임스페이스에 속하지 않는 리소스만 보는 중입니다."
                : `${namespaceLabel(selected)}만 보는 중, 리소스 ${total.toLocaleString("ko-KR")}개.`
              : `${items.length}개, 리소스 ${total.toLocaleString("ko-KR")}개. 문제가 있는 곳이 위에 옵니다.`}
          </span>
        ) : null}
        {selected &&
        q.data &&
        (all.length > 1 ||
          (selected === CLUSTER_NAMESPACE_PARAM && all.length > 0)) ? (
          <button
            type="button"
            className="ml-auto text-sm font-semibold text-accent underline-offset-2 hover:underline"
            aria-expanded={showOthers}
            onClick={() => setShowOthers((v) => !v)}
          >
            {showOthers
              ? "고른 네임스페이스만 보기"
              : `다른 네임스페이스 ${others}개 펼치기`}
          </button>
        ) : null}
      </div>
      <div
        className={`${NS_GRID} h-8 text-xs font-medium text-ink-3`}
        aria-hidden
      >
        <span>상태</span>
        <span>네임스페이스</span>
        <span>상태 분포</span>
        <span>문제 리소스</span>
        <span className="text-right">리소스</span>
        <span className="text-right">경고 (1시간)</span>
      </div>
      <div>
        {q.isPending ? (
          <SkeletonRows rows={10} height={44} />
        ) : q.isError && !q.data ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : items.length === 0 ? (
          selected === CLUSTER_NAMESPACE_PARAM && cluster ? null : (
            <EmptyState
              title="이 시점에 수집된 리소스가 없습니다"
              hint="에이전트가 아직 데이터를 보내지 않았거나, 수집 시작 전의 시점입니다."
            />
          )
        ) : (
          items.map((it) => (
            <NamespaceRow
              key={it.namespace}
              item={it}
              search={carrySearch(url, {
                namespace: namespaceParam(it.namespace),
              })}
            />
          ))
        )}
      </div>
      {cluster &&
      (!selected || selected === CLUSTER_NAMESPACE_PARAM || showOthers) ? (
        <ClusterResources item={cluster} />
      ) : null}
    </section>
  );
}

// ---------- 최근에 일어난 일 ----------

function troubleSearch(url: UrlState, t: Trouble): string {
  return carrySearch(url, {
    namespace: namespaceParam(t.resource.namespace),
    uid: t.resource.uid,
    tab: t.type === "event" ? "events" : "changes",
  });
}

/** 그 리소스가 보는 시점에 어떤가. undefined = 아직 모른다 (문제 목록을 받는 중이거나 못 받았다). */
type Outcome = { still: Status } | "cleared" | undefined;

function OutcomeBadge({ outcome, past }: { outcome: Outcome; past: boolean }) {
  if (outcome === undefined) return null;
  const when = past ? "이 시점에는" : "지금은";
  if (outcome === "cleared") {
    return (
      <span
        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-st-healthy-soft px-2 py-0.5 text-xs font-semibold text-st-healthy"
        title="이 리소스는 문제 상태가 아닙니다: 정상으로 돌아왔거나 더 이상 없습니다 (교체·삭제)."
      >
        <StatusIcon status="healthy" size={13} decorative />
        {when} 문제 없음
      </span>
    );
  }
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold ${STATUS_SOFT_BG[outcome.still]} ${STATUS_TEXT[outcome.still]}`}
      title="이 리소스는 아직 문제 상태입니다."
    >
      <StatusIcon status={outcome.still} size={13} decorative />
      {when}도 {STATUS_LABEL[outcome.still]}
    </span>
  );
}

const TroubleRow = memo(function TroubleRow({
  item,
  search,
  outcome,
  past,
  onDismiss,
}: {
  item: Trouble;
  search: string;
  outcome: Outcome;
  past: boolean;
  onDismiss: (keys: readonly string[]) => void;
}) {
  return (
    <div className="group relative border-t border-line">
      <button
        type="button"
        onClick={() => onDismiss([item.key])}
        aria-label={`${item.resource.name} 항목 숨기기 (기록은 지워지지 않습니다)`}
        title="확인했습니다 — 이 화면에서 숨기기. 기록은 변화 기록·이벤트에 그대로 남습니다."
        className="absolute top-2 right-2 z-10 inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-3 hover:bg-line hover:text-ink focus-visible:opacity-100"
      >
        <CloseIcon width={15} height={15} />
      </button>
      <Link
        to={{ pathname: "/explore", search }}
        className={`grid grid-cols-[var(--time-col)_minmax(0,1fr)] gap-x-3 py-2.5 pr-11 pl-5 hover:bg-raised focus-visible:relative ${outcome === "cleared" ? "opacity-70 hover:opacity-100" : ""}`}
      >
        <TimeText iso={item.iso} stacked />
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <ResourceName resource={item.resource} showNamespace />
            <OutcomeBadge outcome={outcome} past={past} />
          </span>
          {item.type === "event" ? (
            <span className="min-w-0 text-sm text-ink-2">
              <span className="mr-1.5 inline-flex items-center gap-1 font-semibold text-st-degraded">
                <WarnIcon width={14} height={14} />
                {item.event.reason}
                {item.event.count > 1 ? (
                  <span className="tnum font-medium">{item.event.count}회</span>
                ) : null}
              </span>
              <span className="line-clamp-2" title={item.event.message}>
                {item.event.message}
              </span>
            </span>
          ) : (
            <StatusTransition
              prev={item.change.prevStatus}
              status={item.change.status}
              reason={item.change.reason}
            />
          )}
        </span>
      </Link>
    </div>
  );
});

const SHOWN_TROUBLE = 12;

/** 일어난 일의 이유. 이유가 없는 변화는 바뀐 상태를 쓴다. */
const troubleReason = (t: Trouble) =>
  t.type === "event"
    ? t.event.reason
    : t.change.reason || STATUS_LABEL[t.change.status];

/** 같은 워크로드에서 잇따라 일어난 일. 펼치면 하나씩 보인다. */
function TroubleGroupRow({
  group,
  outcome,
  past,
  onDismiss,
  children,
}: {
  group: TroubleGroup;
  outcome: Outcome;
  past: boolean;
  onDismiss: (keys: readonly string[]) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const reasons = [...new Set(group.items.map(troubleReason))];
  const { first } = group;
  return (
    <div className="relative border-t border-line">
      <button
        type="button"
        onClick={() => onDismiss(group.items.map((it) => it.key))}
        aria-label={`${group.root.name} 묶음 ${group.items.length}건 숨기기 (기록은 지워지지 않습니다)`}
        title="확인했습니다 — 이 묶음을 화면에서 숨기기. 새로 생긴 일은 다시 보입니다."
        className="absolute top-2 right-2 z-10 inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-3 hover:bg-line hover:text-ink"
      >
        <CloseIcon width={15} height={15} />
      </button>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={`grid w-full grid-cols-[var(--time-col)_minmax(0,1fr)] gap-x-3 py-2.5 pr-11 pl-5 text-left hover:bg-raised focus-visible:outline-offset-[-2px] ${outcome === "cleared" ? "opacity-70 hover:opacity-100" : ""}`}
      >
        <TimeText iso={group.latest.iso} stacked />
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <ResourceName resource={group.root} showNamespace />
            <OutcomeBadge outcome={outcome} past={past} />
          </span>
          <span
            className="truncate text-sm text-ink-2"
            title={reasons.join(", ")}
          >
            {reasons.slice(0, 3).join(", ")}
            {reasons.length > 3 ? ` 외 ${reasons.length - 3}가지` : ""}
          </span>
          <span
            className="text-sm text-ink-3"
            title="시간 순서일 뿐, 원인이라는 뜻은 아닙니다"
          >
            가장 먼저: {first.resource.kind} {troubleReason(first)}{" "}
            <TimeText iso={first.iso} />
          </span>
          <span className="text-sm font-semibold text-accent">
            {open ? "접기" : `${group.items.length}건 펼치기`}
          </span>
        </span>
      </button>
      {open ? (
        <div className="border-l-4 border-line-strong bg-sunken">
          {children}
        </div>
      ) : null}
    </div>
  );
}

function RecentTrouble() {
  const [url] = useUrlState();
  const events = useInfiniteQuery(
    eventsQuery({ namespace: url.namespace, at: url.at, severity: "WARN" }),
  );
  const changes = useInfiniteQuery(
    changesQuery({ namespace: url.namespace, at: url.at, onlyStatus: true }),
  );
  const firstEvents = events.data?.pages[0]?.items;
  const firstChanges = changes.data?.pages[0]?.items;
  const recent = useMemo(
    () => mergeTrouble(firstEvents ?? [], firstChanges ?? [], Infinity),
    [firstEvents, firstChanges],
  );
  // 확인하고 숨긴 항목 (이 브라우저에만 남는다. 기록은 지우지 않는다)
  const [dismissed, setDismissed] = useState(loadDismissed);
  const [showHidden, setShowHidden] = useState(false);
  const hiddenCount = useMemo(
    () => recent.filter((it) => it.key in dismissed).length,
    [recent, dismissed],
  );
  // 숨긴 것을 먼저 빼고 묶는다. 묶음을 숨긴 뒤 같은 워크로드에서 새로 생긴 일은 다시 보인다.
  const groups = useMemo(
    () =>
      groupTrouble(
        showHidden ? recent : recent.filter((it) => !(it.key in dismissed)),
        SHOWN_TROUBLE,
      ),
    [recent, dismissed, showHidden],
  );
  const items = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const hide = useCallback((keys: readonly string[]) => {
    setDismissed((d) => {
      const next = dismiss(d, keys);
      saveDismissed(next);
      return next;
    });
  }, []);
  const restore = () => {
    saveDismissed({});
    setDismissed({});
    setShowHidden(false);
  };
  const pending = events.isPending || changes.isPending;
  const error = events.error ?? changes.error;
  // 지금(보는 시점에) 문제 상태인 리소스. 여기 없으면 해소된 것이다.
  const problems = useQuery(problemsQuery(url.namespace, url.at));
  const stillBad = useMemo(
    () =>
      problems.data
        ? new Map(problems.data.items.map((r) => [r.uid, r.status] as const))
        : null,
    [problems.data],
  );
  const outcomeOf = (uid: string): Outcome => {
    if (!stillBad) return undefined;
    const st = stillBad.get(uid);
    return st ? { still: st } : "cleared";
  };
  const groupOutcome = (g: TroubleGroup): Outcome => {
    if (!stillBad) return undefined;
    const bad = [g.root.uid, ...g.items.map((it) => it.resource.uid)].flatMap(
      (uid) => stillBad.get(uid) ?? [],
    );
    return bad.length > 0 ? { still: worstStatus(bad) } : "cleared";
  };
  const open = stillBad
    ? groups.filter((g) => groupOutcome(g) !== "cleared").length
    : null;

  return (
    <section
      aria-labelledby="trouble-title"
      className={`${section} flex flex-col`}
    >
      <div className="px-5 pt-4 pb-3">
        <h2 id="trouble-title" className="display text-lg">
          방금 일어난 일
        </h2>
        <p className="text-sm text-ink-2">
          경고 이벤트와, 나쁜 상태로 바뀐 리소스입니다. 같은 워크로드에서 10분
          안에 잇따라 일어난 일은 하나로 묶어, 최근 것부터 {SHOWN_TROUBLE}건까지
          보여 줍니다.
          {open !== null && items.length > 0 ? (
            <span
              className={`ml-1 font-semibold ${open > 0 ? "text-st-degraded" : "text-st-healthy"}`}
              data-testid="trouble-open"
            >
              {open > 0
                ? `이 중 ${open}건은 아직 문제 상태입니다.`
                : "모두 해소됐습니다."}
            </span>
          ) : null}
        </p>
        {items.length > 0 || hiddenCount > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            {items.length > 0 && !showHidden ? (
              <button
                type="button"
                className="font-semibold text-accent underline-offset-2 hover:underline"
                onClick={() => hide(items.map((it) => it.key))}
              >
                모두 확인하고 숨기기
              </button>
            ) : null}
            {hiddenCount > 0 ? (
              <>
                <span className="text-ink-3">숨긴 항목 {hiddenCount}건</span>
                <button
                  type="button"
                  className="font-semibold text-accent underline-offset-2 hover:underline"
                  aria-pressed={showHidden}
                  onClick={() => setShowHidden((v) => !v)}
                >
                  {showHidden ? "다시 가리기" : "잠깐 보기"}
                </button>
                <button
                  type="button"
                  className="font-semibold text-accent underline-offset-2 hover:underline"
                  onClick={restore}
                >
                  숨김 모두 풀기
                </button>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
      <div>
        {pending ? (
          <SkeletonRows rows={6} height={60} />
        ) : error && items.length === 0 ? (
          <ErrorState
            error={error}
            onRetry={() => {
              void events.refetch();
              void changes.refetch();
            }}
          />
        ) : items.length === 0 ? (
          hiddenCount > 0 ? (
            <EmptyState
              title="확인하지 않은 항목이 없습니다"
              hint="숨긴 항목은 변화 기록과 이벤트 화면에 그대로 남아 있습니다."
            />
          ) : (
            <EmptyState
              title="최근에 생긴 문제가 없습니다"
              hint="경고 이벤트도, 나쁜 상태로 바뀐 리소스도 없습니다."
            />
          )
        ) : (
          groups.map((g) => {
            const row = (it: Trouble) => (
              <TroubleRow
                key={it.key}
                item={it}
                search={troubleSearch(url, it)}
                outcome={outcomeOf(it.resource.uid)}
                past={url.at !== null}
                onDismiss={hide}
              />
            );
            return g.items.length === 1 ? (
              row(g.latest)
            ) : (
              <TroubleGroupRow
                key={g.key}
                group={g}
                outcome={groupOutcome(g)}
                past={url.at !== null}
                onDismiss={hide}
              >
                {g.items.map(row)}
              </TroubleGroupRow>
            );
          })
        )}
      </div>
    </section>
  );
}

export default function OverviewPage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1560px] flex-col gap-6 px-6 pt-6 pb-8">
        <Problems />
        <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,5fr)_minmax(0,3fr)]">
          <NamespaceTable />
          <div className="flex min-w-0 flex-col gap-6">
            <WarningChart />
            <RecentTrouble />
          </div>
        </div>
      </div>
    </div>
  );
}
