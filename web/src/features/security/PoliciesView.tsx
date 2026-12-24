import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { namespacesQuery, policyChangeImpactQuery, policyChangesQuery, securityQuery } from "../../api/queries";
import type { NetworkPolicyInfo, PolicyChange, SecurityResponse } from "../../api/types";
import { ChevronLeftIcon, ChevronRightIcon } from "../../components/icons";
import { SidePanel } from "../../components/SidePanel";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { YamlEditor } from "../../components/YamlEditor";
import { useNow } from "../../lib/clock";
import { suggestManifest, type ManifestHints } from "../../lib/manifestComplete";
import { catalogNames, manifestFacts, manifestSchema } from "../../lib/manifestNames";
import { errorMessage } from "../../lib/errors";
import { CLUSTER_NAMESPACE_PARAM, namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { policyPath, policySearch } from "../../lib/policyPath";
import { flowSide, isOpenSide, type FlowSide, type PolicyMember } from "../../lib/policyMap";
import { TEMPLATES } from "../../lib/reach";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { FlowMap } from "./FlowMap";
import { PolicyRules, SpecYaml } from "./PolicyCard";
import { PolicyPreview, ReachImpact } from "./ReachImpact";
import { changedLines } from "../../lib/lineDiff";
import { policyFixBody, ruleCounts } from "../../lib/policyFix";
import { RequestFix } from "../fixes/RequestFix";

const SUMMARY = "flex min-h-[48px] cursor-pointer list-none items-center gap-3 px-5 py-2 hover:bg-raised focus-visible:outline-offset-[-2px] [&::-webkit-details-marker]:hidden";

/** 목록에서 고를 때 읽는 한 줄: 방향마다 몇 곳을 여는지 */
function sideText(s: FlowSide, word: string): string {
  if (s.state === "skip") return "";
  if (s.unread.length > 0) return `${word} 알 수 없음`;
  if (isOpenSide(s)) return `${word} 모두 허용`;
  const open = s.flows.filter((f) => !f.deny).length;
  return open > 0 ? `${word} ${open}곳 허용` : `${word} 모두 막음`;
}

/** 정책이 걸린 워크로드: 고른 Pod 를 소유자로 묶는다 */
export function policyMembers(data: SecurityResponse, policy: NetworkPolicyInfo): PolicyMember[] {
  const on = new Set(policy.pods);
  const out = new Map<string, PolicyMember>();
  for (const p of data.pods) {
    const target = p.owner ?? p.pod;
    const m = out.get(target.uid) ?? { target, pods: 0, total: 0 };
    m.total += 1;
    if (on.has(p.pod.uid)) m.pods += 1;
    out.set(target.uid, m);
  }
  return [...out.values()].filter((m) => m.pods > 0).sort((a, b) => a.target.name.localeCompare(b.target.name));
}

function CurrentPolicies() {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const query = useQuery(securityQuery(url.namespace, url.at));
  const data = query.data;
  const picked = sp.get("policy");
  const items = useMemo(() => (data?.policies ?? []).map((policy) => ({ policy, incoming: flowSide([policy], "in"), outgoing: flowSide([policy], "out") })), [data]);
  const current = items.find((i) => i.policy.uid === picked) ?? items[0];
  const members = useMemo(() => (data && current ? policyMembers(data, current.policy) : []), [data, current]);
  if (query.isPending) return <SkeletonRows rows={8} height={48} />;
  if (!data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!current)
    return <EmptyState title="네트워크 정책이 없습니다" hint={data.collected.networkPolicies ? "이 네임스페이스에 적용되는 정책이 없습니다." : "이 시점에는 정책이 없거나 아직 수집되지 않았습니다."} />;
  const spaces = [...new Set(items.map((i) => i.policy.namespace))];
  const choose = (patch: Record<string, string | null>) =>
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) next.delete(k);
        else next.set(k, v);
      }
      return next;
    });
  const { policy } = current;
  return (
    <div className="flex h-full min-h-0">
      <SidePanel id="policies" name="정책" covered={picked !== null}>
        <div className="min-h-0 flex-1 overflow-y-auto pb-6">
          {spaces.map((ns) => (
            <section key={ns} aria-label={namespaceLabel(ns)}>
              <h3 className="sticky top-0 z-10 border-b border-line bg-raised px-4 py-2 text-xs font-bold text-ink-2">{namespaceLabel(ns)}</h3>
              <ul>
                {items
                  .filter((i) => i.policy.namespace === ns)
                  .map((i) => (
                    <li key={i.policy.uid}>
                      <button type="button" aria-current={i === current ? "true" : undefined} onClick={() => choose({ policy: i.policy.uid })} className={`flex w-full flex-col gap-0.5 border-b border-line px-4 py-2.5 text-left focus-visible:outline-offset-[-2px] ${i === current ? "bg-accent-soft" : "hover:bg-raised"}`}>
                        <span className="w-full truncate text-sm font-bold text-ink">{i.policy.name}</span>
                        <span className="w-full truncate text-xs text-ink-2">{[sideText(i.incoming, "들어옴"), sideText(i.outgoing, "나감")].filter(Boolean).join(", ")}</span>
                      </button>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </div>
      </SidePanel>
      <article aria-label={policy.name} className={`min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto bg-bg p-5 md:flex ${picked === null ? "hidden" : "flex"}`}>
        <button type="button" onClick={() => choose({ policy: null })} className="inline-flex items-center gap-1 self-start text-sm font-bold text-accent md:hidden">
          <ChevronLeftIcon width={14} height={14} />
          목록
        </button>
        <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-lg font-bold break-all text-ink">{policy.name}</h2>
          <span className="text-sm text-ink-3">{policy.kind}</span>
          <span className="tnum text-sm text-ink-2">{`${namespaceLabel(policy.namespace)}의 파드 ${policy.pods.length}개에 적용`}</span>
          <Link to={{ pathname: policyPath(policy), search: policySearch(policy, carrySearch(url)) }} className="ml-auto text-sm font-semibold text-link hover:underline">
            정책 상세
          </Link>
        </header>
        <section aria-label="규칙" className="max-w-[1160px] shrink-0 rounded-xl border border-line bg-surface p-5 shadow-card">
          <FlowMap key={policy.uid} incoming={current.incoming} outgoing={current.outgoing} members={members} onMember={(uid) => choose({ view: "reach", w: uid, policy: null })} />
        </section>
        <p className="max-w-[1160px] text-sm text-ink-2">이 정책 하나만 본 것입니다. 같은 파드에 다른 정책도 걸려 있으면 허용한 곳을 합쳐서 적용합니다. 워크로드를 누르면 합친 결과가 나옵니다.</p>
        <div className="flex max-w-[1160px] flex-col gap-3">
          <SpecYaml key={policy.uid} policy={policy} />
        </div>
      </article>
    </div>
  );
}

const CHANGE: Record<PolicyChange["change"], [string, string]> = { Created: ["만듦", "text-st-healthy"], Updated: ["바꿈", "text-ink-2"], Deleted: ["지움", "text-st-error"] };

function Impact({ change }: { change: PolicyChange }) {
  const query = useQuery(policyChangeImpactQuery(change.policy.uid, change.at));
  if (query.isPending) return <p className="text-sm text-ink-3">달라진 통신을 계산하는 중입니다.</p>;
  if (!query.data) return <p className="text-sm text-st-error">{errorMessage(query.error)}</p>;
  return <ReachImpact impact={query.data} />;
}

export function ChangeItem({ change: c, now }: { change: PolicyChange; now: number }) {
  const [open, setOpen] = useState(false);
  const at = parseTime(c.at) ?? now;
  const [text, tone] = CHANGE[c.change];
  const side = (label: string, detail: PolicyChange["before"], missing: string) => (
    <div className="flex min-w-0 flex-col gap-2 rounded-md border border-line bg-surface p-3">
      <h4 className="text-xs font-bold text-ink-3">{label}</h4>
      {detail ? <PolicyRules policy={{ kind: c.policy.kind, detail }} /> : <p className="text-ink-3">{missing}</p>}
    </div>
  );
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)} className="group border-b border-line">
      <summary className={SUMMARY}>
        <ChevronRightIcon width={14} height={14} className="shrink-0 text-ink-3 group-open:rotate-90" />
        <span className={`w-9 shrink-0 text-sm font-bold ${tone}`}>{text}</span>
        <span className="min-w-0 truncate text-sm font-bold text-ink">{c.policy.name}</span>
        <span className="hidden shrink-0 text-xs text-ink-3 sm:inline">{c.policy.kind}</span>
        <span className="ml-auto shrink-0 text-sm text-ink-2">{namespaceLabel(c.policy.namespace)}</span>
        <time dateTime={c.at} title={formatFull(at)} className="tnum w-20 shrink-0 text-right text-sm text-ink-3">
          {formatRelative(at, now)}
        </time>
      </summary>
      {open ? (
        <div className="unfold flex flex-col gap-5 bg-raised px-5 py-4 text-sm sm:pl-12">
          <section aria-label="달라진 통신" className="flex flex-col gap-2">
            <h3 className="font-bold text-ink">달라진 통신</h3>
            <Impact change={c} />
          </section>
          <section aria-label="규칙" className="flex flex-col gap-2">
            <h3 className="font-bold text-ink">규칙</h3>
            <div className="grid gap-3 lg:grid-cols-2">
              {side("바뀌기 전", c.before, c.change === "Created" ? "정책 없음" : "내용을 읽을 수 없습니다")}
              {side("바뀐 뒤", c.after, c.change === "Deleted" ? "정책 없음" : "내용을 읽을 수 없습니다")}
            </div>
          </section>
        </div>
      ) : null}
    </details>
  );
}

/** 한 정책의 지난 변경 (지난 7일) */
export function PolicyHistory({ policy }: { policy: Pick<NetworkPolicyInfo, "namespace" | "name" | "kind"> }) {
  const [url] = useUrlState();
  const now = useNow();
  const query = useQuery(policyChangesQuery(policy.namespace, url.at));
  if (query.isPending) return <SkeletonRows rows={6} height={48} />;
  if (!query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const items = query.data.items.filter((c) => c.policy.name === policy.name && c.policy.kind === policy.kind && c.policy.namespace === policy.namespace);
  if (items.length === 0) return <EmptyState title="지난 7일 동안 이 정책은 바뀌지 않았습니다" hint="모든 정책의 변경은 감사 기록과 기록의 변화 탭에서 봅니다." />;
  return (
    <>
      {items.map((c) => (
        <ChangeItem key={`${c.policy.uid}|${c.at}`} change={c} now={now} />
      ))}
      {query.data.truncated ? <p className="px-5 py-3 text-sm text-ink-3">변경이 많아 최근 것만 보여 줍니다.</p> : null}
    </>
  );
}

/** 적용 전 미리 보기. initial 이 있으면 그 정책에서 시작하고 예시는 보이지 않는다 */
/** 미리 본 변경을 챗봇의 수정안(PR)으로 넘긴다. 바뀌는 줄과 규칙 수만 보내고, 챗봇이 저장소의 이 정책 파일을 같은 뜻으로 고친다. */
function PolicyFixRequest({ policy, initial, text }: { policy: { namespace: string; name: string }; initial: string; text: string }) {
  const [why, setWhy] = useState("");
  const lines = useMemo(() => changedLines(initial, text), [initial, text]);
  const after = ruleCounts(text);
  const body = policyFixBody(policy, initial, text, why);
  return (
    <section aria-label="수정안으로 만들기" className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4">
      <h3 className="text-sm font-bold text-ink">수정안으로 만들기</h3>
      <p className="text-xs text-ink-3">
        {lines === null
          ? "정책이 너무 길어 바뀐 줄을 셀 수 없습니다."
          : lines.length === 0
            ? "고친 줄이 없습니다. 위 편집기에서 고치면 바뀌는 줄로 수정안을 요청할 수 있습니다."
            : after === undefined
              ? "YAML 을 읽을 수 없습니다."
              : `바뀌는 줄 ${lines.length}개. 챗봇이 저장소의 이 정책 파일을 같은 뜻으로 고친 PR 을 만들고, 병합은 사람이 합니다.`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="바꾸는 까닭"
          value={why}
          maxLength={200}
          onChange={(e) => setWhy(e.target.value)}
          placeholder="바꾸는 까닭 (예: monitoring 에서 9090 들어옴 허용)"
          className="h-9 min-w-60 flex-1 rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3"
        />
        <RequestFix body={body} label="수정안으로 만들기" />
      </div>
    </section>
  );
}

export function PreviewPane({ initial, policy }: { initial?: string; policy?: { namespace: string; name: string } } = {}) {
  const [url] = useUrlState();
  const ns = url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM ? url.namespace : "default";
  const [text, setText] = useState(() => initial ?? TEMPLATES[0]?.text(ns) ?? "");
  const namespaces = useQuery(namespacesQuery(null));
  // 쓰는 자리의 키와 지금 클러스터의 라벨을 추천한다. 상대의 podSelector 는 같은 항목의 namespaceSelector 가 고른 곳의 Pod 라벨.
  const hints: ManifestHints = {
    namespaces: (namespaces.data?.items ?? []).map((n) => n.namespace).filter((n) => n !== "" && n !== CLUSTER_NAMESPACE_PARAM),
    names: catalogNames,
    facts: manifestFacts,
    schema: manifestSchema,
  };
  return (
    <div className="grid items-start gap-5 p-5 min-[1700px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex max-w-[1100px] flex-col gap-4 min-[1700px]:sticky min-[1700px]:top-4">
      {initial === undefined ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-ink-2">예시</span>
          {TEMPLATES.map((t) => (
            <button key={t.label} type="button" onClick={() => setText(t.text(ns))} className="h-8 rounded-full border border-line-strong px-3 text-sm text-ink hover:bg-raised">
              {t.label}
            </button>
          ))}
        </div>
      ) : (
        <p className="text-sm text-ink-2">지금 정책에서 시작합니다. 고친 뒤 통신 영향을 봅니다.</p>
      )}
        <YamlEditor label="네트워크 정책 YAML" value={text} onChange={setText} complete={(doc, pos) => suggestManifest(doc, pos, hints)} className="h-[360px]" />
      </div>
      {/* 고치기 → 통신 영향 → 수정안 순서. 넓은 화면에서는 오른쪽 칸에 영향과 수정안 */}
      <div className="flex max-w-[1100px] min-w-0 flex-col gap-4">
        <PolicyPreview text={text} />
        {initial !== undefined && policy ? <PolicyFixRequest policy={policy} initial={initial} text={text} /> : null}
      </div>
    </div>
  );
}

/** 네트워크 정책: 지금 걸린 것과 새 정책을 적용하기 전에 보는 영향. 지난 변경은 정책마다 상세 화면에. */
export function PoliciesView() {
  const part = useSearchParams()[0].get("part");
  if (part === "preview") return <div className="h-full overflow-auto"><PreviewPane /></div>;
  return <CurrentPolicies />;
}
