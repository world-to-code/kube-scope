import type { ReactNode } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { problemContextQuery } from "../../api/queries";
import type { ChangedConfig, SharedProblem, SharedWorkload } from "../../api/types";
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

/** 바뀐 키. 볼 수 없거나 싣지 못한 것이 있으면 그것도 적는다. */
function changedKeys(c: ChangedConfig): string {
  const shown = c.keys.slice(0, SHOWN);
  const rest = c.keys.length - shown.length;
  const parts = [shown.join(", ")];
  if (rest > 0) parts.push(c.keysMore ? `외 ${rest}개 이상` : `외 ${rest}개`);
  else if (c.keysMore) parts.push("외 더 있음");
  if (c.keysHidden) parts.push(c.keys.length > 0 ? "(볼 권한이 없는 키는 빠져 있습니다)" : "볼 권한이 없는 키");
  return parts.filter(Boolean).join(" ");
}

/** 문제가 있는 워크로드와 이어진 것: 함께 쓰는 Node·볼륨의 문제, 직전에 바뀐 ConfigMap. 원인이라고 하지 않는다. */
export function SharedProblems({ refTime, oldest }: { refTime: number; oldest: number | null }) {
  const [url] = useUrlState();
  const data = useQuery(problemContextQuery(url.namespace, url.at)).data;
  const shared = data?.shared ?? [];
  // 남아 있는 첫 기록부터 문제였으면 실제 시작은 더 먼저일 수 있다. 바뀐 뒤에 시작됐다고 할 수 없다.
  const changed = (data?.changed ?? []).flatMap((c) => {
    const affected = c.affected.filter((w) => {
      const t = parseTime(w.since);
      return t !== null && sinceIsKnown(t, oldest);
    });
    return affected.length > 0 ? [{ ...c, affected }] : [];
  });
  if (shared.length === 0 && changed.length === 0) return null;

  const hm = (iso: string) => {
    const t = parseTime(iso);
    return t === null ? "" : formatHm(t, refTime);
  };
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
  const workloads = (affected: SharedWorkload[]) => (
    <>
      <ul className="mt-1 -ml-2 grid grid-cols-1 lg:grid-cols-2">{affected.slice(0, SHOWN).map(workload)}</ul>
      {affected.length > SHOWN ? (
        <details className="mt-1">
          <summary className="cursor-pointer py-1 text-sm font-bold text-accent">나머지 {affected.length - SHOWN}개</summary>
          <ul className="-ml-2 grid grid-cols-1 lg:grid-cols-2">{affected.slice(SHOWN).map(workload)}</ul>
        </details>
      ) : null}
    </>
  );

  return (
    <>
      {shared.length > 0 ? (
        <Section id="shared-title" title="함께 쓰는 리소스에도 문제가 있습니다" note="기록된 연결만 보여 줍니다. 어느 쪽이 원인인지는 판단하지 않습니다.">
          {shared.map((p) => (
            <li key={p.resource.uid} className="border-t border-line px-5 py-3">
              <Link to={open(p.resource.uid, p.resource.namespace)} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md hover:bg-raised">
                <KindBadge kind={p.resource.kind} />
                <span className="min-w-0 truncate text-lg font-bold text-ink">{p.resource.name}</span>
                <span className={`text-base font-semibold ${STATUS_TEXT[p.resource.status]}`}>{explainReason(p.resource.reason) ?? p.resource.reason}</span>
                <span className="tnum text-sm text-ink-2">{from(p.since)}</span>
              </Link>
              <p className="mt-2 text-base text-ink-2">{relation(p)}</p>
              {workloads(p.affected)}
            </li>
          ))}
        </Section>
      ) : null}
      {changed.length > 0 ? (
        <Section
          id="changed-title"
          title="문제가 시작되기 전에 설정이 바뀌었습니다"
          note="문제가 시작되기 전 1시간 안에 값이 바뀐 ConfigMap 중 마지막 변경입니다. 시간 순서만 보여 주며, 원인이라는 뜻은 아닙니다."
        >
          {changed.map((c) => (
            <li key={`${c.resource.uid}/${c.at}`} className="border-t border-line px-5 py-3">
              <Link to={open(c.resource.uid, c.resource.namespace)} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md hover:bg-raised">
                <KindBadge kind={c.resource.kind} />
                <span className="min-w-0 truncate text-lg font-bold text-ink">{c.resource.name}</span>
                <span className="text-sm text-ink-3">{namespaceLabel(c.resource.namespace)}</span>
                <span className="tnum text-base font-semibold text-ink-2">{hm(c.at)}에 바뀜</span>
              </Link>
              <p className="mt-1 text-sm break-words text-ink-2">바뀐 키: {changedKeys(c)}</p>
              <p className="mt-2 text-base text-ink-2">이 ConfigMap 을 쓰는 워크로드 {c.affected.length.toLocaleString("ko-KR")}개에서 그 뒤에 문제가 시작됐습니다</p>
              {workloads(c.affected)}
            </li>
          ))}
        </Section>
      ) : null}
    </>
  );
}

function Section({ id, title, note, children }: { id: string; title: string; note: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="min-w-0 rounded-xl border border-line bg-surface">
      <div className="px-5 pt-4 pb-3">
        <h2 id={id} className="display text-lg">
          {title}
        </h2>
        <p className="mt-0.5 text-sm text-ink-3">{note}</p>
      </div>
      <ul>{children}</ul>
    </section>
  );
}
