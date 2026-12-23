import { useQuery } from "@tanstack/react-query";
import { namespacesQuery, rolloutsQuery } from "../../api/queries";
import { SummaryCards, type SummaryItem } from "../../components/SummaryCards";
import { CLUSTER_NAMESPACE_PARAM, namespaceLabel } from "../../lib/kinds";
import { totals } from "../../lib/clusterGlance";
import { carrySearch, useUrlState } from "../../lib/params";

const DEPLOY_SPAN_MS = 6 * 60 * 60 * 1000;

/** 개요 첫 줄: 리소스, 문제, 최근 1시간 경고, 최근 6시간 배포. 네임스페이스를 골랐으면 그 안만 센다. */
export function Summary() {
  const [url] = useUrlState();
  const ns = useQuery(namespacesQuery(url.at));
  const deploys = useQuery(rolloutsQuery({ namespace: url.namespace, spanMs: DEPLOY_SPAN_MS, at: url.at }));
  if (!ns.data) return null;
  const picked = url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM ? url.namespace : null;
  const items = picked ? ns.data.items.filter((n) => n.namespace === picked) : ns.data.items;
  const t = totals(items);
  const problems = t.error + t.degraded;
  const warned = items.filter((n) => n.warnings > 0).length;
  const rollouts = deploys.data?.items ?? [];
  const running = rollouts.filter((r) => r.finishedAt === null).length;
  const search = carrySearch(url);
  const cards: SummaryItem[] = [
    {
      label: "리소스",
      value: String(t.total),
      detail: `정상 ${t.healthy} · 주의 ${t.degraded} · 오류 ${t.error}`,
      to: { pathname: "/resources", search },
    },
    {
      label: "문제",
      value: String(problems),
      detail: problems === 0 ? "모두 정상" : t.worst[0] ? `가장 많은 곳 ${namespaceLabel(t.worst[0].namespace)}` : undefined,
      tone: t.error > 0 ? "error" : problems > 0 ? "degraded" : "healthy",
      to: { pathname: "/resources", search: carrySearch(url, { statuses: ["error", "degraded"] }) },
    },
    {
      label: "경고 · 1시간",
      value: String(t.warnings),
      detail: t.warnings === 0 ? "없음" : `네임스페이스 ${warned}곳`,
      tone: t.warnings > 0 ? "degraded" : undefined,
    },
    {
      label: "배포 · 6시간",
      value: String(rollouts.length),
      detail: running > 0 ? `진행 중 ${running}` : rollouts.length > 0 ? "모두 끝남" : "없음",
      to: { pathname: "/rollouts", search },
    },
  ];
  return <SummaryCards label="요약" items={cards} />;
}
