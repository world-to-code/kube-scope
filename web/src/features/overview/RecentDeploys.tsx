import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { rolloutsQuery } from "../../api/queries";
import { ChevronRightIcon } from "../../components/icons";
import { RolloutCommit } from "../../components/RolloutCommit";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { replaySearch, rolloutWindow } from "../../lib/replay";
import { useNow } from "../../lib/clock";

const SPAN_MS = 6 * 60 * 60 * 1000;
const SHOWN = 5;

/**
 * 최근 배포: 지난 6시간에 시작된 배포와 그 커밋. 문제가 생겼을 때 "방금 뭐가 나갔나" 를 개요에서 바로 본다.
 * 줄을 누르면 그 배포의 재연으로 간다. 배포가 없으면 자리를 차지하지 않는다.
 */
export function RecentDeploys() {
  const [url] = useUrlState();
  const now = useNow();
  const q = useQuery(rolloutsQuery({ namespace: url.namespace, spanMs: SPAN_MS, at: url.at }));
  const items = q.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="deploys-title" className="flex min-w-0 flex-col rounded-xl border border-line bg-surface shadow-card">
      <div className="flex items-baseline justify-between gap-3 px-5 pt-4 pb-2">
        <h2 id="deploys-title" className="text-base font-bold text-ink">
          최근 배포
        </h2>
        <Link to={{ pathname: "/rollouts", search: carrySearch(url) }} aria-label={`6시간 동안 ${items.length}건 모두 보기`} className="inline-flex items-center gap-1 text-sm font-semibold text-accent hover:underline">
          {`6시간 ${items.length}건`}
          <ChevronRightIcon width={14} height={14} />
        </Link>
      </div>
      <ul aria-label="최근 배포">
        {items.slice(0, SHOWN).map((r) => {
          const win = rolloutWindow(r, now);
          return (
            <li key={`${r.replicaSet.uid}-${r.startedAt}`} className="border-t border-line">
              <div className="relative flex items-start gap-3 px-5 py-2 hover:bg-raised">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <Link
                      to={{ pathname: `/replay/${encodeURIComponent(r.workload.uid)}`, search: replaySearch({ namespace: url.namespace, from: win.from, to: win.to, via: "overview" }) }}
                      aria-label={`${r.workload.name} 재연 보기`}
                      title={r.workload.name}
                      className="truncate text-sm font-bold text-ink after:absolute after:inset-0 focus-visible:outline-offset-2"
                    >
                      {r.workload.name}
                    </Link>
                    <span className="shrink-0 text-xs text-ink-3">{namespaceLabel(r.workload.namespace)}</span>
                  </span>
                  <RolloutCommit rollout={r} />
                </span>
                <time dateTime={r.startedAt} title={formatFull(parseTime(r.startedAt) ?? now)} className="tnum shrink-0 pt-0.5 text-xs text-ink-3">
                  {formatRelative(parseTime(r.startedAt) ?? now, now)}
                </time>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
