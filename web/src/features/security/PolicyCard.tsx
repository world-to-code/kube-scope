import { useMemo, useState } from "react";
import type { NetworkPolicyInfo } from "../../api/types";
import { YamlEditor } from "../../components/YamlEditor";
import { namespaceLabel } from "../../lib/kinds";
import { describePolicy, type PolicySection } from "../../lib/security";

export type Direction = "in" | "out";
const DIRECTION: Record<Direction, { word: string; label: string }> = { in: { word: "들어오는", label: "들어오는 통신" }, out: { word: "나가는", label: "나가는 통신" } };

function Section({ section: s }: { section: PolicySection }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className={`self-start rounded px-1.5 py-0.5 text-xs font-bold ${s.deny || s.lines.length === 0 ? "bg-st-error-soft text-st-error" : "bg-st-healthy-soft text-st-healthy"}`}>{s.deny ? "차단" : s.lines.length === 0 ? "허용하는 곳 없음" : "허용"}</span>
      {s.lines.map((l, i) => (
        <div key={i} className="flex items-start gap-3 rounded-md border border-line px-3 py-2">
          <ul className="min-w-0 flex-1">
            {l.peer.split(" 또는 ").map((p) => (
              <li key={p} className="break-words text-ink">
                {p}
              </li>
            ))}
          </ul>
          <span className="tnum max-w-[45%] shrink-0 text-right font-semibold break-words text-ink-2">{l.ports}</span>
        </div>
      ))}
    </div>
  );
}

/** 정책의 규칙: 방향마다 누구와 어느 포트로 통하는지. only 를 주면 그 방향만 보인다. */
export function PolicyRules({ policy, only }: { policy: Pick<NetworkPolicyInfo, "kind" | "detail">; only?: Direction }) {
  const rules = useMemo(() => describePolicy(policy), [policy]);
  return rules.map((rule, i) => (
    <div key={i} className="flex flex-col gap-3 text-sm">
      {rules.length > 1 || only ? null : <p className="text-ink-2">대상 파드: {rule.select}</p>}
      {rules.length > 1 ? <p className="font-semibold text-ink">대상 파드: {rule.select}</p> : null}
      <div className={only ? "" : "grid gap-x-6 gap-y-4 lg:grid-cols-2"}>
        {(only ? [only] : (["in", "out"] as const)).map((d) => {
          const sections = rule.sections.filter((s) => s.title.startsWith(DIRECTION[d].word));
          return (
            <div key={d} className="flex min-w-0 flex-col gap-2">
              {only ? null : <h4 className="font-bold text-ink">{DIRECTION[d].label}</h4>}
              {sections.length === 0 ? <p className="text-ink-3">이 정책이 제한하지 않습니다.</p> : null}
              {sections.map((s) => (
                <Section key={s.title} section={s} />
              ))}
            </div>
          );
        })}
      </div>
    </div>
  ));
}

function SpecYaml({ policy }: { policy: NetworkPolicyInfo }) {
  const [yaml, setYaml] = useState<string | null>(null);
  // 저장해 둔 것은 규칙뿐이라 주석이나 라벨은 없다. Cilium 정책은 풀어서 저장하므로 원문을 만들 수 없다.
  if (policy.kind !== "NetworkPolicy" || !policy.readable) return null;
  const open = async () => {
    const { stringify } = await import("yaml");
    setYaml(stringify({ apiVersion: "networking.k8s.io/v1", kind: policy.kind, metadata: { name: policy.name, namespace: policy.namespace }, spec: policy.detail.spec }));
  };
  return (
    <>
      <button type="button" aria-expanded={yaml !== null} onClick={() => (yaml === null ? void open() : setYaml(null))} className="self-start text-sm font-semibold text-accent hover:underline">
        {yaml === null ? "YAML 보기" : "YAML 접기"}
      </button>
      {yaml === null ? null : <YamlEditor label={`${policy.name} YAML`} value={yaml} readOnly className="h-[280px]" />}
    </>
  );
}

/** 네트워크 정책 하나: 누구에게 걸리고 무엇을 허용하는지 */
export function PolicyCard({ policy, only, anchor }: { policy: NetworkPolicyInfo; only?: Direction; anchor?: boolean }) {
  return (
    <article aria-label={policy.name} ref={anchor ? (el) => el?.scrollIntoView?.({ block: "start" }) : undefined} className={`flex flex-col gap-3 rounded-lg border bg-surface p-4 ${anchor ? "border-accent" : "border-line-strong"}`}>
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-base font-bold break-all text-ink">{policy.name}</h3>
        <span className="text-xs text-ink-3">{policy.kind}</span>
        <span className="tnum ml-auto text-sm text-ink-2">
          {namespaceLabel(policy.namespace)}, 파드 {policy.pods.length}개에 적용
        </span>
      </header>
      {policy.readable ? <PolicyRules policy={policy} {...(only ? { only } : {})} /> : <p className="text-sm text-ink-2">정책이 너무 커서 내용을 저장하지 못했습니다.</p>}
      <SpecYaml policy={policy} />
    </article>
  );
}
