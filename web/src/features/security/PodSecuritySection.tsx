import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { securityQuery } from "../../api/queries";
import type { NetworkPolicyInfo, ResourceRef } from "../../api/types";
import { describePolicy } from "../../lib/security";
import { namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { FindingList, CoverageTag } from "./parts";

/** 리소스 상세의 보안 묶음 (Pod). */
export function PodSecuritySection({ pod }: { pod: ResourceRef }) {
  const [url] = useUrlState();
  const query = useQuery(securityQuery(namespaceParam(pod.namespace), url.at));
  if (query.isPending) return <p className="text-sm text-ink-3">불러오는 중입니다.</p>;
  if (!query.data) return <p className="text-sm text-ink-3">보안 정보를 불러오지 못했습니다.</p>;
  const found = query.data.pods.find((p) => p.pod.uid === pod.uid);
  if (!found) return <p className="text-sm text-ink-3">실행 중인 Pod 만 보여 줍니다.</p>;
  return (
    <div className="flex flex-col gap-3">
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1 text-sm">
        <dt className="text-ink-3">들어오는 통신</dt>
        <dd>
          <CoverageTag value={found.ingress} />
        </dd>
        <dt className="text-ink-3">나가는 통신</dt>
        <dd>
          <CoverageTag value={found.egress} />
        </dd>
      </dl>
      {found.policies.length > 0 ? (
        <section aria-label="적용되는 정책" className="flex flex-col gap-2">
          <h4 className="text-sm text-ink-3">적용되는 정책</h4>
          {found.policies.map((ref) => (
            <PolicyRules key={ref.uid || ref.name} name={ref.name} policy={query.data.policies.find((p) => p.uid === ref.uid)} />
          ))}
        </section>
      ) : null}
      {!found.settings ? (
        <p className="text-sm text-ink-3">이 시점에는 권한 설정이 수집되지 않았습니다.</p>
      ) : found.findings.length === 0 ? (
        <p className="text-sm text-ink-2">확인한 권한 설정 항목에서는 눈에 띄는 점이 없습니다.</p>
      ) : (
        <FindingList findings={found.findings} />
      )}
      {found.partial ? <p className="text-xs text-ink-3">컨테이너가 많아 일부만 확인했습니다.</p> : null}
      <Link to={{ pathname: "/security", search: `?${new URLSearchParams([...new URLSearchParams(carrySearch(url, { namespace: namespaceParam(pod.namespace) })), ["view", "reach"], ["w", pod.uid]]).toString()}` }} className="text-sm font-bold text-accent hover:underline">
        이 Pod 의 통신 확인
      </Link>
    </div>
  );
}

/** 정책 하나가 허용·차단하는 상대와 포트. 규칙이 여럿이면(Cilium) 대상도 적는다. */
function PolicyRules({ name, policy }: { name: string; policy: NetworkPolicyInfo | undefined }) {
  const rules = policy?.readable ? describePolicy(policy) : [];
  return (
    <details className="group rounded border border-line">
      <summary className="flex min-h-[40px] cursor-pointer list-none items-center gap-2 px-3 py-1.5 hover:bg-raised [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 truncate text-sm font-bold text-ink">{name}</span>
        {policy ? <span className="shrink-0 text-xs text-ink-3">{policy.kind}</span> : null}
      </summary>
      <div className="flex flex-col gap-3 border-t border-line px-3 py-2 text-sm">
        {!policy ? <p className="text-ink-3">정책 내용을 찾지 못했습니다.</p> : !policy.readable ? <p className="text-ink-3">정책이 너무 커서 내용을 저장하지 못했습니다.</p> : null}
        {rules.map((rule, i) => (
          <div key={i} className="flex flex-col gap-1.5">
            {rules.length > 1 ? (
              <p className="break-words text-ink-2">
                <span className="text-ink-3">대상 </span>
                {rule.select}
              </p>
            ) : null}
            {rule.sections.length === 0 ? <p className="text-ink-3">통신 규칙이 없습니다.</p> : null}
            {rule.sections.map((s) => (
              <div key={s.title}>
                <p className={`font-bold ${s.deny ? "text-st-error" : "text-ink"}`}>{s.title}</p>
                {s.lines.length === 0 ? <p className="text-ink-2">{s.empty}</p> : null}
                <ul>
                  {s.lines.map((l, j) => (
                    <li key={j} className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] gap-3 border-b border-line py-1 text-ink-2 last:border-b-0">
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
