import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { problemContextQuery } from "../../api/queries";
import type { SharedProblem, SharedWorkload } from "../../api/types";
import { KindBadge } from "../../components/KindBadge";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_TEXT } from "../../components/statusClasses";
import { namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { explainReason, sinceIsKnown } from "../../lib/problems";
import { formatHm, parseTime } from "../../lib/time";

const SHOWN = 6;

function relation(p: SharedProblem): string {
  const n = p.affected.length.toLocaleString("ko-KR");
  return p.resource.kind === "Node" ? `이 노드에서 실행되는 워크로드 ${n}개에도 문제가 있습니다` : `이 볼륨을 쓰는 워크로드 ${n}개에도 문제가 있습니다`;
}

/** 문제가 있는 Node·볼륨과, 그것을 쓰면서 역시 문제가 있는 워크로드. 원인이라고 하지 않는다. */
export function SharedProblems({ refTime, oldest }: { refTime: number; oldest: number | null }) {
  const [url] = useUrlState();
  const items = useQuery(problemContextQuery(url.namespace, url.at)).data?.shared ?? [];
  if (items.length === 0) return null;

  const from = (iso: string | null) => {
    const t = parseTime(iso);
    return t !== null && sinceIsKnown(t, oldest) ? `${formatHm(t, refTime)}부터` : "시작 시각 모름";
  };
  const open = (uid: string, namespace: string) => ({
    pathname: "/explore",
    search: carrySearch(url, { namespace: url.namespace ?? namespaceParam(namespace), uid, tab: "graph" }),
  });
  const workload = (w: SharedWorkload) => (
    <li key={w.root.uid} className="min-w-0">
      <Link to={open(w.root.uid, w.root.namespace)} className="flex min-w-0 flex-wrap items-center gap-x-2 rounded-md px-2 py-1.5 hover:bg-raised">
        <span className="flex max-w-full min-w-0 items-center gap-2">
          <StatusIcon status={w.status} size={14} />
          <span className="truncate text-base font-semibold text-ink" title={w.root.name}>
            {w.root.name}
          </span>
        </span>
        <span className="text-sm text-ink-3">{namespaceLabel(w.root.namespace)}</span>
        <span className="tnum text-sm text-ink-2">
          Pod {w.pods}개, {from(w.since)}
        </span>
      </Link>
    </li>
  );

  return (
    <section aria-labelledby="shared-title" className="min-w-0 rounded-xl border border-line bg-surface">
      <div className="px-5 pt-4 pb-3">
        <h2 id="shared-title" className="display text-lg">
          함께 쓰는 리소스에도 문제가 있습니다
        </h2>
        <p className="mt-0.5 text-sm text-ink-3">기록된 연결만 보여 줍니다. 어느 쪽이 원인인지는 판단하지 않습니다.</p>
      </div>
      <ul>
        {items.map((p) => (
          <li key={p.resource.uid} className="border-t border-line px-5 py-3">
            <Link to={open(p.resource.uid, p.resource.namespace)} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md hover:bg-raised">
              <KindBadge kind={p.resource.kind} />
              <span className="min-w-0 truncate text-lg font-bold text-ink">{p.resource.name}</span>
              <span className={`text-base font-semibold ${STATUS_TEXT[p.resource.status]}`}>{explainReason(p.resource.reason) ?? p.resource.reason}</span>
              <span className="tnum text-sm text-ink-2">{from(p.since)}</span>
            </Link>
            <p className="mt-2 text-base text-ink-2">{relation(p)}</p>
            <ul className="mt-1 -ml-2 grid grid-cols-1 lg:grid-cols-2">{p.affected.slice(0, SHOWN).map(workload)}</ul>
            {p.affected.length > SHOWN ? (
              <details className="mt-1">
                <summary className="cursor-pointer py-1 text-sm font-bold text-accent">나머지 {p.affected.length - SHOWN}개</summary>
                <ul className="-ml-2 grid grid-cols-1 lg:grid-cols-2">{p.affected.slice(SHOWN).map(workload)}</ul>
              </details>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
