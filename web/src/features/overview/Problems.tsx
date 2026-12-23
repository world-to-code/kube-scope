import { memo, useMemo, useState } from "react";
import { Link } from "react-router";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { eventsQuery, fixesQuery, incidentsQuery, metaQuery, problemContextQuery, problemsQuery } from "../../api/queries";
import type { Fix, KubeEvent, ProblemContext, ResourceRef } from "../../api/types";
import { ChevronDownIcon } from "../../components/icons";
import { ErrorState, SkeletonRows } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_TEXT } from "../../components/statusClasses";
import { CLUSTER_NAMESPACE_PARAM, namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState, withView } from "../../lib/params";
import { explainReason, groupProblems, latestEventFor, sinceIsKnown, summarize, type ProblemGroup } from "../../lib/problems";
import { incidentsLink } from "../../lib/recordLinks";
import { canReplay, changedKeysText, replaySearch } from "../../lib/replay";
import { formatDuration, formatFull, formatHm, parseTime, toIso } from "../../lib/time";
import { useFixesVisible } from "../../lib/useFixesVisible";
import { useRefTime } from "../../lib/useRefTime";
import { StateBadge } from "../fixes/StateBadge";
import { CARD } from "./card";
import { ProblemChain } from "./ProblemChain";

/** 문제와 이어진 것 하나: 직전에 값이 바뀐 ConfigMap, 함께 쓰는 Node·볼륨의 문제. 원인이라고 하지 않는다. */
interface Hint {
  key: string;
  resource: ResourceRef;
  text: string;
  title: string;
}
const NO_HINTS: readonly Hint[] = [];
const NO_FIXES: readonly Fix[] = [];

/** 워크로드 uid 마다의 단서. 시작 시각을 모르는 것은 "바뀐 뒤에 시작됐다" 고 할 수 없어 뺀다. */
function hintsByRoot(context: ProblemContext | undefined, refTime: number, oldest: number | null): Map<string, Hint[]> {
  const out = new Map<string, Hint[]>();
  const add = (uid: string, h: Hint) => out.set(uid, [...(out.get(uid) ?? []), h]);
  for (const c of context?.changed ?? []) {
    const at = parseTime(c.at);
    for (const w of c.affected) {
      const since = parseTime(w.since);
      if (at === null || since === null || !sinceIsKnown(since, oldest)) continue;
      add(w.root.uid, { key: `c-${c.resource.uid}-${c.at}`, resource: c.resource, text: `${formatHm(at, refTime)} 설정 변경`, title: `문제가 시작되기 전에 바뀐 키: ${changedKeysText(c)}` });
    }
  }
  for (const p of context?.shared ?? []) {
    const what = explainReason(p.resource.reason) ?? p.resource.reason;
    for (const w of p.affected) add(w.root.uid, { key: `s-${p.resource.uid}`, resource: p.resource, text: p.resource.kind === "Node" ? "노드 문제" : "볼륨 문제", title: `${p.resource.kind} ${p.resource.name}: ${what}` });
  }
  return out;
}

const ACTION = "inline-flex h-8 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-semibold text-ink hover:border-ink-3 hover:bg-raised";
const PRIMARY = "inline-flex h-8 items-center rounded-md bg-primary px-3 text-sm font-bold text-primary-ink hover:opacity-90";
const MENU_ITEM = "flex h-8 w-full items-center rounded-md px-2.5 text-sm font-semibold text-ink hover:bg-raised";

const ProblemRow = memo(function ProblemRow({ group, event, hints, fixes, refTime, oldest }: { group: ProblemGroup; event: KubeEvent | null; hints: readonly Hint[]; fixes: readonly Fix[]; refTime: number; oldest: number | null }) {
  const [url] = useUrlState();
  const [open, setOpen] = useState(false);
  const { root, since } = group;
  const known = since !== null && sinceIsKnown(since, oldest);
  const reason = group.reasons[0]?.reason ?? "";
  const words = explainReason(reason);
  const summary = summarize(group);
  // 문제가 시작된 때가 6시간 안이면 그 조금 전부터, 아니면 최근 1시간을 재연한다 (끝은 보고 있는 시각).
  const recent = since !== null && refTime - since < 6 * 3_600_000;
  const from = recent ? toIso(since - 5 * 60_000) : url.atMs !== null ? toIso(url.atMs - 3_600_000) : null;
  const graph = (r: ResourceRef, uid = r.uid) => ({ pathname: "/explore", search: carrySearch(url, { namespace: url.namespace ?? namespaceParam(r.namespace), uid, tab: "graph" }) });
  const panel = `problem-${root.uid}`;
  // 로그는 가장 나쁜 Pod 의 것
  const logPod = group.pods.find((p) => p.uid === group.focusUid) ?? group.pods[0] ?? null;
  return (
    <li className="border-t border-line">
      {/* 줄 어디를 눌러도 펼친다: 펼치기 단추를 줄 크기로 늘리고, 링크는 그 위에 둔다. */}
      <div className="relative grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 px-5 py-3 hover:bg-raised md:grid-cols-[minmax(0,4fr)_minmax(0,6fr)_116px]">
        <span className="flex min-w-0 items-start gap-2.5">
          <StatusIcon status={group.worst} size={17} className="mt-0.5 shrink-0" />
          <span className="flex min-w-0 flex-col">
            <Link to={{ pathname: `/inspect/${encodeURIComponent(root.uid)}`, search: carrySearch(url) }} title={`${root.kind} ${root.name}`} className="relative z-10 truncate text-base font-bold text-ink hover:text-accent hover:underline">
              {root.name}
            </Link>
            <span className="truncate text-xs text-ink-3">
              {root.kind} · {namespaceLabel(root.namespace)}
            </span>
          </span>
        </span>
        <span className="flex min-w-0 flex-col gap-1 max-md:order-last max-md:col-span-2 max-md:pl-7">
          <span className={`text-sm font-semibold ${STATUS_TEXT[group.worst]}`}>{words ?? summary}</span>
          {words ? <span className="truncate text-xs text-ink-2">{summary}</span> : null}
          {hints.length > 0 || fixes.length > 0 ? (
            <span className="relative z-10 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 self-start text-xs">
              {fixes.slice(0, 1).map((f) => (
                <Link key={f.id} to={`/fixes/${encodeURIComponent(f.id)}`} title={f.title} className="font-semibold text-accent hover:underline">
                  수정안: {f.label || f.state}
                </Link>
              ))}
              {hints.slice(0, 2).map((h) => (
                <Link key={h.key} to={graph(h.resource)} title={`${h.title}. 시간과 연결만 본 것이며 원인 판정이 아닙니다.`} className="min-w-0 truncate text-ink-2 hover:text-accent hover:underline">
                  {h.text} <span className="font-semibold text-ink">{h.resource.name}</span>
                </Link>
              ))}
            </span>
          ) : null}
        </span>
        <span className="flex items-start justify-end gap-3">
          {since === null ? null : (
            <span
              className="tnum flex flex-col items-end"
              title={known ? `${formatFull(since)}부터` : `수집을 시작한 ${formatFull(since)}에 이미 이 상태였습니다. 실제 시작 시각은 모릅니다.`}
            >
              <span className="text-sm font-bold whitespace-nowrap text-ink">{known ? formatDuration(refTime - since) : "수집 전부터"}</span>
              <span className="text-xs whitespace-nowrap text-ink-3">{known ? formatHm(since, refTime) : `${formatDuration(refTime - since).replace(/째$/, "")} 이상`}</span>
            </span>
          )}
          <button type="button" aria-expanded={open} aria-controls={panel} aria-label={`${root.name} ${open ? "접기" : "펼치기"}`} onClick={() => setOpen(!open)} className="mt-0.5 text-ink-3 after:absolute after:inset-0 focus-visible:outline-offset-2">
            <ChevronDownIcon width={18} height={18} className={`transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
        </span>
      </div>
      {open ? (
        <div id={panel} className="unfold flex flex-col gap-3 border-t border-line bg-raised/50 px-5 py-4 md:pl-12">
          {event ? (
            <p className="text-sm break-words text-ink">
              <span className="mr-2 font-semibold text-st-degraded">{event.reason}</span>
              {event.message}
            </p>
          ) : null}
          {fixes.map((f) => (
            <p key={f.id} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <StateBadge fix={f} />
              <Link to={`/fixes/${encodeURIComponent(f.id)}`} className="min-w-0 truncate font-semibold text-link hover:underline">
                {f.title || `수정안 ${f.id.slice(0, 8)}`}
              </Link>
            </p>
          ))}
          {/* 단추는 둘(재연이 기본, 장애)과 ⋯ */}
          <div className="flex flex-wrap items-center gap-2">
            {canReplay(root.kind) ? (
              <Link to={{ pathname: `/replay/${encodeURIComponent(root.uid)}`, search: replaySearch({ namespace: url.namespace, from, to: url.at, via: "overview" }) }} className={PRIMARY}>
                재연
              </Link>
            ) : null}
            <Link to={incidentsLink(root)} className={ACTION}>
              장애 기록
            </Link>
            <details className="relative">
              <summary aria-label="더 보기" title="더 보기" className={`${ACTION} cursor-pointer list-none px-2.5 [&::-webkit-details-marker]:hidden`}>
                ⋯
              </summary>
              <div className="absolute left-0 z-20 mt-1 flex w-44 flex-col gap-0.5 rounded-lg border border-line bg-surface p-1.5 shadow-pop">
                <Link to={graph(root, group.focusUid)} className={MENU_ITEM}>
                  관계 그래프
                </Link>
                {logPod ? (
                  <Link to={{ pathname: `/inspect/${encodeURIComponent(logPod.uid)}`, search: withView(carrySearch(url), "logs") }} title={`${logPod.name} 의 로그`} className={MENU_ITEM}>
                    로그
                  </Link>
                ) : null}
                {fixes[0] ? (
                  <Link to={`/fixes/${encodeURIComponent(fixes[0].id)}`} className={MENU_ITEM}>
                    수정안
                  </Link>
                ) : null}
                <Link to={{ pathname: `/inspect/${encodeURIComponent(root.uid)}`, search: carrySearch(url) }} className={MENU_ITEM}>
                  자세히 보기
                </Link>
              </div>
            </details>
          </div>
          {known ? <ProblemChain group={group} refTime={refTime} /> : null}
        </div>
      ) : null}
    </li>
  );
});

const SHOWN_GROUPS = 12;

/** 지금(보는 시점)의 문제. 워크로드 하나가 한 줄이고, 펼치면 앞뒤로 일어난 일과 다른 화면으로 가는 길이 나온다. */
export function Problems() {
  const [url] = useUrlState();
  const refTime = useRefTime();
  const q = useQuery(problemsQuery(url.namespace, url.at));
  const oldest = parseTime(useQuery(metaQuery(url.at)).data?.oldest);
  const warnEvents = useInfiniteQuery(eventsQuery({ namespace: url.namespace, at: url.at, severity: "WARN" })).data?.pages[0]?.items;
  const context = useQuery(problemContextQuery(url.namespace, url.at)).data;
  const [showAll, setShowAll] = useState(false);
  const fixesOn = useFixesVisible() && url.at === null;
  const fixNamespace = url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM ? url.namespace : "";
  const fixes = useQuery({ ...fixesQuery(true, fixNamespace), enabled: fixesOn }).data?.items;

  const starts = context?.since;
  // 장애 화면과 같은 시작 시각을 말한다 (같은 24시간 조회를 함께 쓴다)
  const incidents = useQuery(incidentsQuery({ namespace: url.namespace, spanMs: 24 * 3_600_000, at: url.at })).data?.items;
  const began = useMemo(() => {
    const out = new Map<string, number>();
    for (const it of incidents ?? []) {
      const at = it.end === null ? parseTime(it.start) : null;
      if (at !== null) out.set(it.root.uid, Math.min(at, out.get(it.root.uid) ?? at));
    }
    return out;
  }, [incidents]);
  const groups = useMemo(() => (q.data ? groupProblems(q.data.items, new Map(q.data.ancestors), starts ?? {}, began) : []), [q.data, starts, began]);
  const hints = useMemo(() => hintsByRoot(context, refTime, oldest), [context, refTime, oldest]);
  const fixesFor = (r: ResourceRef) => {
    const mine = fixesOn ? (fixes ?? []).filter((f) => !f.terminal && f.targets.some((t) => t.namespace === r.namespace && t.name === r.name)) : [];
    return mine.length > 0 ? mine : NO_FIXES;
  };

  if (q.isPending)
    return (
      <section aria-busy="true" className={CARD}>
        <SkeletonRows rows={5} height={64} />
      </section>
    );
  if (q.isError && !q.data)
    return (
      <section className={CARD}>
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </section>
    );
  if (groups.length === 0)
    return (
      <section aria-labelledby="headline" className={`${CARD} flex items-center gap-3 px-5 py-6`}>
        <StatusIcon status="healthy" size={24} decorative />
        <h2 id="headline" className="text-lg font-bold text-ink">
          {url.namespace ? `${namespaceLabel(url.namespace)}의 모든 리소스가 정상입니다` : "모든 리소스가 정상입니다"}
        </h2>
      </section>
    );
  const shown = showAll ? groups : groups.slice(0, SHOWN_GROUPS);
  return (
    <section aria-labelledby="headline" className={CARD}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-5 pt-4 pb-3">
        <h2 id="headline" className="text-lg font-bold text-ink">
          {url.atMs === null ? "지금" : "이 시점의"} 문제 {groups.length.toLocaleString("ko-KR")}건
        </h2>
        <span className="tnum text-sm text-ink-3">{`리소스 ${q.data.total.toLocaleString("ko-KR")}개`}</span>
        <Link to={{ pathname: "/explore", search: carrySearch(url, { problemsOnly: true }) }} className="ml-auto text-sm font-semibold text-accent hover:underline">
          그래프에서 문제만 보기
        </Link>
      </div>
      <ul aria-label="문제">
        {shown.map((g) => (
          <ProblemRow key={g.key} group={g} event={warnEvents ? latestEventFor(g, warnEvents) : null} hints={hints.get(g.root.uid) ?? NO_HINTS} fixes={fixesFor(g.root)} refTime={refTime} oldest={oldest} />
        ))}
      </ul>
      {groups.length > SHOWN_GROUPS ? (
        <button type="button" onClick={() => setShowAll(!showAll)} className="w-full border-t border-line py-2.5 text-sm font-semibold text-accent hover:bg-raised">
          {showAll ? "접기" : `${groups.length - SHOWN_GROUPS}건 더 보기`}
        </button>
      ) : null}
    </section>
  );
}
