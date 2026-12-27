import { CardSkeleton } from "../../components/LazyCard";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import {
  accessMeQuery,
  clusterGlanceQuery,
  clustersQuery,
  meQuery,
  metaQuery,
} from "../../api/queries";
import type { ClusterEntry } from "../../api/types";
import { Dot } from "../../components/ClusterPicker";
import { connection, pickedIds, totals } from "../../lib/clusterGlance";
import { ErrorState, SkeletonRows } from "../../components/States";
import { useCluster } from "../../lib/cluster";
import { useNow } from "../../lib/clock";
import { formatRelative, parseTime } from "../../lib/time";
import { switchCluster } from "../../lib/switchCluster";

const ROW_GRID = "grid grid-cols-1 gap-x-5 gap-y-2 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.5fr)_minmax(0,1.3fr)_9.5rem] md:items-center";

/** 리소스 막대: 정상 · 주의 · 오류를 한 막대에 */
function StatusBar({ healthy, degraded, error, total }: { healthy: number; degraded: number; error: number; total: number }) {
  const pct = (n: number) => `${total > 0 ? (n / total) * 100 : 0}%`;
  return (
    <span className="flex flex-col gap-1">
      <span className="flex h-2 overflow-hidden rounded-full bg-sunken" aria-hidden>
        <span className="bg-st-error" style={{ width: pct(error) }} />
        <span className="bg-st-degraded" style={{ width: pct(degraded) }} />
        <span className="bg-st-healthy/60" style={{ width: pct(healthy) }} />
      </span>
      <span className="tnum text-xs text-ink-2">
        {`리소스 ${total} · 정상 ${healthy}`}
        {degraded > 0 ? <span className="text-st-degraded">{` · 주의 ${degraded}`}</span> : null}
        {error > 0 ? <span className="font-semibold text-st-error">{` · 오류 ${error}`}</span> : null}
      </span>
    </span>
  );
}

/** 클러스터 한 줄: 연결 · 상태 막대 · 문제 많은 곳 · 보기 단추 */
function Row({
  entry,
  own,
  viewing,
}: {
  entry: ClusterEntry;
  own: string;
  viewing: boolean;
}) {
  const now = useNow();
  // 자기 클러스터는 빈 값으로 묻는다 (서버가 cluster 를 비우면 자기 클러스터다).
  const q = useQuery(clusterGlanceQuery(entry.id === own ? "" : entry.id));
  const st = connection(entry, now);
  const open = (search = "") =>
    switchCluster(entry.id === own ? "" : entry.id, search);
  const newest = parseTime(q.data?.meta.newest);
  const t = q.data ? totals(q.data.namespaces) : null;
  return (
    <section aria-label={`클러스터 ${entry.id}`} className={`${ROW_GRID} border-b border-line px-5 py-3 last:border-b-0`}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <Dot live={st.live} />
          <h2 className="truncate text-base font-bold text-ink">{entry.id}</h2>
          {entry.local ? <span className="rounded-full bg-accent-soft px-2 py-px text-xs font-bold text-accent">이 클러스터</span> : null}
          {viewing ? <span className="rounded-full bg-raised px-2 py-px text-xs font-bold text-ink-2">보는 중</span> : null}
        </span>
        {/* 끊긴 연결은 마지막 받은 시각과 호박색 */}
        {entry.local ? null : <span className={`text-xs ${st.live ? "text-ink-3" : "font-semibold text-st-degraded"}`}>{st.text}</span>}
      </div>
      {q.isPending ? (
        <SkeletonRows rows={1} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : t ? (
        <div className="flex min-w-0 flex-col gap-1">
          <StatusBar healthy={t.healthy} degraded={t.degraded} error={t.error} total={t.total} />
          <span className="text-xs text-ink-3">
            {`경고가 있는 리소스 ${t.warnings}개 · `}
            {newest === null ? "수집된 데이터 없음" : `마지막 변화 ${formatRelative(newest, now)}`}
          </span>
        </div>
      ) : (
        <span />
      )}
      {t ? (
        t.worst.length > 0 ? (
          <ul className="flex min-w-0 flex-col gap-0.5 text-sm">
            {t.worst.map((n) => (
              <li key={n.namespace}>
                <button
                  type="button"
                  onClick={() => open(`?namespace=${encodeURIComponent(n.namespace)}`)}
                  className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-2 rounded px-2 py-0.5 text-left hover:bg-raised"
                >
                  <span className="truncate font-semibold text-ink">{n.namespace}</span>
                  <span className="tnum ml-auto text-xs text-ink-2">{`오류 ${n.byStatus.error ?? 0} · 주의 ${n.byStatus.degraded ?? 0}`}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-st-healthy">문제 있는 네임스페이스가 없습니다.</p>
        )
      ) : (
        <span />
      )}
      <button
        type="button"
        onClick={() => open()}
        disabled={viewing}
        className="h-8 justify-self-start rounded-md border border-line-strong px-3 text-sm font-semibold whitespace-nowrap text-ink hover:bg-raised disabled:opacity-40 md:justify-self-end"
      >
        {viewing ? "지금 보는 클러스터" : "이 클러스터 보기"}
      </button>
    </section>
  );
}

/** 클러스터 한눈에: 고른 클러스터(주소의 ids)를 표 하나로 본다. 문제 많은 클러스터가 위로. 다른 클러스터는 최고 관리자만. */
export default function ClustersPage() {
  const [params] = useSearchParams();
  const me = useQuery(meQuery());
  const loggedIn = Boolean(me.data?.user);
  const access = useQuery({
    ...accessMeQuery(),
    retry: false,
    enabled: loggedIn,
  });
  const root = loggedIn && access.data?.root === true;
  const list = useQuery({ ...clustersQuery(), enabled: root });
  const meta = useQuery(metaQuery(null));
  const viewing = useCluster();
  const ownGuess = list.data?.items.find((c) => c.local)?.id ?? (viewing ? "" : (meta.data?.clusterId ?? ""));
  const pickedGuess = (list.data?.items ?? (ownGuess ? [{ id: ownGuess, local: true }] : [])).filter((c) => pickedIds(params.get("ids"), (list.data?.items ?? [{ id: ownGuess }]).map((x) => x.id)).includes(c.id));
  // 줄을 고르려고 같은 쿼리를 함께 읽는다 (줄 안의 useQuery 와 같은 키라 한 번만 부른다)
  const glances = useQueries({ queries: pickedGuess.map((c) => ({ ...clusterGlanceQuery(c.id === ownGuess ? "" : c.id) })) });
  const glanceOf = new Map(pickedGuess.map((c, i) => [c.id, glances[i]?.data] as const));
  if (list.isError)
    return (
      <ErrorState error={list.error} onRetry={() => void list.refetch()} />
    );
  if (
    (root && list.isPending) ||
    meta.isPending ||
    (loggedIn && access.isPending)
  )
    return (
      <div className="flex flex-col gap-4 p-4 sm:p-6">
        <p className="text-sm text-ink-2">나란히 볼 클러스터는 상단 클러스터 메뉴에서 고릅니다.</p>
        <CardSkeleton title="클러스터" rows={5} />
      </div>
    );
  const own =
    list.data?.items.find((c) => c.local)?.id ??
    (viewing ? "" : (meta.data?.clusterId ?? ""));
  const items: ClusterEntry[] =
    list.data?.items ?? (own ? [{ id: own, local: true }] : []);
  const ids = pickedIds(
    params.get("ids"),
    items.map((c) => c.id),
  );
  const picked = items.filter((c) => ids.includes(c.id));
  const current = viewing || own;
  // 문제 있는 클러스터가 위로 (오류 수, 그다음 주의 수). 아직 읽는 중이면 그 자리 그대로.
  const score = (c: ClusterEntry) => {
    const d = glanceOf.get(c.id);
    if (!d) return 0;
    const t = totals(d.namespaces);
    return t.error * 1000 + t.degraded;
  };
  const shown = picked.map((c) => ({ c, s: score(c) })).sort((a, b) => b.s - a.s).map((x) => x.c);
  return (
    <div className="flex flex-col gap-4 p-4 sm:p-6">
      <div>
        <p className="text-sm text-ink-2">
          {shown.length > 1
            ? `${shown.length}개 클러스터를 문제 많은 순서로 봅니다. `
            : ""}
          나란히 볼 클러스터는 상단 클러스터 메뉴에서 고릅니다.
        </p>
        {!root ? (
          <p className="mt-1 text-sm text-ink-3">
            다른 클러스터는 최고 관리자가 봅니다.
          </p>
        ) : null}
      </div>
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        <div aria-hidden className={`${ROW_GRID} hidden border-b border-line bg-raised px-5 py-2 text-xs font-semibold text-ink-3 md:grid`}>
          <span>클러스터 · 연결</span>
          <span>상태</span>
          <span>문제 많은 곳</span>
          <span />
        </div>
        {shown.map((c) => (
          <Row key={c.id} entry={c} own={own} viewing={c.id === current} />
        ))}
      </div>
    </div>
  );
}
