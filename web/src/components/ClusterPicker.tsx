import { useQuery } from "@tanstack/react-query";
import { accessMeQuery, clustersQuery, meQuery } from "../api/queries";
import { useCluster } from "../lib/cluster";
import { switchCluster } from "../lib/switchCluster";

/**
 * 볼 클러스터를 고른다. 다른 클러스터를 등록했을 때 최고 관리자에게만 보인다
 * (권한에 아직 클러스터가 없어서 다른 사람은 이 KubeScope 의 클러스터만 본다).
 */
export function ClusterPicker() {
  const me = useQuery(meQuery());
  const access = useQuery({ ...accessMeQuery(), enabled: Boolean(me.data?.user) });
  const root = Boolean(me.data?.user) && access.data?.root === true;
  const list = useQuery({ ...clustersQuery(), enabled: root });
  const cluster = useCluster();
  const items = list.data?.items ?? [];
  if (!root || (items.length < 2 && cluster === "")) return null;
  const local = items.find((c) => c.local)?.id ?? "";
  const value = cluster || local;
  return (
    <label className="flex min-w-0 items-center gap-2 text-sm text-ink-2">
      <span className="shrink-0">클러스터</span>
      <select
        value={value}
        onChange={(e) => switchCluster(e.target.value === local ? "" : e.target.value)}
        className={`h-9 max-w-[220px] min-w-[140px] rounded-md border px-2.5 text-base font-semibold hover:border-ink-3 ${
          cluster ? "border-accent bg-accent-soft text-accent" : "border-line-strong bg-surface text-ink"
        }`}
      >
        {items.map((c) => (
          <option key={c.id} value={c.id}>
            {c.local ? `${c.id} (이 클러스터)` : c.id}
          </option>
        ))}
        {cluster && !items.some((c) => c.id === cluster) ? <option value={cluster}>{cluster}</option> : null}
      </select>
    </label>
  );
}
