import { memo, useMemo, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { kindCountsQuery, namespacesQuery } from "../../api/queries";
import type { Kind, NamespaceSummary, Status } from "../../api/types";
import { WarnIcon } from "../../components/icons";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_TEXT } from "../../components/statusClasses";
import { CLUSTER_NAMESPACE_PARAM, namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { groupOfKind } from "../../lib/resourceTable";
import { PROBLEM_STATUSES, STATUS_LABEL, STATUS_ORDER, isProblem, statusRank } from "../../lib/status";
import { CARD } from "./card";

const GRID = "grid grid-cols-[minmax(0,1.2fr)_minmax(0,1.4fr)_56px_64px] items-center gap-3 px-5";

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
      className={`${GRID} h-10 border-t border-line hover:bg-raised focus-visible:relative`}
      aria-label={`${namespaceLabel(item.namespace)} 관계 그래프로 열기. 상태 ${STATUS_LABEL[item.worst]}, 리소스 ${item.total}개, 최근 1시간 경고 ${item.warnings}건`}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <StatusIcon status={item.worst} size={15} decorative />
        <span className={`truncate text-sm ${isProblem(item.worst) ? "font-bold text-ink" : "text-ink-2"}`} title={namespaceLabel(item.namespace)}>
          {namespaceLabel(item.namespace)}
        </span>
      </span>
      <span className="flex min-w-0 items-center gap-3 overflow-hidden">
        {problems.map((s) => (
          <span key={s} className={`tnum shrink-0 text-sm font-semibold ${STATUS_TEXT[s]}`}>
            {STATUS_LABEL[s]} {item.byStatus[s]}
          </span>
        ))}
      </span>
      <span className="tnum text-right text-sm text-ink-2">{item.total}</span>
      <span className={`tnum text-right text-sm ${item.warnings > 0 ? "font-bold text-st-degraded" : "text-ink-3"}`}>{item.warnings}</span>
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
  const label = (name: string, n: number | undefined) => (n === undefined ? name : `${name} ${n.toLocaleString("ko-KR")}개`);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line-strong px-5 py-3 text-sm">
      <span className="text-ink-2">클러스터 공통</span>
      <Link className={link} to={{ pathname: "/resources/cluster", search: carrySearch(url, { kinds: ["Node"] }) }}>
        {label("Node", total.get("Node")?.total)}
      </Link>
      <Link className={link} to={{ pathname: "/resources/storage", search: carrySearch(url, { kinds: ["PersistentVolume"] }) }}>
        {label("PV", total.get("PersistentVolume")?.total)}
      </Link>
      {OPTIONAL_CLUSTER_KINDS.filter((k) => (total.get(k)?.total ?? 0) > 0).map((k) => (
        <Link key={k} className={link} to={{ pathname: `/resources/${groupOfKind(k)?.key ?? "cluster"}`, search: carrySearch(url, { kinds: [k] }) }}>
          {label(k, total.get(k)?.total)}
        </Link>
      ))}
      <span className={problems > 0 ? `font-bold ${STATUS_TEXT[item.worst]}` : "text-ink-3"}>{problems > 0 ? `문제 ${problems}개` : "문제 없음"}</span>
      {item.warnings > 0 ? (
        <Link
          className="ml-auto inline-flex items-center gap-1.5 font-semibold text-st-degraded underline-offset-2 hover:underline"
          title="최근 1시간. Kyverno 정책처럼 네임스페이스가 없는 대상에 남은 이벤트도 들어 있습니다"
          to={{ pathname: "/explore", search: carrySearch(url, { namespace: CLUSTER_NAMESPACE_PARAM, tab: "events" }) }}
        >
          <WarnIcon width={14} height={14} />
          네임스페이스 없는 경고 {item.warnings}건
        </Link>
      ) : null}
    </div>
  );
}

const OPTIONAL_CLUSTER_KINDS: readonly Kind[] = ["Namespace", "StorageClass", "VolumeAttachment", "PriorityClass", "IngressClass", "GatewayClass"];
const CLUSTER_SCOPES: Parameters<typeof kindCountsQuery>[0] = [{ kinds: ["Node", "PersistentVolume", ...OPTIONAL_CLUSTER_KINDS], namespace: null }];

/** 네임스페이스마다의 상태. 문제가 있는 곳만 먼저 보이고 정상인 곳은 접어 둔다. */
export function Namespaces() {
  const [url] = useUrlState();
  const q = useQuery(namespacesQuery(url.at));
  const all = useMemo(() => sortNamespaces((q.data?.items ?? []).filter((it) => it.namespace !== "")), [q.data]);
  const cluster = q.data?.items.find((it) => it.namespace === "");
  const [open, setOpen] = useState(false);
  const selected = url.namespace;
  const main = useMemo(() => {
    if (selected) return all.filter((it) => namespaceParam(it.namespace) === selected);
    const bad = all.filter((it) => isProblem(it.worst));
    return bad.length > 0 ? bad : all;
  }, [all, selected]);
  const items = open ? all : main;
  const rest = all.length - main.length;
  const total = items.reduce((n, it) => n + it.total, 0);
  return (
    <section aria-labelledby="ns-title" className={`${CARD} flex flex-col`}>
      <div className="flex flex-wrap items-baseline gap-x-3 px-5 pt-4 pb-2">
        <h2 id="ns-title" className="text-base font-bold text-ink">
          네임스페이스
        </h2>
        {q.data ? <span className="tnum text-sm text-ink-3">{`${items.length}개, 리소스 ${total.toLocaleString("ko-KR")}개`}</span> : null}
        {rest > 0 ? (
          <button type="button" className="ml-auto text-sm font-semibold text-accent hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "접기" : selected ? `다른 네임스페이스 ${rest}개` : `정상 ${rest}개 더 보기`}
          </button>
        ) : null}
      </div>
      {items.length > 0 ? (
        <div className={`${GRID} h-7 text-xs text-ink-3`} aria-hidden>
          <span>이름</span>
          <span>문제 리소스</span>
          <span className="text-right">리소스</span>
          <span className="text-right" title="최근 1시간">
            경고
          </span>
        </div>
      ) : null}
      {q.isPending ? (
        <SkeletonRows rows={5} height={40} />
      ) : q.isError && !q.data ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        selected === CLUSTER_NAMESPACE_PARAM && cluster ? null : <EmptyState title="이 시점에 수집된 리소스가 없습니다" hint="에이전트가 아직 데이터를 보내지 않았거나, 수집 시작 전의 시점입니다." />
      ) : (
        items.map((it) => <NamespaceRow key={it.namespace} item={it} search={carrySearch(url, { namespace: namespaceParam(it.namespace) })} />)
      )}
      {cluster && (!selected || selected === CLUSTER_NAMESPACE_PARAM || open) ? <ClusterResources item={cluster} /> : null}
    </section>
  );
}
