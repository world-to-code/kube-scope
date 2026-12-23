import { useMemo, type ReactNode } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { accessMeQuery, meQuery, quarantineQuery, securityQuery } from "../../api/queries";
import type { AnyRef, SecurityResponse } from "../../api/types";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { namespaceLabel } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { PodStandardsView } from "./PodStandardsView";
import { TargetLink } from "./parts";
import { QuarantineView } from "./QuarantineView";
import { ProposalsView } from "./ProposalsView";
import { RuntimeView } from "./RuntimeView";
import { SecurityOverview } from "./SecurityOverview";
import { groupViolations } from "../../lib/security";
import { RbacView } from "./RbacView";
import { NETWORK_VIEWS } from "../../lib/networkPath";

/** 큰 묶음과 그 아래 탭. part 는 한 화면 안의 갈래다. */
const GROUPS = [
  { key: "overview", label: "현황", tabs: [{ view: "overview", part: "", label: "현황" }] },
  {
    key: "checks",
    label: "설정 검사",
    tabs: [
      { view: "pods", part: "", label: "Pod 보안 기준" },
      { view: "kyverno", part: "", label: "Kyverno 검사" },
      { view: "rbac", part: "", label: "RBAC" },
    ],
  },
  {
    key: "threats",
    label: "위협 대응",
    tabs: [
      { view: "quarantine", part: "", label: "격리된 파드" },
      { view: "runtime", part: "", label: "런타임 판단" },
      { view: "proposals", part: "", label: "정책 제안" },
    ],
  },
] as const;
type Tab = (typeof GROUPS)[number]["tabs"][number];
/** view 를 적지 않던 때의 주소는 통신 확인이었다. 통신 탭은 이제 /network 에 있다. */
const REACH_PARAMS = ["w", "part", "from", "to", "peer", "s", "t"];

const HEAD = "sticky top-0 z-10 h-10 border-b border-line-strong bg-raised text-xs font-semibold text-ink-2";
const ROW = "min-h-[48px] border-b border-line py-2";

function Note({ children }: { children: ReactNode }) {
  return <p className="border-b border-line px-5 py-3 text-sm text-ink-2">{children}</p>;
}

const Namespace = ({ value }: { value: string }) => <span className="truncate text-sm text-ink-2">{namespaceLabel(value)}</span>;

const ACTION: Record<string, string> = { Audit: "기록만 함 (Audit)", Deny: "막음 (Deny)", Enforce: "막음 (Enforce)", Warn: "경고만 함 (Warn)" };
const RESULT: Record<string, string> = { fail: "위반", error: "검사 오류", warn: "경고" };

function KyvernoView({ data }: { data: SecurityResponse }) {
  const violations = useMemo(() => groupViolations(data.violations), [data.violations]);
  const rows = useMemo(() => {
    const counts = new Map(data.results.map((r) => [r.policy, r.counts] as const));
    const defined = new Set(data.admission.map((a) => a.name));
    const other = data.results.filter((r) => !defined.has(r.policy)).map((r) => ({ policy: null, name: r.policy }));
    return [...data.admission.map((a: AnyRef & { actions: string[]; resources: string[] }) => ({ policy: a, name: a.name })), ...other].map((r) => ({ ...r, counts: counts.get(r.name) ?? {} }))
      .sort((a, b) => (b.counts.fail ?? 0) - (a.counts.fail ?? 0) || (b.counts.error ?? 0) + (b.counts.warn ?? 0) - (a.counts.error ?? 0) - (a.counts.warn ?? 0));
  }, [data.admission, data.results]);
  /** 정책마다 어긴 워크로드 이름 (이름 밑 한 줄) */
  const brokeBy = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const v of violations) if (v.result === "fail" && !(m.get(v.policy) ?? []).includes(v.target.name)) m.set(v.policy, [...(m.get(v.policy) ?? []), v.target.name]);
    return m;
  }, [violations]);
  if (rows.length === 0) return <EmptyState title="Kyverno 정책과 검사 결과가 없습니다" hint={data.collected.reports ? "Kyverno 가 설치돼 있지 않거나, 정책을 볼 권한이 없을 수 있습니다." : "이 시점에는 정책이 없거나 아직 수집되지 않았습니다. Kyverno 정책은 agent 의 추가 종류(KUBESCOPE_EXTRA_RESOURCES)로 모읍니다."} />;
  const grid = "grid grid-cols-[minmax(0,1.4fr)_170px_minmax(0,1fr)_80px_80px_100px] items-center gap-4 px-5";
  const vgrid = "grid grid-cols-[minmax(0,1.3fr)_minmax(0,0.8fr)_minmax(0,1.2fr)_100px_120px] items-center gap-4 px-5";
  return (
    <div className="min-w-[900px]">
      <div className={`${grid} ${HEAD}`}>
        <span>정책</span>
        <span>위반했을 때</span>
        <span>검사 대상</span>
        <span className="text-right">통과</span>
        <span className="text-right">위반</span>
        <span className="text-right">오류·경고</span>
      </div>
      <ul aria-label="Kyverno 정책">
        {rows.map((r) => (
          <li key={r.policy?.uid ?? r.name} className={`${grid} ${ROW}`}>
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-bold text-ink" title={r.name}>
                {r.name}
              </span>
              {brokeBy.has(r.name) ? <span className="truncate text-xs text-ink-3">{brokeBy.get(r.name)?.join(", ")}</span> : null}
            </span>
            <span className="text-sm text-ink-2">{r.policy ? r.policy.actions.map((a) => ACTION[a] ?? a).join(", ") || "알 수 없음" : "정책 정의는 수집하지 않음"}</span>
            <span className="truncate text-sm text-ink-2">{r.policy?.resources.join(", ")}</span>
            <span className="tnum text-right text-sm text-ink">{r.counts.pass ?? 0}</span>
            <span className={`tnum text-right text-sm ${r.counts.fail ? "font-bold text-st-error" : "text-ink"}`}>{r.counts.fail ?? 0}</span>
            <span className="tnum text-right text-sm text-ink">{(r.counts.error ?? 0) + (r.counts.warn ?? 0)}</span>
          </li>
        ))}
      </ul>
      {!data.collected.reports ? <Note>검사 보고서가 없거나 아직 수집되지 않아, 숫자 0 이 위반이 없다는 뜻은 아닙니다.</Note> : null}
      {data.resultsOmitted > 0 ? <Note>보고서가 길어 결과 {data.resultsOmitted}건은 세지 못했습니다.</Note> : null}
      {violations.length > 0 ? (
        <>
          <h2 className="px-5 pt-6 pb-2 text-base font-bold text-ink">통과하지 못한 리소스</h2>
          <div className={`${vgrid} ${HEAD}`}>
            <span>리소스</span>
            <span>네임스페이스</span>
            <span>정책</span>
            <span>결과</span>
            <span className="text-right">기록된 결과</span>
          </div>
          <ul aria-label="통과하지 못한 리소스">
            {violations.map((g) => (
              <li key={g.key} className={`${vgrid} ${ROW}`} title={g.items.map((v) => `${v.resource.kind} ${v.resource.name}`).join("\n")}>
                {g.exists ? (
                  <TargetLink target={g.target} />
                ) : (
                  <span className="flex min-w-0 items-center gap-2.5 text-sm text-ink-2">
                    <KindBadge kind={g.target.kind} />
                    <span className="truncate">{g.target.name}</span>
                  </span>
                )}
                <Namespace value={g.target.namespace} />
                <span className="truncate text-sm text-ink-2">{g.policy}</span>
                <span className="text-sm font-semibold text-ink">{RESULT[g.result] ?? g.result}</span>
                <span className="tnum text-right text-sm text-ink-2">{g.items.length}건</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

export default function SecurityPage() {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  // RBAC 은 최고 관리자만 본다. 로그인을 끈 설치에서는 모두 본다.
  const auth = useQuery(meQuery()).data;
  const root = useQuery({ ...accessMeQuery(), enabled: auth?.enabled === true }).data?.root === true;
  const groups = GROUPS.map((g) => ({ ...g, tabs: (g.tabs as readonly Tab[]).filter((t) => t.view !== "rbac" || root || auth?.enabled === false) }));
  const asked = sp.get("view") ?? "overview";
  const part = sp.get("part") ?? "";
  const tabs = groups.flatMap((g) => g.tabs);
  const tab = tabs.find((t) => t.view === asked && t.part === part) ?? tabs.find((t) => t.view === asked) ?? GROUPS[0].tabs[0];
  const group = groups.find((g) => g.tabs.some((t) => t.view === tab.view)) ?? groups[0];
  const view = tab.view;
  const query = useQuery({ ...securityQuery(url.namespace, url.at), enabled: view === "pods" || view === "kyverno" });
  // 격리 중인 파드 수를 탭에 보인다. 보안 화면 권한(정책 전체)이 없어도 볼 수 있는 파드만큼은 보인다.
  const held = (useQuery(quarantineQuery(url.namespace, url.at)).data?.items ?? []).filter((q) => q.state === "held").length;
  // 설정 검사 탭의 숫자: Kyverno 를 어긴 워크로드 수. 이미 그 질의를 읽는 화면(현황·설정 검사)에서만 (격리 화면은 보안 권한 없이도 연다)
  const checks = useQuery({ ...securityQuery(url.namespace, url.at), enabled: view === "overview" || view === "pods" || view === "kyverno" }).data?.violations;
  const broken = useMemo(() => new Set(groupViolations(checks ?? []).map((v) => v.target.uid || `${v.target.namespace}/${v.target.name}`)).size, [checks]);
  const data = query.data;

  const open = (t: Tab) =>
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      // 두 곳을 골라 둔 것과 정책 고르기는 그 탭에서만 뜻이 있다
      for (const k of ["part", "from", "to", "peer", "port", "proto", "policy", "pod"]) next.delete(k);
      if (t.view === "overview") for (const k of ["view", "w"]) next.delete(k);
      else next.set("view", t.view);
      if (t.part) next.set("part", t.part);
      return next;
    });
  const location = useLocation();
  if (NETWORK_VIEWS.has(sp.get("view") ?? "") || (!sp.has("view") && REACH_PARAMS.some((k) => sp.has(k)))) return <Navigate to={{ pathname: "/network", search: location.search }} replace />;
  const badge = held > 0 ? <span className="tnum ml-1.5 rounded-full bg-st-error-soft px-1.5 text-xs font-bold text-st-error">{held}</span> : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="shrink-0 border-b border-line px-5">
        {/* 묶음은 밑줄 탭, 묶음 안의 보기는 그 아래 알약 줄 */}
        <div className="flex flex-wrap items-center gap-x-5">
          <div role="group" aria-label="보안 묶음" className="flex gap-x-5 overflow-x-auto">
            {groups.map((g) => (
              <button key={g.key} type="button" aria-pressed={g === group} onClick={() => (g.tabs[0] ? open(g.tabs[0]) : undefined)} className={`inline-flex h-10 shrink-0 items-center border-b-2 text-sm font-semibold whitespace-nowrap ${g === group ? "border-ink text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}>
                {g.label}
                {g.key === "threats" ? badge : g.key === "checks" && broken > 0 ? <span className="tnum ml-1.5 rounded-full bg-st-degraded-soft px-1.5 text-xs font-bold text-st-degraded">{broken}</span> : null}
              </button>
            ))}
          </div>
          {query.isError && data ? <p className="text-sm text-st-error">갱신에 실패해 이전 결과를 보여 주고 있습니다.</p> : null}
        </div>
      </div>
      {group && group.tabs.length > 1 ? (
        <div role="group" aria-label={`${group.label} 보기`} className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line px-5 py-2">
          {group.tabs.map((t) => (
            <button key={t.label} type="button" aria-pressed={t === tab} onClick={() => open(t)} className={`inline-flex h-8 shrink-0 items-center rounded-md px-3 text-sm font-semibold ${t === tab ? "bg-raised text-ink" : "text-ink-2 hover:bg-raised hover:text-ink"}`}>
              {t.label}
              {t.view === "quarantine" ? badge : null}
            </button>
          ))}
        </div>
      ) : null}
      {view === "overview" ? (
        <div className="min-h-0 flex-1 overflow-auto bg-bg">
          <SecurityOverview />
        </div>
      ) : view === "rbac" ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <RbacView />
        </div>
      ) : view === "runtime" ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <RuntimeView />
        </div>
      ) : view === "proposals" ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <ProposalsView />
        </div>
      ) : view === "quarantine" ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <QuarantineView />
        </div>
      ) : query.isPending ? (
        <SkeletonRows rows={8} height={48} />
      ) : !data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          {view === "pods" ? <PodStandardsView data={data} /> : <KyvernoView data={data} />}
        </div>
      )}
    </div>
  );
}
