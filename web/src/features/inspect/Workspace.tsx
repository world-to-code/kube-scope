import { useMemo, useState } from "react";
import { Link, Navigate, Outlet, useLocation, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { kindResourcesQuery, resourceDetailQuery } from "../../api/queries";
import type { Kind } from "../../api/types";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { isCompleted } from "../../lib/status";
import { kindLabel, namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { RESOURCE_GROUPS, groupOfKind, isClusterScoped } from "../../lib/resourceTable";

/** 한 번에 그리는 수. 더 있으면 이름으로 찾게 한다. */
const MAX = 200;

/** 왼쪽에서 리소스를 고르고 오른쪽에서 정보, 로그, YAML 을 본다. 좁은 화면에서는 목록이나 내용 하나만 보인다. */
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
  const query = useQuery({ ...kindResourcesQuery(kind, isClusterScoped(kind) ? null : url.namespace, url.at), enabled: ready });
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

  return (
    <div className="flex h-full min-h-0 bg-surface">
      <aside aria-label="리소스 고르기" className={`min-h-0 w-full shrink-0 flex-col border-r border-line lg:flex lg:w-80 ${uid ? "hidden" : "flex"}`}>
        <div className="flex shrink-0 flex-col gap-2 border-b border-line px-3 py-3">
          <select
            aria-label="종류"
            value={kind}
            onChange={(e) => update({ kinds: [e.target.value as Kind] }, { replace: true })}
            className="h-9 rounded-md border border-line-strong bg-surface px-2 text-sm font-semibold text-ink"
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
          <input
            type="search"
            aria-label="리소스 찾기"
            placeholder="이름이나 네임스페이스로 찾기"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="h-9 rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3"
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {query.isError && !items ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : null}
          {query.isPending ? <SkeletonRows rows={8} /> : null}
          {items && found.length === 0 ? <EmptyState title={`맞는 ${kindLabel(kind)}이(가) 없습니다`} hint="찾는 말이나 네임스페이스를 바꿔 보세요." /> : null}
          <ul>
            {found.slice(0, MAX).map((r) => (
              <li key={r.uid} className="border-b border-line">
                <Link
                  to={{ pathname: `/inspect/${encodeURIComponent(r.uid)}`, search }}
                  aria-current={r.uid === uid ? "page" : undefined}
                  className={`flex min-h-11 items-center gap-2.5 px-3 py-2 focus-visible:outline-offset-[-2px] ${r.uid === uid ? "bg-accent-soft" : "hover:bg-raised"}`}
                >
                  <StatusIcon status={r.status} reason={r.reason} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold break-all text-ink">{r.name}</span>
                    {isClusterScoped(kind) ? null : (
                      <span className="block text-xs text-ink-3">
                        {namespaceLabel(r.namespace)}
                        {isCompleted(r.status, r.reason) ? " · 실행 끝남" : ""}
                      </span>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {found.length > MAX ? <p className="px-3 py-3 text-sm text-ink-3">{found.length - MAX}개가 더 있습니다. 이름으로 찾아 보세요.</p> : null}
        </div>
      </aside>
      <div className={`min-h-0 min-w-0 flex-1 lg:block ${uid ? "block" : "hidden"}`}>
        {uid ? <Outlet /> : <EmptyState title="리소스를 고르세요" hint="정보, 로그, YAML을 넓게 보고 바로 고칠 수 있습니다." />}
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
