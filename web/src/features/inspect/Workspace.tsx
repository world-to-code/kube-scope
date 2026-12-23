import { useMemo, useState } from "react";
import { Link, Navigate, Outlet, useLocation, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { kindResourcesQuery, resourceDetailQuery } from "../../api/queries";
import type { Kind } from "../../api/types";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { isCompleted, isProblem } from "../../lib/status";
import { kindLabel, namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { RESOURCE_GROUPS, groupOfKind, isClusterScoped } from "../../lib/resourceTable";

/** 한 번에 그리는 수. 더 있으면 이름으로 찾게 한다. */
const MAX = 200;

/**
 * 고른 리소스가 있으면 정보, 로그, YAML 을 전체 너비로 본다.
 * 없으면 찾기가 먼저인 고르기 화면: 큰 찾기 칸, 종류, 문제 있는 것이 위로.
 */
export default function Workspace() {
  const { uid = "" } = useParams();
  const [url, update] = useUrlState();
  const [sp] = useSearchParams();
  const [q, setQ] = useState("");
  const opened = useQuery({ ...resourceDetailQuery(uid, url.at), enabled: uid !== "" }).data?.resource;
  // 고른 종류가 없으면 열어 둔 리소스의 종류를 따라간다: Deployment 를 열면 Deployment 목록이 나온다.
  const own = opened && groupOfKind(opened.kind) ? opened.kind : null;
  const kind: Kind = url.kinds[0] ?? own ?? "Pod";
  // 열어 둔 리소스를 모를 때 Pod 를 먼저 읽지 않는다.
  const ready = url.kinds.length > 0 || uid === "" || opened !== undefined;
  const query = useQuery({ ...kindResourcesQuery(kind, isClusterScoped(kind) ? null : url.namespace, url.at), enabled: ready && uid === "" });
  const items = query.data?.items;
  const found = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    // 끝난 Job 의 Pod 는 실행 중인 것 뒤에 둔다 (정렬은 안정적이라 나머지 순서는 그대로다).
    return (items ?? [])
      .filter((r) => words.every((w) => `${r.namespace}/${r.name}`.toLowerCase().includes(w)))
      .sort((a, b) => Number(isCompleted(a.status, a.reason)) - Number(isCompleted(b.status, b.reason)));
  }, [items, q]);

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
  // 문제 있는 것을 위로 (안정 정렬이라 나머지 순서는 그대로)
  const shown = [...found].sort((a, b) => Number(isProblem(b.status) && !isCompleted(b.status, b.reason)) - Number(isProblem(a.status) && !isCompleted(a.status, a.reason)));
  return (
    <div className="h-full min-h-0 overflow-y-auto bg-surface">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-8 sm:px-6">
        <div>
          <h1 className="text-xl font-bold text-ink">자세히 볼 리소스 찾기</h1>
          <p className="mt-1 text-sm text-ink-2">정보, 로그, YAML 을 넓게 보고 바로 고칠 수 있습니다.</p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="search"
            aria-label="리소스 찾기"
            placeholder="이름이나 네임스페이스로 찾기"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            autoFocus
            className="h-11 flex-1 rounded-lg border border-line-strong bg-surface px-4 text-base text-ink placeholder:text-ink-3"
          />
          <select
            aria-label="종류"
            value={kind}
            onChange={(e) => update({ kinds: [e.target.value as Kind] }, { replace: true })}
            className="h-11 rounded-lg border border-line-strong bg-surface px-3 text-sm font-semibold text-ink"
          >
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
        </div>
        <div className="overflow-hidden rounded-lg border border-line">
          {query.isError && !items ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : null}
          {query.isPending ? <SkeletonRows rows={8} /> : null}
          {items && shown.length === 0 ? <EmptyState title={`맞는 ${kindLabel(kind)}이(가) 없습니다`} hint="찾는 말이나 네임스페이스를 바꿔 보세요." /> : null}
          <ul>
            {shown.slice(0, MAX).map((r) => (
              <li key={r.uid} className="border-b border-line last:border-b-0">
                <Link to={{ pathname: `/inspect/${encodeURIComponent(r.uid)}`, search }} className="flex min-h-11 items-center gap-2.5 px-4 py-2 hover:bg-raised focus-visible:outline-offset-[-2px]">
                  <StatusIcon status={r.status} reason={r.reason} />
                  <span className="min-w-0 flex-1 text-sm font-semibold break-all text-ink">{r.name}</span>
                  {isClusterScoped(kind) ? null : (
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
      </div>
    </div>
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
