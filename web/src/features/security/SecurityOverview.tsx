import { useMemo, type ReactNode } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { proposalsQuery, quarantineQuery, runtimeQuery, securityQuery } from "../../api/queries";
import { CheckIcon, ChevronRightIcon, PullRequestIcon, ShieldIcon, WarnIcon } from "../../components/icons";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { isOpenSide, policyGroups, type FlowSide, type PolicyGroup } from "../../lib/policyMap";
import { groupViolations, namespaceStandards, standardVerdict } from "../../lib/security";
import { stageOf } from "./proposalStage";
import { viewPath } from "../../lib/networkPath";

const STANDARD_TONE = { bad: "font-bold text-st-error", note: "font-semibold text-st-degraded", ok: "text-ink-3", muted: "text-ink-3" } as const;
const HOT = "bg-st-error-soft text-st-error";
const WARM = "bg-st-degraded-soft text-st-degraded";
const GRID = "grid grid-cols-[minmax(120px,1.2fr)_repeat(2,minmax(110px,1fr))_minmax(150px,1.1fr)_minmax(80px,0.7fr)] items-center gap-x-4 px-5";

function useLink() {
  const [url] = useUrlState();
  return (view: string, namespace?: string) => {
    const sp = new URLSearchParams(carrySearch(url, namespace === undefined ? {} : { namespace: namespaceParam(namespace) }));
    sp.set("view", view);
    return { pathname: viewPath(view), search: `?${sp.toString()}` };
  };
}

function Todo({ icon, tone, title, detail, view }: { icon: ReactNode; tone: string; title: string; detail: string; view: string }) {
  const link = useLink();
  return (
    <li className="border-b border-line last:border-b-0">
      <Link to={link(view)} className="group flex min-h-[60px] items-center gap-3 px-5 py-2.5 hover:bg-raised">
        <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${tone}`}>{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-bold text-ink">{title}</span>
          <span className="truncate text-sm text-ink-2" title={detail}>
            {detail}
          </span>
        </span>
        <ChevronRightIcon width={16} height={16} className="shrink-0 text-ink-3 group-hover:text-accent" />
      </Link>
    </li>
  );
}

/** 머리의 숫자 카드. 누르면 그 탭으로 */
function Stat({ label, value, sub, tone, to }: { label: string; value: number | null; sub: string; tone?: string; to: ReturnType<ReturnType<typeof useLink>> }) {
  return (
    <Link to={to} className="flex min-w-0 flex-col gap-1 rounded-xl border border-line bg-surface px-4 py-3.5 hover:border-line-strong hover:bg-raised">
      <span className="text-xs font-semibold text-ink-2">{label}</span>
      <span className={`tnum text-3xl leading-9 font-bold ${value ? (tone ?? "text-ink") : "text-ink"}`}>{value ?? "—"}</span>
      <span className="truncate text-xs text-ink-3" title={sub}>
        {sub}
      </span>
    </Link>
  );
}

/** 한 방향을 제한하는 워크로드 수 */
function limitText(groups: readonly PolicyGroup[], pick: (g: PolicyGroup) => FlowSide): [string, string] {
  const uids = (list: readonly PolicyGroup[]) => new Set(list.flatMap((g) => g.members.map((m) => m.target.uid))).size;
  const all = uids(groups);
  const shut = uids(groups.filter((g) => pick(g).state === "closed" && !isOpenSide(pick(g))));
  if (shut === 0) return groups.some((g) => pick(g).state === "unknown") ? ["판단할 수 없음", "text-ink-3"] : ["제한 없음", "text-ink-3"];
  return shut === all ? ["모두 제한", "font-bold text-st-healthy"] : [`${all}개 중 ${shut}개 제한`, "font-bold text-ink"];
}

/** 보안 화면의 첫 장: 손대야 할 일과 네임스페이스마다의 상태. 자세한 것은 저마다의 탭에서 본다. */
export function SecurityOverview() {
  const [url] = useUrlState();
  const link = useLink();
  const security = useQuery(securityQuery(url.namespace, url.at));
  const quarantine = useQuery(quarantineQuery(url.namespace, url.at));
  const runtime = useQuery(runtimeQuery(url.namespace, url.at));
  const proposals = useQuery({ ...proposalsQuery(), enabled: url.at === null });
  const data = security.data;
  const held = (quarantine.data?.items ?? []).filter((q) => q.state === "held");
  const critical = (runtime.data?.items ?? []).filter((j) => j.level === "critical");
  const waiting = url.at === null ? (proposals.data?.items ?? []).filter((p) => stageOf(p).key === "waiting") : [];
  const violations = useMemo(() => groupViolations(data?.violations ?? []), [data]);
  const rows = useMemo(() => {
    if (!data) return [];
    const groups = policyGroups(data.pods, data.policies);
    const broken = (ns: string) => new Set(violations.filter((v) => v.target.namespace === ns).map((v) => v.target.uid || v.target.name)).size;
    return namespaceStandards(data.pods, "baseline", data.namespaces)
      .map((s) => ({ namespace: s.namespace, groups: groups.filter((g) => g.namespace === s.namespace), refused: s.apps, standard: standardVerdict(s), broken: broken(s.namespace) }))
      .sort((a, b) => b.refused + b.broken - (a.refused + a.broken) || Number(b.groups.some((g) => g.policies.length > 0)) - Number(a.groups.some((g) => g.policies.length > 0)) || a.namespace.localeCompare(b.namespace));
  }, [data, violations]);

  const sources = [
    { name: "격리된 파드", query: quarantine },
    { name: "런타임 판단", query: runtime },
    { name: "정책 제안", query: proposals },
    { name: "Kyverno 검사", query: security },
  ];
  const failed = sources.filter((s) => s.query.isError && !s.query.data).map((s) => s.name);
  const pending = sources.some((s) => s.query.isLoading);
  const size = { width: 17, height: 17 };
  const refusedTotal = rows.reduce((n, r) => n + r.refused, 0);
  // 먼저 볼 것: 격리 → 판단 → 위반(Kyverno, Pod 보안 기준) → 제안
  const none = held.length + critical.length + waiting.length + violations.length + refusedTotal === 0;
  const targets = new Set(violations.map((v) => v.target.uid || `${v.target.namespace}/${v.target.name}`)).size;
  return (
    <div className="mx-auto flex max-w-[1160px] flex-col gap-6 p-5">
      <dl aria-label="한눈에" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="격리 중" value={quarantine.data ? held.length : null} tone="text-st-error" sub={held.length > 0 ? [...new Set(held.map((q) => namespaceLabel(q.pod.namespace)))].join(", ") : "격리된 파드 없음"} to={link("quarantine")} />
        <Stat label="런타임 판단" value={runtime.data ? (runtime.data.items ?? []).length : null} sub={`심각 ${critical.length}`} tone={critical.length > 0 ? "text-st-error" : undefined} to={link("runtime")} />
        <Stat label="설정 위반" value={data ? targets + refusedTotal : null} tone="text-st-degraded" sub={`Pod 보안 ${refusedTotal} · Kyverno ${targets}`} to={link(targets > 0 ? "kyverno" : "pods")} />
        <Stat label="정책 제안" value={url.at === null && proposals.data ? waiting.length : null} sub={url.at === null ? "결정을 기다림" : "지금 시점에서만"} to={link("proposals")} />
      </dl>
      <section aria-label="확인할 일" className="flex flex-col gap-3">
        <h2 className="text-base font-bold text-ink">확인할 일</h2>
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          {none && pending ? <SkeletonRows rows={2} height={60} /> : null}
          {none && !pending && failed.length === 0 ? (
            <p className="flex items-center gap-2 px-5 py-4 text-sm font-semibold text-ink">
              <CheckIcon width={16} height={16} className="text-st-healthy" />
              확인할 일이 없습니다
            </p>
          ) : null}
          <ul>
            {held.length > 0 ? <Todo view="quarantine" icon={<ShieldIcon {...size} />} tone={HOT} title={`격리된 채 남은 파드 ${held.length}개`} detail={held.map((q) => `${q.pod.namespace}/${q.pod.name}${q.reason ? `, ${q.reason}` : ""}`).join(" · ")} /> : null}
            {critical.length > 0 ? <Todo view="runtime" icon={<WarnIcon {...size} />} tone={HOT} title={`심각으로 판단한 세션 ${critical.length}건`} detail={critical.map((j) => `${j.namespace}/${j.pod}${j.reasons[0] ? `, ${j.reasons[0].text}` : ""}`).join(" · ")} /> : null}
            {violations.length > 0 ? <Todo view="kyverno" icon={<WarnIcon {...size} />} tone={WARM} title={`Kyverno 검사를 통과하지 못한 워크로드 ${targets}개`} detail={[...new Set(violations.map((v) => v.policy))].map((policy) => `${policy}: ${[...new Set(violations.filter((v) => v.policy === policy).map((v) => v.target.name))].join(", ")}`).join(" · ")} /> : null}
            {refusedTotal > 0 ? <Todo view="pods" icon={<WarnIcon {...size} />} tone={WARM} title={`Pod 보안 기준(baseline)을 지키지 않는 앱 ${refusedTotal}개`} detail={rows.filter((r) => r.refused > 0).map((r) => `${namespaceLabel(r.namespace)} ${r.refused}개`).join(" · ")} /> : null}
            {waiting.length > 0 ? <Todo view="proposals" icon={<PullRequestIcon {...size} />} tone={WARM} title={`결정을 기다리는 정책 제안 ${waiting.length}개`} detail={waiting.map((p) => p.title).join(" · ")} /> : null}
          </ul>
          {failed.length > 0 ? <p className={`px-5 py-3 text-sm text-ink-3 ${none ? "" : "border-t border-line"}`}>{`읽지 못했거나 볼 권한이 없는 것: ${failed.join(", ")}`}</p> : null}
        </div>
      </section>
      <section aria-label="네임스페이스별 상태" className="flex flex-col gap-3">
        <h2 className="text-base font-bold text-ink">네임스페이스별 상태</h2>
        <div className="overflow-x-auto rounded-xl border border-line bg-surface shadow-card">
          {security.isPending ? (
            <SkeletonRows rows={6} height={44} />
          ) : !data ? (
            <ErrorState error={security.error} onRetry={() => void security.refetch()} />
          ) : rows.length === 0 ? (
            <EmptyState title="실행 중인 파드가 없습니다" />
          ) : (
            <div role="table" aria-label="네임스페이스별 상태" className="min-w-[640px] text-sm">
              <div role="row" className={`${GRID} h-10 border-b border-line-strong bg-raised text-xs font-semibold text-ink-2`}>
                {["네임스페이스", "들어오는 통신", "나가는 통신", "Pod 보안 기준", "Kyverno"].map((h) => (
                  <span key={h} role="columnheader">
                    {h}
                  </span>
                ))}
              </div>
              {rows.map((r) => {
                const [inText, inTone] = limitText(r.groups, (g) => g.incoming);
                const [outText, outTone] = limitText(r.groups, (g) => g.outgoing);
                const cell = (text: string, tone: string, view: string) => (
                  <span role="cell">
                    <Link to={link(view, r.namespace)} className={`${tone} underline-offset-2 hover:text-accent hover:underline`}>
                      {text}
                    </Link>
                  </span>
                );
                return (
                  <div key={r.namespace} role="row" className={`${GRID} min-h-11 border-b border-line py-2 last:border-b-0 hover:bg-raised`}>
                    <span role="cell" className="truncate font-bold text-ink">
                      {namespaceLabel(r.namespace)}
                    </span>
                    {cell(inText, inTone, "reach")}
                    {cell(outText, outTone, "reach")}
                    {cell(r.standard.text, STANDARD_TONE[r.standard.tone], "pods")}
                    {cell(r.broken > 0 ? `${r.broken}개 위반` : data.collected.reports ? "통과" : "보고서 없음", r.broken > 0 ? "font-bold text-st-degraded" : "text-ink-3", "kyverno")}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <p className="text-xs text-ink-3">Pod 보안 기준은 쿠버네티스 baseline 기준을 켰을 때 고쳐야 할 워크로드 수입니다. 제한한 워크로드 수는 네트워크 정책이 걸린 것을 셉니다.</p>
      </section>
    </div>
  );
}
