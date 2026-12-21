import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { policyChangeImpactQuery, policyChangesQuery, securityQuery } from "../../api/queries";
import type { NetworkPolicyInfo, PolicyChange } from "../../api/types";
import { ChevronRightIcon } from "../../components/icons";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { YamlEditor } from "../../components/YamlEditor";
import { useNow } from "../../lib/clock";
import { errorMessage } from "../../lib/errors";
import { CLUSTER_NAMESPACE_PARAM, namespaceLabel } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { TEMPLATES } from "../../lib/reach";
import { describePolicy } from "../../lib/security";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { PolicyPreview, ReachImpact } from "./ReachImpact";

const SUMMARY = "flex min-h-[48px] cursor-pointer list-none items-center gap-3 px-5 py-2 hover:bg-raised focus-visible:outline-offset-[-2px] [&::-webkit-details-marker]:hidden";

function Rules({ policy }: { policy: Pick<NetworkPolicyInfo, "kind" | "detail"> }) {
  const rules = useMemo(() => describePolicy(policy), [policy]);
  return rules.map((rule, i) => (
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
  ));
}

function PolicyItem({ policy, open }: { policy: NetworkPolicyInfo; open: boolean }) {
  return (
    <details open={open} className="group border-b border-line">
      <summary className={SUMMARY}>
        <ChevronRightIcon width={14} height={14} className="shrink-0 text-ink-3 group-open:rotate-90" />
        <span className="min-w-0 truncate text-sm font-bold text-ink">{policy.name}</span>
        <span className="shrink-0 text-xs text-ink-3">{policy.kind}</span>
        <span className="ml-auto shrink-0 text-sm text-ink-2">{namespaceLabel(policy.namespace)}</span>
        <span className={`tnum w-24 shrink-0 text-right text-sm ${policy.pods.length === 0 ? "text-ink-3" : "text-ink"}`}>{policy.readable ? `Pod ${policy.pods.length}개` : "알 수 없음"}</span>
      </summary>
      <div className="flex flex-col gap-4 bg-raised px-5 py-4 pl-12 text-sm">
        {policy.readable ? <Rules policy={policy} /> : <p className="text-ink-2">정책이 너무 커서 내용을 저장하지 못했습니다.</p>}
      </div>
    </details>
  );
}

function CurrentPolicies() {
  const [url] = useUrlState();
  // 통신 확인에서 넘어오면 그 정책을 펼쳐 둔다
  const picked = useSearchParams()[0].get("policy");
  const query = useQuery(securityQuery(url.namespace, url.at));
  const data = query.data;
  if (query.isPending) return <SkeletonRows rows={8} height={48} />;
  if (!data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (data.policies.length === 0)
    return <EmptyState title="네트워크 정책이 없습니다" hint={data.collected.networkPolicies ? "이 네임스페이스에 적용되는 정책이 없습니다." : "이 시점에는 정책이 없거나 아직 수집되지 않았습니다."} />;
  return data.policies.map((p) => <PolicyItem key={p.uid} policy={p} open={p.uid === picked} />);
}

const CHANGE: Record<PolicyChange["change"], [string, string]> = { Created: ["만듦", "text-st-healthy"], Updated: ["바꿈", "text-ink-2"], Deleted: ["지움", "text-st-error"] };

function Impact({ change }: { change: PolicyChange }) {
  const query = useQuery(policyChangeImpactQuery(change.policy.uid, change.at));
  if (query.isPending) return <p className="text-sm text-ink-3">달라진 통신을 계산하는 중입니다.</p>;
  if (!query.data) return <p className="text-sm text-st-error">{errorMessage(query.error)}</p>;
  return <ReachImpact impact={query.data} />;
}

function ChangeItem({ change: c, now }: { change: PolicyChange; now: number }) {
  const [open, setOpen] = useState(false);
  const at = parseTime(c.at) ?? now;
  const [text, tone] = CHANGE[c.change];
  const side = (label: string, detail: PolicyChange["before"], missing: string) => (
    <div className="flex min-w-0 flex-col gap-2 rounded-md border border-line bg-surface p-3">
      <h4 className="text-xs font-bold text-ink-3">{label}</h4>
      {detail ? <Rules policy={{ kind: c.policy.kind, detail }} /> : <p className="text-ink-3">{missing}</p>}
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
        <div className="flex flex-col gap-5 bg-raised px-5 py-4 text-sm sm:pl-12">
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

function PolicyHistory() {
  const [url] = useUrlState();
  const now = useNow();
  const query = useQuery(policyChangesQuery(url.namespace, url.at));
  if (query.isPending) return <SkeletonRows rows={6} height={48} />;
  if (!query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (query.data.items.length === 0) return <EmptyState title="지난 7일 동안 바뀐 네트워크 정책이 없습니다" />;
  return (
    <>
      {query.data.items.map((c) => (
        <ChangeItem key={`${c.policy.uid}|${c.at}`} change={c} now={now} />
      ))}
      {query.data.truncated ? <p className="px-5 py-3 text-sm text-ink-3">변경이 많아 최근 것만 보여 줍니다.</p> : null}
    </>
  );
}

function PreviewPane() {
  const [url] = useUrlState();
  const ns = url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM ? url.namespace : "default";
  const [text, setText] = useState(() => TEMPLATES[0]?.text(ns) ?? "");
  return (
    <div className="flex max-w-[1100px] flex-col gap-4 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-ink-2">예시</span>
        {TEMPLATES.map((t) => (
          <button key={t.label} type="button" onClick={() => setText(t.text(ns))} className="h-8 rounded-full border border-line-strong px-3 text-sm text-ink hover:bg-raised">
            {t.label}
          </button>
        ))}
      </div>
      <YamlEditor label="네트워크 정책 YAML" value={text} onChange={setText} className="h-[320px]" />
      <PolicyPreview text={text} />
    </div>
  );
}

const PARTS = [
  { key: "", label: "지금 정책" },
  { key: "changes", label: "변경 기록" },
  { key: "preview", label: "적용 전 미리 보기" },
] as const;

/** 네트워크 정책: 지금 걸린 것, 지난 변경과 그때 달라진 통신, 적용하기 전에 보는 영향. */
export function PoliciesView() {
  const [sp, setSp] = useSearchParams();
  const part = PARTS.find((p) => p.key === sp.get("part"))?.key ?? "";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div role="group" aria-label="네트워크 정책 보기" className="flex shrink-0 flex-wrap gap-x-5 border-b border-line px-5">
        {PARTS.map((p) => (
          <button
            key={p.key}
            type="button"
            aria-pressed={p.key === part}
            onClick={() =>
              setSp((prev) => {
                const next = new URLSearchParams(prev);
                if (p.key) next.set("part", p.key);
                else next.delete("part");
                return next;
              })
            }
            className={`-mb-px h-10 border-b-2 text-sm font-semibold ${p.key === part ? "border-ink text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">{part === "changes" ? <PolicyHistory /> : part === "preview" ? <PreviewPane /> : <CurrentPolicies />}</div>
    </div>
  );
}
