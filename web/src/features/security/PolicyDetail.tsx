import { useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { securityQuery } from "../../api/queries";
import type { NetworkPolicyInfo } from "../../api/types";
import { ChevronRightIcon } from "../../components/icons";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { YamlEditor } from "../../components/YamlEditor";
import { namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { flowSide } from "../../lib/policyMap";
import { policyPath, policySearch } from "../../lib/policyPath";
import { FlowMap } from "./FlowMap";
import { PolicyRules } from "./PolicyCard";
import { PolicyHistory, PreviewPane, policyMembers } from "./PoliciesView";

const TABS = [
  { id: "", label: "규칙" },
  { id: "history", label: "변경 기록" },
  { id: "preview", label: "적용 전 미리 보기" },
] as const;

/** 저장해 둔 규칙으로 만든 YAML. 주석·라벨은 없고, Cilium 정책은 풀어서 저장하므로 만들 수 없다 */
function useYaml(policy: NetworkPolicyInfo | undefined): string | null | undefined {
  const [yaml, setYaml] = useState<{ uid: string; text: string | null } | null>(null);
  const can = policy !== undefined && policy.kind === "NetworkPolicy" && policy.readable;
  useEffect(() => {
    if (!policy || !can) return;
    let live = true;
    void import("yaml").then(({ stringify }) => {
      if (live) setYaml({ uid: policy.uid, text: stringify({ apiVersion: "networking.k8s.io/v1", kind: policy.kind, metadata: { name: policy.name, namespace: policy.namespace }, spec: policy.detail.spec }) });
    });
    return () => {
      live = false;
    };
  }, [policy, can]);
  if (!policy) return undefined;
  if (!can) return null;
  return yaml?.uid === policy.uid ? yaml.text : undefined;
}

/** 정책 상세: 규칙 · 변경 기록 · 적용 전 미리 보기. 오른쪽에 적용된 파드와 함께 걸린 정책 */
const HEAD_BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised";

export default function PolicyDetail() {
  const { ns = "", name = "" } = useParams();
  const [sp, setSp] = useSearchParams();
  const [url] = useUrlState();
  const carry = carrySearch({ ...url, namespace: ns });
  const kind = sp.get("kind") ?? "NetworkPolicy";
  const tab = TABS.find((t) => t.id === (sp.get("tab") ?? "")) ?? TABS[0];
  const query = useQuery(securityQuery(ns, url.at));
  const data = query.data;
  const policy = data?.policies.find((p) => p.namespace === ns && p.name === name && p.kind === kind) ?? data?.policies.find((p) => p.namespace === ns && p.name === name);
  const yaml = useYaml(policy);
  const members = useMemo(() => (data && policy ? policyMembers(data, policy) : []), [data, policy]);
  const others = useMemo(() => {
    if (!data || !policy) return [];
    const on = new Set(policy.pods);
    return data.policies.filter((p) => p.uid !== policy.uid && p.pods.some((uid) => on.has(uid)));
  }, [data, policy]);

  const crumbs = (
    <nav aria-label="위치" className="flex min-w-0 flex-wrap items-center gap-1 text-sm text-ink-2">
      <Link to={{ pathname: "/network", search: carry }} className="hover:text-ink hover:underline">
        통신
      </Link>
      <ChevronRightIcon width={12} height={12} className="text-ink-3" />
      <Link to={{ pathname: "/network", search: `?${new URLSearchParams([...new URLSearchParams(carry), ["view", "policies"]]).toString()}` }} className="hover:text-ink hover:underline">
        정책
      </Link>
      <ChevronRightIcon width={12} height={12} className="text-ink-3" />
      <span>{namespaceLabel(ns)}</span>
    </nav>
  );
  if (query.isPending) return <SkeletonRows rows={8} height={48} />;
  if (!data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!policy)
    return (
      <div className="flex flex-col gap-4 p-5">
        {crumbs}
        <EmptyState title={`${name} 정책이 없습니다`} hint="지워졌거나 이 시점에는 없던 정책입니다. 지난 변경은 감사 기록에서 봅니다." />
      </div>
    );
  const pick = (id: string) =>
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      if (id) next.set("tab", id);
      else next.delete("tab");
      return next;
    });

  return (
    <div className="h-full overflow-y-auto bg-bg">
      <div className="mx-auto flex max-w-[1400px] flex-col gap-4 p-5">
        {crumbs}
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-2xl font-bold break-all text-ink">{policy.name}</h1>
            <span className="rounded-full bg-raised px-2 py-px text-xs font-semibold text-ink-2">{policy.kind}</span>
            <span className="tnum text-sm text-ink-2">{`파드 ${policy.pods.length}개에 적용`}</span>
          </div>
          {/* 머리 동작: 자세히 보기(YAML·기록), 고치기(적용 전 미리 보기에서 시작해 수정안으로) */}
          <div className="flex shrink-0 gap-2">
            <Link to={`/inspect/${encodeURIComponent(policy.uid)}`} className={HEAD_BUTTON}>
              자세히 보기
            </Link>
            {tab.id === "preview" ? null : (
              <button type="button" onClick={() => pick("preview")} className={HEAD_BUTTON}>
                고치기
              </button>
            )}
          </div>
        </header>
        <div role="group" aria-label="정책 상세" className="flex gap-x-5 border-b border-line">
          {TABS.map((t) => (
            <button key={t.label} type="button" aria-pressed={t === tab} onClick={() => pick(t.id)} className={`h-10 shrink-0 border-b-2 text-sm font-semibold ${t === tab ? "border-ink text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}>
              {t.label}
            </button>
          ))}
        </div>

        {tab.id === "history" ? (
          <div className="overflow-hidden rounded-lg border border-line bg-surface">
            <PolicyHistory policy={policy} />
          </div>
        ) : tab.id === "preview" ? (
          yaml === undefined ? (
            <SkeletonRows rows={4} />
          ) : (
            <div className="-mx-5">
              <PreviewPane key={policy.uid} {...(yaml ? { initial: yaml, policy: { namespace: policy.namespace, name: policy.name } } : {})} />
            </div>
          )
        ) : (
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="flex min-w-0 flex-col gap-4">
              <section aria-label="규칙" className="rounded-xl border border-line bg-surface p-5 shadow-card">
                <FlowMap key={policy.uid} incoming={flowSide([policy], "in")} outgoing={flowSide([policy], "out")} members={members} />
              </section>
              {policy.readable ? (
                <section aria-label="규칙 글" className="rounded-lg border border-line bg-surface p-4 text-sm">
                  <PolicyRules policy={policy} />
                </section>
              ) : (
                <p className="text-sm text-ink-2">정책이 너무 커서 내용을 저장하지 못했습니다.</p>
              )}
              {yaml ? <YamlEditor label={`${policy.name} YAML`} value={yaml} readOnly className="h-[300px]" /> : null}
            </div>
            <aside className="flex flex-col gap-4">
              <section aria-label="적용된 파드" className="rounded-lg border border-line bg-surface">
                <h2 className="border-b border-line px-4 py-2.5 text-sm font-bold text-ink">적용된 파드</h2>
                {members.length === 0 ? (
                  <p className="px-4 py-3 text-sm text-ink-3">고른 파드가 없습니다.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {members.map((m) => (
                      <li key={m.target.uid} className="flex items-center gap-2 px-4 py-2 text-sm">
                        <span className="shrink-0 text-xs text-ink-3">{m.target.kind}</span>
                        <span className="min-w-0 truncate font-semibold text-ink">{m.target.name}</span>
                        <span className="tnum ml-auto shrink-0 text-xs text-ink-2">{`${m.pods}/${m.total}`}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section aria-label="함께 걸린 정책" className="rounded-lg border border-line bg-surface">
                <h2 className="border-b border-line px-4 py-2.5 text-sm font-bold text-ink">함께 걸린 정책</h2>
                {others.length === 0 ? (
                  <p className="px-4 py-3 text-sm text-ink-3">이 정책만 걸려 있습니다.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {others.map((p) => (
                      <li key={p.uid}>
                        <Link to={{ pathname: policyPath(p), search: policySearch(p, carrySearch(url)) }} className="flex items-center gap-2 px-4 py-2 text-sm hover:bg-raised">
                          <span className="min-w-0 truncate font-semibold text-link">{p.name}</span>
                          <span className="ml-auto shrink-0 text-xs text-ink-3">{p.kind}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="border-t border-line px-4 py-2.5 text-xs text-ink-3">같은 파드에 걸린 정책은 허용한 곳을 합쳐서 적용합니다.</p>
              </section>
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}
