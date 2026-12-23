import { useQuery } from "@tanstack/react-query";
import type { CSSProperties } from "react";
import { reachCheckQuery, securityQuery, type ReachRequest } from "../../api/queries";
import type { ReachPeer, ReachStep, ReachVerdict } from "../../api/types";
import { ArrowRightIcon, CloseIcon } from "../../components/icons";
import { errorMessage } from "../../lib/errors";
import { useUrlState } from "../../lib/params";
import { explainStep, isOpen, portText, STROKE, VERDICT_LABEL, VERDICT_SENTENCE } from "../../lib/reach";
import { PolicyCard } from "./PolicyCard";

const SOFT: Record<ReachVerdict, string> = {
  allow: "bg-st-healthy-soft text-st-healthy",
  limited: "bg-st-degraded-soft text-st-degraded",
  mixed: "bg-st-degraded-soft text-st-degraded",
  deny: "bg-st-error-soft text-st-error",
  unknown: "bg-raised text-ink-2",
};
const free = (s: ReachStep) => s.verdict === "allow" && (s.reason === "no_policy" || s.reason === "host_network" || s.kind === "dns" || s.kind === "service");

/** 네임스페이스 안의 워크로드를 답이 같은 것끼리 */
function PeerList({ peers, onOpen }: { peers: readonly ReachPeer[]; onOpen: (uid: string) => void }) {
  const text = (p: ReachPeer) => (p.verdict === "limited" ? portText(p.ports, p.except) : VERDICT_LABEL[p.verdict]);
  const groups = new Map<string, ReachPeer[]>();
  for (const p of peers) groups.set(text(p), [...(groups.get(text(p)) ?? []), p]);
  if (groups.size < 2) return null;
  return (
    <dl aria-label="워크로드마다" className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
      {[...groups.entries()].map(([label, list]) => (
        <div key={label} className="contents">
          <dt className={`font-bold ${STROKE[list[0]?.verdict ?? "unknown"]}`}>{label}</dt>
          <dd className="flex flex-wrap gap-x-3 gap-y-0.5">
            {list.map((p) => (
              <button key={p.target.uid} type="button" onClick={() => onOpen(p.target.uid)} className="font-semibold text-ink underline-offset-2 hover:text-accent hover:underline">
                {p.target.name}
              </button>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** 두 곳 사이의 답 하나: 결론, 양쪽에서 왜 그런지, 그렇게 만든 정책의 내용. */
/** 까닭 칸 순서: 나갈 때 · 들어올 때 · Service, DNS 는 막혔을 때만 끝에 */
const STEP_ORDER: Record<ReachStep["kind"], number> = { egress: 0, ingress: 1, service: 2, dns: 3 };

export function ReachPath({ request, peers = [], onOpen, onTest, onClose }: { request: ReachRequest; /** 상대가 네임스페이스일 때 그 안의 워크로드 */ peers?: readonly ReachPeer[]; onOpen?: (uid: string) => void; onTest?: () => void; onClose: () => void }) {
  const [url] = useUrlState();
  const query = useQuery(reachCheckQuery(request, url.at));
  const policies = useQuery(securityQuery(null, url.at)).data?.policies ?? [];
  const result = query.data;
  const from = result?.from.name ?? "";
  const to = result?.to.target?.name ?? result?.to.host ?? "";
  const steps = result?.steps ?? [];
  const shown = steps.filter((s) => s.kind === "egress" || s.kind === "ingress" || s.kind === "service" || !free(s)).sort((a, b) => STEP_ORDER[a.kind] - STEP_ORDER[b.kind]);
  const title = (s: ReachStep) => ({ dns: "DNS 조회", service: "Service", egress: `${from}에서 나갈 때`, ingress: `${to}에 들어올 때` })[s.kind];
  return (
    <section aria-label="두 곳 사이의 통신" className="flex flex-col gap-4 bg-surface">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {result ? (
          <>
            <h3 className="flex min-w-0 flex-wrap items-center gap-2 text-base font-bold text-ink">
              <span className="break-all">{from}</span>
              <ArrowRightIcon width={15} height={15} className="shrink-0 text-ink-3" />
              <span className="break-all">
                {to}
                {result.port > 0 ? ` ${result.port}/${result.protocol}` : ""}
              </span>
            </h3>
            <span className={`rounded px-2 py-0.5 text-sm font-bold ${SOFT[result.verdict]}`}>{VERDICT_SENTENCE[result.verdict]}</span>
          </>
        ) : (
          <span className="text-sm text-ink-3">{query.isError ? "확인하지 못했습니다." : "확인하는 중입니다."}</span>
        )}
        <span className="ml-auto flex items-center gap-2">
          {onTest ? (
            <button type="button" onClick={onTest} className="h-8 rounded-md border border-line-strong px-3 text-sm font-bold text-ink hover:bg-raised">
              포트를 정해 시험
            </button>
          ) : null}
          <button type="button" aria-label="닫기" onClick={onClose} className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-2 hover:bg-raised">
            <CloseIcon width={14} height={14} />
          </button>
        </span>
      </div>
      {query.isError ? (
        <p role="alert" className="text-sm font-semibold text-st-error">
          {errorMessage(query.error)}
        </p>
      ) : null}
      {onOpen ? <PeerList peers={peers} onOpen={onOpen} /> : null}
      {result && steps.every(free) ? <p className="text-sm text-ink-2">{result.to.target ? "양쪽 모두 이 통신을 제한하는 네트워크 정책이 없습니다." : `${from}에서 나가는 통신을 제한하는 네트워크 정책이 없습니다.`}</p> : null}
      {result && !steps.every(free) ? (
        <ul aria-label="까닭" className="grid items-stretch gap-3 lg:grid-cols-[repeat(var(--n),minmax(0,1fr))]" style={{ "--n": shown.length } as CSSProperties}>
          {shown.map((s) => (
              <li key={s.kind} className={`flex min-w-0 flex-col gap-2 rounded-xl border bg-surface p-4 ${s.verdict === "deny" ? "border-st-error/50" : "border-line"}`}>
                <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-ink">
                  {title(s)}
                  <span className={STROKE[s.verdict]}>{s.verdict === "mixed" ? "파드마다 다름" : isOpen(s.verdict) ? "통과" : VERDICT_LABEL[s.verdict]}</span>
                </p>
                <p className="text-sm text-ink-2">{explainStep(s, from, to)}</p>
                {s.l7.length > 0 && s.kind !== "dns" ? <p className="text-sm text-ink-2">{s.l7.join(", ")} 규칙으로 더 제한합니다.</p> : null}
                {policies
                  .filter((p) => s.policies.some((r) => r.uid === p.uid))
                  .map((p) => (
                    <PolicyCard key={p.uid} policy={p} only={s.kind === "ingress" ? "in" : "out"} />
                  ))}
              </li>
            ))}
        </ul>
      ) : null}
    </section>
  );
}
