import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { kindResourcesQuery } from "../../api/queries";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState, withView } from "../../lib/params";
import { useLiveValues } from "../../lib/useLiveValues";

/** 한 번에 그리는 수. 더 있으면 이름으로 찾게 한다. */
const MAX = 200;

/** 로그를 볼 Pod 를 고른다. 로그는 지금 것만 읽으므로 시점과 상관없이 지금 있는 Pod 를 보여 준다. */
export default function LogsPage() {
  const [url] = useUrlState();
  const [q, setQ] = useState("");
  const live = useLiveValues();
  const query = useQuery(kindResourcesQuery("Pod", url.namespace, null));
  const items = query.data?.items;
  const found = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return (items ?? []).filter((p) => words.every((w) => `${p.namespace}/${p.name}`.toLowerCase().includes(w)));
  }, [items, q]);

  if (!live) return <EmptyState title="로그를 볼 수 없습니다" hint="로그인하고 실시간 조회를 켠 설치에서만 볼 수 있습니다." />;
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-line px-4 py-3 sm:px-6">
        <input
          type="search"
          aria-label="Pod 찾기"
          placeholder="Pod 이름이나 네임스페이스로 찾기"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="h-9 w-full rounded-md border border-line-strong bg-surface px-3 text-sm text-ink sm:w-96"
        />
        <span className="text-sm text-ink-3">고르면 로그 화면이 열립니다. 로그는 권한이 있는 Pod 만 읽을 수 있습니다.</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {query.isError && !items ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : null}
        {query.isPending ? <SkeletonRows rows={8} /> : null}
        {items && found.length === 0 ? <EmptyState title="맞는 Pod 가 없습니다" hint="찾는 말이나 네임스페이스를 바꿔 보세요." /> : null}
        <ul>
          {found.slice(0, MAX).map((p) => (
            <li key={p.uid} className="border-b border-line">
              <Link
                to={{ pathname: `/inspect/${encodeURIComponent(p.uid)}`, search: withView(carrySearch({ ...url, at: null }), "logs") }}
                className="flex min-h-11 items-center gap-3 px-4 py-2 hover:bg-raised focus-visible:outline-offset-[-2px] sm:px-6"
              >
                <StatusIcon status={p.status} />
                <span className="min-w-0 flex-1 text-sm font-semibold break-all text-ink">{p.name}</span>
                <span className="shrink-0 text-sm text-ink-3">{namespaceLabel(p.namespace)}</span>
              </Link>
            </li>
          ))}
        </ul>
        {found.length > MAX ? <p className="px-6 py-3 text-sm text-ink-3">{found.length - MAX}개가 더 있습니다. 이름으로 찾아 보세요.</p> : null}
      </div>
    </div>
  );
}
