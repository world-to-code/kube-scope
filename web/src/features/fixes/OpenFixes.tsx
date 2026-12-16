import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { fixesQuery, meQuery } from "../../api/queries";
import { useCluster } from "../../lib/cluster";
import { CLUSTER_NAMESPACE_PARAM } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";

// 사람이 정해야 하는 상태 (PR 을 올릴지, PR 을 병합할지)
const WAITING = new Set(["ready", "pr_open", "file_changed"]);

/** 개요 맨 위의 한 줄: 진행 중인 챗봇 수정안. 지금을 볼 때, 로그인했을 때, 이 KubeScope 의 클러스터일 때만. 없으면 그리지 않는다. */
export function OpenFixes() {
  const [url] = useUrlState();
  const signedIn = Boolean(useQuery(meQuery()).data?.user);
  const cluster = useCluster();
  const namespace = url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM ? url.namespace : "";
  const on = signedIn && cluster === "" && url.at === null;
  const items = useQuery({ ...fixesQuery(true, namespace), enabled: on }).data?.items ?? [];
  if (!on || items.length === 0) return null;
  const waiting = items.filter((f) => WAITING.has(f.state)).length;
  return (
    <section aria-label="진행 중인 수정안" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-l-4 border-line border-l-accent bg-surface px-4 py-3 text-sm">
      <span className="font-bold text-ink">{`진행 중인 수정안 ${items.length}개`}</span>
      {waiting > 0 ? <span className="rounded bg-st-degraded-soft px-2 py-0.5 text-xs font-bold text-st-degraded">{`사람을 기다림 ${waiting}`}</span> : null}
      <span className="min-w-0 flex-1 truncate text-ink-2">{items.map((f) => `${f.title || f.id.slice(0, 8)} (${f.label || f.state})`).join(" · ")}</span>
      <Link to={{ pathname: "/fixes", search: namespace ? `?namespace=${encodeURIComponent(namespace)}` : "" }} className="font-semibold text-accent hover:underline">
        수정안 보기
      </Link>
    </section>
  );
}
