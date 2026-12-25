import { useDeferredValue, useMemo, useState } from "react";
import { Link, Navigate, Outlet, useLocation, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { kindResourcesQuery, problemsQuery, resourceDetailQuery } from "../../api/queries";
import type { Kind } from "../../api/types";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { PageHead } from "../../components/PageHead";
import { KindGlyph } from "../../components/KindGlyph";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_TEXT } from "../../components/statusClasses";
import { explainReason } from "../../lib/problems";
import { useCluster } from "../../lib/cluster";
import { recentInspected } from "../../lib/recentInspect";
import { formatFull, formatRelative } from "../../lib/time";
import { useRefTime } from "../../lib/useRefTime";
import { STATUS_LABEL, isCompleted, isProblem } from "../../lib/status";
import { kindLabel, namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { RESOURCE_GROUPS, groupOfKind, isClusterScoped } from "../../lib/resourceTable";

/** 한 번에 그리는 수. 더 있으면 이름으로 찾게 한다. */
const MAX = 200;

/**
 * 고른 리소스가 있으면 정보, 로그, YAML 을 전체 너비로 본다.
 * 없으면 찾기가 먼저인 고르기 화면: 큰 찾기 칸과 종류. 찾는 말이 없으면 문제 있는 것과 최근 본 것.
 */
export default function Workspace() {
  const { uid = "" } = useParams();
  const [url, update] = useUrlState();
  const [sp] = useSearchParams();
  const [q, setQ] = useState("");
  const typed = useDeferredValue(q.trim());
  const opened = useQuery({ ...resourceDetailQuery(uid, url.at), enabled: uid !== "" }).data?.resource;
  // 고른 종류가 없으면 열어 둔 리소스의 종류를 따라간다. 둘 다 없으면 모든 종류에서 찾는다.
  const own = opened && groupOfKind(opened.kind) ? opened.kind : null;
  const kind: Kind | null = url.kinds[0] ?? own ?? null;
  // 열어 둔 리소스를 모를 때 목록을 먼저 읽지 않는다.
  const ready = url.kinds.length > 0 || uid === "" || opened !== undefined;
  const query = useQuery({ ...kindResourcesQuery(kind ?? "Pod", kind && isClusterScoped(kind) ? null : url.namespace, url.at), enabled: ready && uid === "" && kind !== null });
  // 모든 종류에서 이름으로: 서버가 거른다
  const anyKind = useQuery({
    queryKey: ["inspectFind", url.namespace, url.at, typed] as const,
    queryFn: ({ signal }) => api.resources({ q: typed, namespace: url.namespace ?? undefined, at: url.at ?? undefined, limit: MAX }, signal),
    enabled: uid === "" && kind === null && typed !== "",
    staleTime: 10_000,
  });
  const items = kind === null ? anyKind.data?.items : query.data?.items;
  const found = useMemo(() => {
    const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
    // 끝난 Job 의 Pod 는 실행 중인 것 뒤에 둔다 (정렬은 안정적이라 나머지 순서는 그대로다).
    return (items ?? [])
      .filter((r) => words.every((w) => `${r.namespace}/${r.name}`.toLowerCase().includes(w)))
      .sort((a, b) => Number(isCompleted(a.status, a.reason)) - Number(isCompleted(b.status, b.reason)));
  }, [items, typed]);

  const view = sp.get("view");
  const search = (() => {
    const next = new URLSearchParams(carrySearch(url, { kinds: url.kinds }));
    if (view) next.set("view", view); // 보던 탭(로그, YAML)을 그대로 연다
    return next.toString();
  })();

  if (uid) {
    return (
      <div className="h-full min-h-0 min-w-0 bg-surface">
        <Outlet />
      </div>
    );
  }
  const active = kind === null ? anyKind : query;
  const listing = kind !== null || typed !== "";
  // 문제 있는 것을 위로 (안정 정렬이라 나머지 순서는 그대로)
  const shown = [...found].sort((a, b) => Number(isProblem(b.status) && !isCompleted(b.status, b.reason)) - Number(isProblem(a.status) && !isCompleted(a.status, a.reason)));
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHead title="자세히 보기" note="리소스 하나를 넓게: 정보, 로그, YAML, 터미널, 기록" />
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 sm:p-6">
        <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
          <select
            aria-label="종류"
            value={kind ?? ""}
            onChange={(e) => update({ kinds: e.target.value ? [e.target.value as Kind] : [] }, { replace: true })}
            className="h-11 rounded-lg border border-line-strong sm:w-44 bg-surface px-3 text-sm font-semibold text-ink"
          >
            <option value="">종류: 모두</option>
            {RESOURCE_GROUPS.map((g) => (
              <optgroup key={g.key} label={g.label}>
                {g.kinds.map((k) => (
                  <option key={k} value={k}>
                    {kindLabel(k)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <input
            type="search"
            aria-label="리소스 찾기"
            placeholder="이름이나 네임스페이스로 찾기"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            autoFocus
            className="h-11 rounded-lg border border-line-strong bg-surface px-4 text-base sm:max-w-2xl sm:flex-1 text-ink placeholder:text-ink-3"
          />
        </div>
        {listing ? (
          <div className="shrink-0 overflow-hidden rounded-lg border border-line bg-surface">
            {active.isError && !items ? <ErrorState error={active.error} onRetry={() => void active.refetch()} /> : null}
            {active.isPending ? <SkeletonRows rows={8} /> : null}
            {items && shown.length === 0 ? <EmptyState title={kind ? `맞는 ${kindLabel(kind)}이(가) 없습니다` : "맞는 리소스가 없습니다"} hint="찾는 말이나 네임스페이스를 바꿔 보세요." /> : null}
            <ul>
              {shown.slice(0, MAX).map((r) => (
                <li key={r.uid} className="border-b border-line last:border-b-0">
                  <Link to={{ pathname: `/inspect/${encodeURIComponent(r.uid)}`, search }} className="flex min-h-11 items-center gap-2.5 px-4 py-2 hover:bg-raised focus-visible:outline-offset-[-2px]">
                    <StatusIcon status={r.status} reason={r.reason} />
                    {kind === null ? <KindGlyph kind={r.kind} size={15} className="shrink-0 text-ink-3" /> : null}
                    <span className="min-w-0 flex-1 text-sm font-semibold break-all text-ink">{r.name}</span>
                    {kind === null ? <span className="shrink-0 text-xs text-ink-3">{r.kind}</span> : null}
                    {isClusterScoped(r.kind) ? null : (
                      <span className="shrink-0 text-xs text-ink-3">
                        {namespaceLabel(r.namespace)}
                        {isCompleted(r.status, r.reason) ? " · 실행 끝남" : ""}
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
            {shown.length > MAX ? <p className="px-4 py-3 text-sm text-ink-3">{shown.length - MAX}개가 더 있습니다. 이름으로 찾아 보세요.</p> : null}
          </div>
        ) : (
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Problems search={search} />
            <Recent search={search} />
          </div>
        )}
      </div>
    </div>
  );
}

/** "3분 전" 처럼 상대 시간만 */
function Ago({ ms }: { ms: number }) {
  const ref = useRefTime();
  return Number.isFinite(ms) ? <time title={formatFull(ms)}>{formatRelative(ms, ref)}</time> : null;
}

const TH = "px-3 sm:px-4 py-2 text-left text-xs font-semibold text-ink-3";

/** 지금 문제 있는 것 (끝난 Job 의 Pod 는 빼고), 최근에 나빠진 것부터 */
function Problems({ search }: { search: string }) {
  const [url] = useUrlState();
  const query = useQuery(problemsQuery(url.namespace, url.at));
  const items = (query.data?.items ?? []).filter((r) => !isCompleted(r.status, r.reason)).sort((a, b) => b.observedAt.localeCompare(a.observedAt));
  return (
    <section aria-label="문제 있는 것" className="flex min-w-0 flex-col gap-3">
      <h2 className="text-base font-bold text-ink">{query.data ? `문제 있는 것 ${items.length}` : "문제 있는 것"}</h2>
      {query.isPending ? <SkeletonRows rows={4} /> : null}
      {query.isError && !query.data ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : null}
      {query.data && items.length === 0 ? <p className="text-sm text-ink-3">지금 문제 있는 리소스가 없습니다.</p> : null}
      {items.length > 0 ? (
        <table className="w-full table-fixed border-separate border-spacing-0 overflow-hidden rounded-lg border border-line bg-surface text-sm">
          <colgroup>
            <col />
            <col className="w-[34%] sm:w-[38%]" />
            <col className="w-20 sm:w-24" />
          </colgroup>
          <thead className="bg-raised">
            <tr>
              <th className={TH}>리소스</th>
              <th className={TH}>상태</th>
              <th className={TH}>때</th>
            </tr>
          </thead>
          <tbody>
            {items.slice(0, 10).map((r) => (
              <tr key={r.uid} className="hover:bg-raised">
                <td className="border-t border-line px-3 py-2.5 sm:px-4">
                  <Link to={{ pathname: `/inspect/${encodeURIComponent(r.uid)}`, search }} className="flex min-w-0 items-center gap-2" title={`${r.kind} ${r.namespace}/${r.name}`}>
                    <KindGlyph kind={r.kind} size={15} className="shrink-0 text-ink-3" />
                    <span className="flex min-w-0 flex-col sm:flex-row sm:items-center sm:gap-2">
                      <span className="font-bold break-all text-ink sm:truncate">{r.name}</span>
                      {r.namespace ? <span className="text-xs text-ink-3 sm:shrink-0">{namespaceLabel(r.namespace)}</span> : null}
                    </span>
                  </Link>
                </td>
                <td className="border-t border-line px-3 py-2.5 sm:px-4">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className={`inline-flex items-center gap-1.5 text-sm font-semibold ${STATUS_TEXT[r.status]}`}>
                      <StatusIcon status={r.status} size={15} decorative />
                      {STATUS_LABEL[r.status]}
                    </span>
                    {r.reason ? (
                      <span className="text-xs break-words text-ink-2" title={r.reason}>
                        {explainReason(r.reason) ?? r.reason}
                      </span>
                    ) : null}
                  </div>
                </td>
                <td className="border-t border-line px-3 py-2.5 sm:px-4 text-xs text-ink-3">
                  <Ago ms={Date.parse(r.observedAt)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {items.length > 10 ? (
        <Link to={{ pathname: "/resources", search: carrySearch(url, { statuses: ["error", "degraded"] }) }} className="text-sm font-semibold text-link hover:underline">
          {`문제 ${items.length}개 모두 보기`}
        </Link>
      ) : null}
    </section>
  );
}

/** 이 브라우저에서 최근 연 것 */
function Recent({ search }: { search: string }) {
  const cluster = useCluster();
  const items = recentInspected(cluster);
  return (
    <section aria-label="최근 본 것" className="flex min-w-0 flex-col gap-3">
      <h2 className="text-base font-bold text-ink">최근 본 것</h2>
      {items.length === 0 ? <p className="rounded-lg border border-line bg-surface px-4 py-3 text-sm text-ink-3">아직 연 리소스가 없습니다. 찾기 칸이나 문제 목록에서 고르면 여기 남습니다.</p> : null}
      <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface empty:hidden">
        {items.map((r) => (
          <li key={r.uid}>
            <Link to={{ pathname: `/inspect/${encodeURIComponent(r.uid)}`, search }} className="flex min-h-11 min-w-0 items-center gap-2 px-4 text-sm hover:bg-raised focus-visible:outline-offset-[-2px]">
              <KindGlyph kind={r.kind} size={15} className="shrink-0 text-ink-3" />
              <span className="truncate font-bold text-ink">{r.namespace ? `${r.namespace}/${r.name}` : r.name}</span>
              <span className="shrink-0 text-xs text-ink-3">{r.kind}</span>
              <span className="ml-auto shrink-0 text-xs text-ink-3">
                <Ago ms={r.at} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 예전 로그 주소. Pod 를 고르면 로그가 열린다. */
export function LogsRedirect() {
  const { search } = useLocation();
  const sp = new URLSearchParams(search);
  sp.set("kind", "Pod");
  sp.set("view", "logs");
  return <Navigate to={{ pathname: "/inspect", search: sp.toString() }} replace />;
}
