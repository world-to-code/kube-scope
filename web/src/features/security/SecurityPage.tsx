import { useMemo, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { accessMeQuery, meQuery, quarantineQuery, securityQuery } from "../../api/queries";
import type { AnyRef, NetworkPolicyInfo, ResourceRef, SecurityResponse, Violation } from "../../api/types";
import { ChevronRightIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows, Toggle } from "../../components/States";
import { namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { coverageGroups, describePolicy, findingGroups, highCount, policyNames, type PodGroup } from "../../lib/security";
import { CoverageTag, FindingList } from "./parts";
import { QuarantineView } from "./QuarantineView";
import { ProposalsView } from "./ProposalsView";
import { RuntimeView } from "./RuntimeView";
import { RbacView } from "./RbacView";

const VIEWS = [
  { key: "coverage", label: "정책 적용 범위" },
  { key: "policies", label: "네트워크 정책" },
  { key: "pods", label: "Pod 권한" },
  { key: "kyverno", label: "Kyverno 검사" },
  { key: "quarantine", label: "격리된 파드" },
  { key: "runtime", label: "런타임 판단" },
  { key: "proposals", label: "정책 제안" },
  { key: "rbac", label: "RBAC" },
] as const;
type ViewKey = (typeof VIEWS)[number]["key"];

const HEAD = "sticky top-0 z-10 h-10 border-b border-line-strong bg-raised text-xs font-semibold text-ink-2";
const ROW = "min-h-[48px] border-b border-line py-2";

function Note({ children }: { children: ReactNode }) {
  return <p className="border-b border-line px-5 py-3 text-sm text-ink-2">{children}</p>;
}

function TargetLink({ target, count }: { target: ResourceRef; count?: number }) {
  const [url] = useUrlState();
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <KindBadge kind={target.kind} />
      <Link
        to={{ pathname: "/explore", search: carrySearch(url, { namespace: namespaceParam(target.namespace), uid: target.uid }) }}
        title={`${target.name}: 관계 그래프에서 보기`}
        className="min-w-0 truncate text-sm font-bold text-ink hover:text-accent hover:underline"
      >
        {target.name}
      </Link>
      {count !== undefined && target.kind !== "Pod" ? <span className="tnum shrink-0 text-xs text-ink-3">Pod {count}개</span> : null}
    </span>
  );
}

const Namespace = ({ value }: { value: string }) => <span className="truncate text-sm text-ink-2">{namespaceLabel(value)}</span>;

function Rows({ groups, label, grid, head, children }: { groups: readonly PodGroup[]; label: string; grid: string; head: readonly string[]; children: (g: PodGroup) => ReactNode }) {
  return (
    <div className="min-w-[860px]">
      <div className={`${grid} ${HEAD} !items-center`}>
        {head.map((h) => (
          <span key={h}>{h}</span>
        ))}
      </div>
      <ul aria-label={label}>
        {groups.map((g) => (
          <li key={g.key} className={`${grid} ${ROW}`}>
            <TargetLink target={g.target} count={g.count} />
            <Namespace value={g.target.namespace} />
            {children(g)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CoverageView({ data, all }: { data: SecurityResponse; all: boolean }) {
  const groups = useMemo(() => coverageGroups(data.pods), [data.pods]);
  const shown = all ? groups : groups.filter((g) => [g.sample.ingress, g.sample.egress].some((c) => c === "none" || c === "unknown"));
  return (
    <>
      <Note>
        네트워크 정책이 <strong>각 방향의 통신을 다루는지</strong>를 봅니다. 실제로 오간 통신이 아닙니다. 정책이 적용돼도 내용에 따라 모두 허용할 수 있으니 &apos;네트워크 정책&apos; 에서 함께 확인하세요.
      </Note>
      {!data.collected.networkPolicies ? <Note>이 시점에는 네트워크 정책이 없거나 아직 수집되지 않았습니다. 둘을 구분할 수 없어 &apos;판단 불가&apos; 로 표시합니다.</Note> : null}
      {shown.length === 0 ? (
        <EmptyState title={groups.length === 0 ? "실행 중인 Pod 가 없습니다" : "정책이 없거나 판단할 수 없는 Pod 가 없습니다"} hint={groups.length > 0 ? "'전체 보기' 를 켜면 모든 워크로드가 나옵니다." : undefined} />
      ) : (
        <Rows groups={shown} label="정책 적용 범위" grid="grid grid-cols-[minmax(0,1.5fr)_minmax(0,0.8fr)_120px_120px_minmax(0,1.6fr)] items-center gap-4 px-5" head={["워크로드", "네임스페이스", "들어오는 통신", "나가는 통신", "적용되는 정책"]}>
          {(g) => (
            <>
              <span>
                <CoverageTag value={g.sample.ingress} />
              </span>
              <span>
                <CoverageTag value={g.sample.egress} />
              </span>
              <span className="text-sm break-words text-ink-2">{policyNames(g.sample)}</span>
            </>
          )}
        </Rows>
      )}
    </>
  );
}

function PolicyItem({ policy }: { policy: NetworkPolicyInfo }) {
  const rules = useMemo(() => describePolicy(policy), [policy]);
  return (
    <details className="group border-b border-line">
      <summary className="flex min-h-[48px] cursor-pointer list-none items-center gap-3 px-5 py-2 hover:bg-raised focus-visible:outline-offset-[-2px] [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon width={14} height={14} className="shrink-0 text-ink-3 group-open:rotate-90" />
        <span className="min-w-0 truncate text-sm font-bold text-ink">{policy.name}</span>
        <span className="shrink-0 text-xs text-ink-3">{policy.kind}</span>
        <span className="ml-auto shrink-0 text-sm text-ink-2">{namespaceLabel(policy.namespace)}</span>
        <span className={`tnum w-24 shrink-0 text-right text-sm ${policy.pods.length === 0 ? "text-ink-3" : "text-ink"}`}>{policy.readable ? `Pod ${policy.pods.length}개` : "알 수 없음"}</span>
      </summary>
      <div className="flex flex-col gap-4 bg-raised px-5 py-4 pl-12 text-sm">
        {!policy.readable ? <p className="text-ink-2">정책이 너무 커서 내용을 저장하지 못했습니다.</p> : null}
        {rules.map((rule, i) => (
          <div key={i} className="flex flex-col gap-2">
            <p className="break-words text-ink">
              <span className="text-ink-3">대상 </span>
              {rule.select}
            </p>
            {rule.sections.length === 0 ? <p className="text-ink-3">통신 규칙이 없습니다.</p> : null}
            {rule.sections.map((s) => (
              <div key={s.title}>
                <p className={`font-bold ${s.deny ? "text-st-error" : "text-ink"}`}>{s.title}</p>
                {s.lines.length === 0 ? <p className="text-ink-2">{s.empty}</p> : null}
                <ul>
                  {s.lines.map((l, j) => (
                    <li key={j} className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] gap-4 border-b border-line py-1 text-ink-2 last:border-b-0">
                      <span className="break-words">{l.peer}</span>
                      <span className="tnum break-words">{l.ports}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ))}
      </div>
    </details>
  );
}

function PoliciesView({ data }: { data: SecurityResponse }) {
  if (data.policies.length === 0)
    return <EmptyState title="네트워크 정책이 없습니다" hint={data.collected.networkPolicies ? "이 네임스페이스에 적용되는 정책이 없습니다." : "이 시점에는 정책이 없거나 아직 수집되지 않았습니다."} />;
  return (
    <>
      <Note>정책을 누르면 허용하거나 차단하는 통신을 볼 수 있습니다. 한 Pod 에 여러 정책이 적용되면 허용은 합쳐지고, Cilium 의 차단 규칙이 허용보다 먼저입니다.</Note>
      {data.policies.map((p) => (
        <PolicyItem key={p.uid} policy={p} />
      ))}
    </>
  );
}

function PodsView({ data, all }: { data: SecurityResponse; all: boolean }) {
  const groups = useMemo(() => findingGroups(data.pods), [data.pods]);
  const shown = all ? groups : groups.filter((g) => highCount(g.sample) > 0 || !g.sample.settings);
  return (
    <>
      <Note>
        Pod Security Standards 의 주요 항목에 비춰 봅니다 (AppArmor, SELinux, sysctl, procMount 는 보지 않습니다). 네트워크나 스토리지 구성 요소처럼 <strong>넓은 권한이 꼭 필요한 것도 있으므로</strong> 모두 문제라는 뜻은 아닙니다.
      </Note>
      {!data.collected.podSettings && data.pods.length > 0 ? <Note>이 시점에는 Pod 권한 설정이 아직 수집되지 않았습니다.</Note> : null}
      {shown.length === 0 ? (
        <EmptyState title={groups.length === 0 ? "실행 중인 Pod 가 없습니다" : "권한이 넓은 Pod 가 없습니다"} hint={groups.length > 0 ? "'전체 보기' 를 켜면 더 조일 수 있는 설정까지 나옵니다." : undefined} />
      ) : (
        <Rows groups={shown} label="Pod 권한" grid="grid grid-cols-[minmax(0,1.3fr)_minmax(0,0.7fr)_minmax(0,2fr)] items-start gap-4 px-5" head={["워크로드", "네임스페이스", all ? "확인할 점" : "넓은 권한"]}>
          {(g) => {
            const findings = all ? g.sample.findings : g.sample.findings.filter((f) => f.severity === "high");
            return (
              <div>
                {!g.sample.settings ? <p className="text-sm text-ink-3">수집되지 않음</p> : findings.length === 0 ? <p className="text-sm text-ink-3">없음</p> : <FindingList findings={findings} compact />}
                {g.sample.partial ? <p className="mt-1 text-xs text-ink-3">컨테이너가 많아 일부만 확인했습니다.</p> : null}
              </div>
            );
          }}
        </Rows>
      )}
    </>
  );
}

const ACTION: Record<string, string> = { Audit: "기록만 함 (Audit)", Deny: "막음 (Deny)", Warn: "경고만 함 (Warn)" };
const RESULT: Record<string, string> = { fail: "위반", error: "검사 오류", warn: "경고" };

/** 같은 문제가 CronJob, Job, Pod 에 거듭 기록되므로 최상위 소유자로 묶는다. */
function groupViolations(list: readonly Violation[]) {
  const out = new Map<string, { key: string; policy: string; result: string; target: ResourceRef; exists: boolean; items: Violation[] }>();
  for (const v of list) {
    const target = v.owner ?? v.resource;
    const key = `${v.policy}|${v.result}|${target.uid || `${target.kind}/${target.namespace}/${target.name}`}`;
    const g = out.get(key);
    if (g) g.items.push(v);
    else out.set(key, { key, policy: v.policy, result: v.result, target, exists: v.owner !== null || v.exists, items: [v] });
  }
  return [...out.values()];
}

function KyvernoView({ data }: { data: SecurityResponse }) {
  const violations = useMemo(() => groupViolations(data.violations), [data.violations]);
  const rows = useMemo(() => {
    const counts = new Map(data.results.map((r) => [r.policy, r.counts] as const));
    const defined = new Set(data.admission.map((a) => a.name));
    const other = data.results.filter((r) => !defined.has(r.policy)).map((r) => ({ policy: null, name: r.policy }));
    return [...data.admission.map((a: AnyRef & { actions: string[]; resources: string[] }) => ({ policy: a, name: a.name })), ...other].map((r) => ({ ...r, counts: counts.get(r.name) ?? {} }));
  }, [data.admission, data.results]);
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
            <span className="min-w-0 truncate text-sm font-bold text-ink" title={r.name}>
              {r.name}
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
  const views = VIEWS.filter((v) => v.key !== "rbac" || root || auth?.enabled === false);
  const view: ViewKey = views.find((v) => v.key === sp.get("view"))?.key ?? "coverage";
  const all = sp.get("all") === "1";
  const query = useQuery({ ...securityQuery(url.namespace, url.at), enabled: view !== "quarantine" && view !== "rbac" && view !== "runtime" && view !== "proposals" });
  // 격리 중인 파드 수를 탭에 보인다. 보안 화면 권한(정책 전체)이 없어도 볼 수 있는 파드만큼은 보인다.
  const held = (useQuery(quarantineQuery(url.namespace, url.at)).data?.items ?? []).filter((q) => q.state === "held").length;
  const data = query.data;

  const setParam = (key: string, value: string | null) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex min-h-[57px] shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-5 py-3">
        <div role="group" aria-label="보기" className="inline-flex shrink-0 flex-wrap overflow-hidden rounded-md border border-line-strong">
          {views.map((v) => (
            <button
              key={v.key}
              type="button"
              aria-pressed={v.key === view}
              onClick={() => setParam("view", v.key === "coverage" ? null : v.key)}
              className={`h-8 border-l border-line-strong px-3 text-sm font-semibold first:border-l-0 ${v.key === view ? "bg-ink text-surface" : "bg-surface text-ink-2 hover:bg-raised"}`}
            >
              {v.label}
              {v.key === "quarantine" && held > 0 ? <span className="ml-1.5 rounded-full bg-st-error px-1.5 text-xs text-white">{held}</span> : null}
            </button>
          ))}
        </div>
        {view === "coverage" || view === "pods" ? (
          <Toggle checked={all} onChange={(v) => setParam("all", v ? "1" : null)} title={view === "coverage" ? "끄면 정책이 없거나 판단할 수 없는 것만 봅니다" : "끄면 권한이 넓은 것만 봅니다"}>
            전체 보기
          </Toggle>
        ) : null}
        {query.isError && data ? <p className="text-sm text-st-error">갱신에 실패해 이전 결과를 보여 주고 있습니다.</p> : null}
      </div>
      {view === "rbac" ? (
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
          {view === "coverage" ? <CoverageView data={data} all={all} /> : view === "policies" ? <PoliciesView data={data} /> : view === "pods" ? <PodsView data={data} all={all} /> : <KyvernoView data={data} />}
        </div>
      )}
    </div>
  );
}
