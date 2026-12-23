import { useQuery } from "@tanstack/react-query";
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

function Count({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: string;
}) {
  return (
    <div className="flex flex-col rounded-md bg-raised px-3 py-2">
      <span className="text-xs text-ink-2">{label}</span>
      <span className={`tnum text-lg font-bold ${tone}`}>{value}</span>
    </div>
  );
}

function Card({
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
    <section
      aria-label={`클러스터 ${entry.id}`}
      className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4"
    >
      <header className="flex items-center gap-2">
        <Dot live={st.live} />
        <h2 className="truncate text-base font-bold text-ink">{entry.id}</h2>
        {entry.local ? (
          <span className="rounded-full bg-accent-soft px-2 py-px text-xs font-bold text-accent">
            이 클러스터
          </span>
        ) : null}
        {viewing ? (
          <span className="rounded-full bg-raised px-2 py-px text-xs font-bold text-ink-2">
            보는 중
          </span>
        ) : null}
        <span className="ml-auto text-xs text-ink-3">
          {entry.local ? "" : st.text}
        </span>
      </header>
      {q.isPending ? (
        <SkeletonRows />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : t ? (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Count label="리소스" value={t.total} tone="text-ink" />
            <Count label="정상" value={t.healthy} tone="text-st-healthy" />
            <Count
              label="주의"
              value={t.degraded}
              tone={t.degraded ? "text-st-degraded" : "text-ink-3"}
            />
            <Count
              label="오류"
              value={t.error}
              tone={t.error ? "text-st-error" : "text-ink-3"}
            />
          </div>
          <p className="text-sm text-ink-2">
            {`경고가 있는 리소스 ${t.warnings}개 · `}
            {newest === null
              ? "수집된 데이터 없음"
              : `마지막 변화 ${formatRelative(newest, now)}`}
          </p>
          {t.worst.length > 0 ? (
            <ul className="flex flex-col gap-1 text-sm">
              {t.worst.map((n) => (
                <li key={n.namespace}>
                  <button
                    type="button"
                    onClick={() =>
                      open(`?namespace=${encodeURIComponent(n.namespace)}`)
                    }
                    className="flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-raised"
                  >
                    <span className="truncate font-semibold text-ink">
                      {n.namespace}
                    </span>
                    <span className="tnum ml-auto text-xs text-ink-2">{`오류 ${n.byStatus.error ?? 0} · 주의 ${n.byStatus.degraded ?? 0}`}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-st-healthy">
              문제 있는 네임스페이스가 없습니다.
            </p>
          )}
        </>
      ) : null}
      <button
        type="button"
        onClick={() => open()}
        disabled={viewing}
        className="mt-auto h-8 self-start rounded-md border border-line-strong px-3 text-sm font-semibold text-ink hover:bg-raised disabled:opacity-40"
      >
        {viewing ? "지금 보는 클러스터" : "이 클러스터 보기"}
      </button>
    </section>
  );
}

/** 클러스터 한눈에: 고른 클러스터(주소의 ids)를 카드로 나란히 본다. 다른 클러스터는 최고 관리자만. */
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
  if (list.isError)
    return (
      <ErrorState error={list.error} onRetry={() => void list.refetch()} />
    );
  if (
    (root && list.isPending) ||
    meta.isPending ||
    (loggedIn && access.isPending)
  )
    return <SkeletonRows />;
  const own =
    list.data?.items.find((c) => c.local)?.id ??
    (viewing ? "" : (meta.data?.clusterId ?? ""));
  const items: ClusterEntry[] =
    list.data?.items ?? (own ? [{ id: own, local: true }] : []);
  const ids = pickedIds(
    params.get("ids"),
    items.map((c) => c.id),
  );
  const shown = items.filter((c) => ids.includes(c.id));
  const current = viewing || own;
  return (
    <div className="flex flex-col gap-4 p-4 sm:p-6">
      <div>
        <h1 className="display text-2xl">클러스터 한눈에</h1>
        <p className="mt-1 text-sm text-ink-2">
          {shown.length > 1
            ? `${shown.length}개 클러스터를 나란히 봅니다. `
            : ""}
          카드를 누르면 그 클러스터로 바꿉니다. 상단 클러스터 메뉴에서 여러 개를
          골라 함께 볼 수 있습니다.
        </p>
        {!root ? (
          <p className="mt-1 text-sm text-ink-3">
            다른 클러스터는 최고 관리자가 봅니다.
          </p>
        ) : null}
      </div>
      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
        {shown.map((c) => (
          <Card key={c.id} entry={c} own={own} viewing={c.id === current} />
        ))}
      </div>
    </div>
  );
}
