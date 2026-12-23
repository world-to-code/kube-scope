import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { runtimeQuery } from "../../api/queries";
import type { RuntimeJudgement } from "../../api/types";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState, type UrlState } from "../../lib/params";
import { useNow } from "../../lib/clock";
import { formatFull, formatRelative, parseTime } from "../../lib/time";

/** carrySearch 가 다루지 않는 화면별 파라미터(view 등)를 붙인다. */
function withParams(search: string, params: Record<string, string>): string {
  const sp = new URLSearchParams(search);
  for (const [k, v] of Object.entries(params)) sp.set(k, v);
  return `?${sp.toString()}`;
}

const LEVEL: Record<string, { label: string; tone: string }> = {
  critical: { label: "심각", tone: "bg-st-error-soft text-st-error" },
  anomalous: { label: "이상", tone: "bg-st-degraded-soft text-st-degraded" },
};
const ENTRY: Record<string, { label: string; hint: string }> = {
  exec: { label: "밖에서 들어온 셸", hint: "kubectl exec 나 KubeScope 터미널처럼 컨테이너 밖에서 들어온 셸입니다. 누가 들어왔는지는 감사 기록에서 봅니다." },
  rce: { label: "웹 서버가 띄운 셸", hint: "웹 서버·언어 런타임이 셸을 띄웠습니다. 원격 실행(웹셸, 명령 주입)일 때의 모양입니다." },
};

/**
 * 런타임 판단: 런타임 이상 판단기가 파드 안 세션을 이상·심각으로 올린 기록. 알림과 챗봇 보고서는 한 줄이라
 * 왜(신호와 점수)와 무엇을(실행한 명령) 여기서 본다. 읽기만 한다. 명령은 그 파드의 로그 권한이 있어야 보인다.
 */
export function RuntimeView() {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const pod = sp.get("pod");
  // "0.8 이상" 칩: 심각만 (주소에 남겨 공유된다)
  const severe = sp.get("score") === "0.8";
  const query = useQuery(runtimeQuery(url.namespace, url.at));
  if (query.isPending) return <SkeletonRows rows={4} height={96} />;
  if (!query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const data = query.data;
  const all = pod ? data.items.filter((j) => j.pod === pod) : data.items;
  const items = severe ? all.filter((j) => j.score >= 0.8) : all;
  const critical = items.filter((j) => j.level === "critical").length;
  return (
    <div className="flex flex-col">
      <p className="border-b border-line px-5 py-3 text-sm text-ink-2">
        {`최근 24시간${url.at ? " (고른 시점까지)" : ""}에 파드 안에서 실행된 셸을 점수로 판단했습니다. 0.5 부터 이상, 0.8 부터 심각이며 알림만 보냅니다.`}
        {critical > 0 ? <strong className="ml-1 text-st-error">{`심각 ${critical}건.`}</strong> : null}
        {data.hidden > 0 ? <span className="ml-1">{`로그 권한이 없는 파드의 판단 ${data.hidden}건은 뺐습니다.`}</span> : null}
        {data.truncated || data.more ? <span className="ml-1">오래된 것은 빠졌을 수 있습니다.</span> : null}
      </p>
      {all.length > 0 ? (
        <div role="radiogroup" aria-label="점수" className="flex gap-1.5 border-b border-line px-5 py-2">
          {([[false, `모두 ${all.length}`], [true, `0.8 이상 ${all.filter((j) => j.score >= 0.8).length}`]] as const).map(([on, label]) => (
            <button
              key={label}
              type="button"
              role="radio"
              aria-checked={severe === on}
              onClick={() =>
                setSp((prev) => {
                  const next = new URLSearchParams(prev);
                  if (on) next.set("score", "0.8");
                  else next.delete("score");
                  return next;
                }, { replace: true })
              }
              className={`tnum h-8 rounded-full border px-3 text-xs font-semibold ${severe === on ? "border-ink bg-ink text-surface" : "border-line-strong bg-surface text-ink-2 hover:bg-raised"}`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {pod ? (
        <p className="border-b border-line px-5 py-2 text-sm text-ink-2">
          {`파드 ${pod} 의 판단만 보고 있습니다. `}
          <Link to={{ search: withParams(carrySearch(url), { view: "runtime" }) }} className="font-semibold text-accent hover:underline">
            모두 보기
          </Link>
        </p>
      ) : null}
      {data.state === "not_configured" ? (
        <EmptyState title="런타임 판단을 읽도록 설정되지 않았습니다" hint="backend 에 LOKI_URL 과 RUNTIME_JUDGE_LOKI_SELECTOR(판단기 로그 스트림)를 주면 보입니다. 다른 클러스터를 보고 있으면 그 클러스터의 판단은 여기서 읽지 않습니다." />
      ) : data.state === "unavailable" ? (
        <ErrorState error={new Error("Loki 에서 판단기 로그를 읽지 못했습니다")} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState title="이상으로 판단한 세션이 없습니다" hint="최근 24시간 동안 볼 수 있는 파드에서 판단이 오른 세션이 없습니다." />
      ) : (
        <ul aria-label="런타임 판단" className="flex max-w-[1500px] flex-col gap-3 p-4 sm:px-5">
          {items.map((j) => (
            <RuntimeCard key={j.session} j={j} url={url} />
          ))}
        </ul>
      )}
    </div>
  );
}

function RuntimeCard({ j, url }: { j: RuntimeJudgement; url: UrlState }) {
  const live = useNow();
  const now = url.atMs ?? live;
  const at = parseTime(j.at);
  const first = parseTime(j.firstAt);
  const flagged = parseTime(j.flaggedAt);
  const lv = LEVEL[j.level] ?? { label: j.level, tone: "bg-raised text-ink-2" };
  const entry = ENTRY[j.entry] ?? { label: j.entry, hint: "" };
  const podLink = j.ref ? { pathname: "/explore", search: carrySearch(url, { namespace: namespaceParam(j.namespace), uid: j.ref.uid }) } : null;
  return (
    <li className={`rounded-lg border bg-surface ${j.level === "critical" ? "border-st-error/50" : "border-line"}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
        <span className={`rounded px-1.5 py-px text-xs font-bold ${lv.tone}`}>{`${lv.label} ${j.score.toFixed(2)}`}</span>
        <KindBadge kind="Pod" />
        {podLink ? (
          <Link to={podLink} className="min-w-0 truncate text-sm font-bold break-all text-ink hover:text-accent hover:underline" title="관계 그래프에서 이 파드 보기">
            {j.pod}
          </Link>
        ) : (
          <span className="min-w-0 truncate text-sm font-bold break-all text-ink" title="지금은 없는 파드입니다">
            {j.pod}
          </span>
        )}
        <span className="text-sm text-ink-2">{namespaceLabel(j.namespace)}</span>
        <span className="text-sm text-ink-2" title={entry.hint}>
          {entry.label}
        </span>
        {j.securityTest ? (
          <span className="rounded bg-raised px-1.5 py-px text-xs font-semibold text-ink-2" title="kube-chatops/purpose=security-test: 일부러 공격받게 둔 워크로드">
            시험 공격 대상
          </span>
        ) : null}
        {at !== null ? (
          <span className="ml-auto text-xs text-ink-3" title={formatFull(at)}>
            {`판단 ${formatFull(flagged ?? first ?? at)}${first !== null && flagged !== null && first !== flagged ? ` (처음 ${formatFull(first)})` : ""}${flagged !== null && at > flagged ? ` · 마지막 갱신 ${formatRelative(at, now)}` : ` · ${formatRelative(at, now)}`}`}
          </span>
        ) : null}
      </div>
      <div className="grid gap-x-6 gap-y-3 border-t border-line px-4 py-3 lg:grid-cols-2">
        <section aria-label="판단 이유">
          <h3 className="mb-1 text-xs font-semibold text-ink-3">이유</h3>
          <ul className="flex flex-col gap-1 text-sm">
            {j.reasons.map((r) => (
              <li key={r.code + r.match} className="flex gap-2">
                <span className="tnum w-10 shrink-0 text-right text-ink-3">{`+${r.score.toFixed(2)}`}</span>
                <span className="min-w-0 text-ink">
                  {r.text}
                  {r.match ? <code className="ml-1 rounded bg-raised px-1 font-mono text-xs break-all text-ink-2">{r.match}</code> : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
        <section aria-label="실행한 명령">
          <h3 className="mb-1 text-xs font-semibold text-ink-3">{`실행한 명령 (최근 ${j.commands.length}개, 실행한 사람이 쓴 글)`}</h3>
          {j.commands.length === 0 ? (
            <p className="text-sm text-ink-3">기록된 명령이 없습니다 (커널 기록으로만 판단).</p>
          ) : (
            <ol className="flex max-h-56 flex-col gap-0.5 overflow-auto rounded bg-raised p-2 font-mono text-xs text-ink">
              {j.commands.map((c, i) => (
                <li key={i} className="break-all whitespace-pre-wrap">
                  {c}
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
      {podLink ? (
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line px-4 py-2 text-sm">
          <Link to={{ ...podLink, search: carrySearch(url, { namespace: namespaceParam(j.namespace), uid: j.ref?.uid ?? null, tab: "events" }) }} className="font-semibold text-accent hover:underline">
            이 파드의 이벤트
          </Link>
          {j.entry === "exec" ? (
            <Link to={{ pathname: "/access", search: withParams(carrySearch(url), { view: "audit" }) }} className="font-semibold text-accent hover:underline">
              터미널 감사 기록
            </Link>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
