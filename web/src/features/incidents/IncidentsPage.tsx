import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { fixesQuery, incidentsQuery } from "../../api/queries";
import type { Fix, Incident } from "../../api/types";
import { ChevronRightIcon, ReplayIcon, RewindIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { Evidence } from "./Evidence";
import { TimeText } from "../../components/TimeText";
import { useNow } from "../../lib/clock";
import { causeWarning, durationText, headline, incidentFixes, incidentReplay, reasonTitle } from "../../lib/incidents";
import { CLUSTER_NAMESPACE_PARAM, namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { explainReason } from "../../lib/problems";
import { formatElapsed } from "../../lib/replay";
import { fixesLink, incidentMatches } from "../../lib/recordLinks";
import { parseTime } from "../../lib/time";
import { useFixesVisible } from "../../lib/useFixesVisible";
import { useSearchText } from "../../lib/useSearchText";
import { AskAbout } from "../channels/AskAbout";
import { StateBadge } from "../fixes/StateBadge";

const HOUR = 3_600_000;
const SPANS = [
  { key: "6h", ms: 6 * HOUR, label: "6시간" },
  { key: "24h", ms: 24 * HOUR, label: "24시간" },
  { key: "3d", ms: 72 * HOUR, label: "3일" },
  { key: "7d", ms: 168 * HOUR, label: "7일" },
] as const;
const DEFAULT_SPAN = "24h";
const NO_FIXES: Fix[] = [];

const BUTTON = "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-line px-2.5 text-xs font-semibold text-ink-2 hover:border-accent hover:bg-accent-soft hover:text-accent";

function StatePill({ it, now }: { it: Incident; now: number }) {
  const open = it.end === null;
  const tone = open ? (it.severe ? "border-st-error bg-st-error text-white" : "border-st-degraded bg-st-degraded text-white") : "border-line-strong text-ink-2";
  return (
    <span className={`tnum inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-bold ${tone}`}>
      {open ? <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" /> : null}
      {open ? "진행 중" : "끝남"} · {durationText(it, now)}
    </span>
  );
}

function Members({ it }: { it: Incident }) {
  const [url] = useUrlState();
  return (
    <div className="mt-3 overflow-x-auto rounded-md border border-line">
      <table className="w-full min-w-[640px] text-sm">
        <caption className="sr-only">장애에 든 리소스</caption>
        <thead className="bg-raised text-xs text-ink-2">
          <tr>
            <th scope="col" className="px-3 py-2 text-left font-semibold">리소스</th>
            <th scope="col" className="px-3 py-2 text-left font-semibold">이유</th>
            <th scope="col" className="px-3 py-2 text-left font-semibold">나빴던 때</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">재시작</th>
          </tr>
        </thead>
        <tbody>
          {it.members.map((m) => {
            const start = parseTime(m.start) ?? 0;
            const end = m.end === null ? null : (parseTime(m.end) ?? start);
            return (
              <tr key={m.resource.uid} className="border-t border-line align-top">
                <td className="px-3 py-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <KindBadge kind={m.resource.kind} />
                    <Link to={{ pathname: `/inspect/${encodeURIComponent(m.resource.uid)}`, search: carrySearch(url) }} className="truncate font-semibold text-ink hover:text-accent hover:underline" title={`${m.resource.name} 자세히 보기`}>
                      {m.resource.name}
                    </Link>
                  </span>
                </td>
                <td className="px-3 py-2 text-ink-2">
                  {m.reasons.map((r) => (
                    <span key={r} className="mr-1.5 inline-block" title={explainReason(r) ?? reasonTitle(r)}>
                      {r}
                    </span>
                  ))}
                </td>
                <td className="px-3 py-2">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <TimeText iso={m.start} relative={false} />
                    <span className="text-xs text-ink-3">{end === null ? "부터 지금까지" : end === start ? "순간" : `부터 ${formatElapsed(end - start)}`}</span>
                  </span>
                </td>
                <td className="tnum px-3 py-2 text-right text-ink">
                  {m.restarts > 0 ? `${m.restarts}회` : "—"}
                  {m.oomKills > 0 ? <span className="ml-1 text-xs text-st-error">(OOM {m.oomKills})</span> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {it.memberCount > it.members.length ? <p className="border-t border-line px-3 py-2 text-xs text-ink-3">리소스가 많아 {it.members.length}개만 보여 줍니다 (모두 {it.memberCount}개).</p> : null}
    </div>
  );
}

/** 이 장애와 이어지는 챗봇 수정안 (대상과 시간으로 잇는다). 두 개까지 이름을 보이고 나머지는 수로. */
function RelatedFixes({ fixes, root }: { fixes: Fix[]; root: Incident["root"] }) {
  if (fixes.length === 0) return null;
  return (
    <p className="mt-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span className="font-semibold text-ink">수정안</span>
      {fixes.slice(0, 2).map((f) => (
        <span key={f.id} className="inline-flex min-w-0 items-center gap-1.5">
          <StateBadge fix={f} />
          <Link to={`/fixes/${f.id}`} className="min-w-0 truncate font-semibold text-accent hover:underline">
            {f.title || `수정안 ${f.id.slice(0, 8)}`}
          </Link>
        </span>
      ))}
      {fixes.length > 2 ? (
        <Link to={fixesLink(root)} className="text-ink-3 hover:underline">
          외 {fixes.length - 2}개
        </Link>
      ) : null}
    </p>
  );
}

function Row({ it, now, namespace, fixes }: { it: Incident; now: number; namespace: string | null; fixes: Fix[] }) {
  const [url] = useUrlState();
  const [open, setOpen] = useState(false);
  const replay = incidentReplay(it, now, namespace);
  const cause = causeWarning(it);
  const top = cause ?? it.warnings?.[0] ?? null;
  const graph = {
    pathname: "/explore",
    search: carrySearch(url, { namespace: url.namespace ?? namespaceParam(it.root.namespace), uid: it.root.uid, tab: "graph", at: it.start }),
  };
  const detailId = `incident-${it.id}`;
  return (
    <li className="border-b border-line px-5 py-3.5">
      <div className="grid gap-x-5 gap-y-2 lg:grid-cols-[190px_minmax(0,1fr)_auto]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-ink-2 lg:flex-col lg:items-start">
          <StatePill it={it} now={now} />
          <span className="inline-flex items-baseline gap-1">
            <TimeText iso={it.start} relative={false} />
            부터
          </span>
          {it.end !== null ? (
            <span className="inline-flex items-baseline gap-1">
              <TimeText iso={it.end} relative={false} />
              까지
            </span>
          ) : null}
        </div>
        <div className="min-w-0">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <KindBadge kind={it.root.kind} />
            <Link to={{ pathname: `/inspect/${encodeURIComponent(it.root.uid)}`, search: carrySearch(url) }} className="min-w-0 truncate text-base font-bold text-ink hover:text-accent hover:underline" title={`${it.root.name} 자세히 보기`}>
              {it.root.name}
            </Link>
            <span className="text-sm text-ink-3">{namespaceLabel(it.root.namespace)}</span>
          </p>
          <p className="mt-1.5 flex flex-wrap items-baseline gap-x-3 text-base">
            <span className={`font-bold ${it.severe ? "text-st-error" : "text-st-degraded"}`}>{headline(it)}</span>
            {it.restarts > 0 ? <span className="tnum text-sm text-ink-2">재시작 {it.restarts}회{it.oomKills > 0 ? ` (그중 OOM ${it.oomKills}회)` : ""}</span> : null}
          </p>
          {top ? (
            <p className="mt-1 line-clamp-2 text-sm break-words text-ink-2" title={top.message}>
              {top.message}
              <span className="tnum text-ink-3"> ×{top.count}</span>
            </p>
          ) : null}
          <RelatedFixes fixes={incidentFixes(it, fixes, now)} root={it.root} />
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailId}
            onClick={() => setOpen((v) => !v)}
            className="mt-1.5 -ml-1 inline-flex h-7 items-center gap-1 rounded-md px-1 text-sm font-semibold text-accent hover:underline"
          >
            <ChevronRightIcon width={14} height={14} className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />
            근거와 관련 리소스 {it.memberCount}개{(it.warnings?.length ?? 0) > 1 ? ` · 경고 ${it.warnings?.length}가지` : ""}
          </button>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          {replay ? (
            <Link to={replay} className={BUTTON} title="장애 10분 전부터 끝날 때까지 관련 리소스가 어떻게 움직였는지 순서대로 봅니다">
              <ReplayIcon width={14} height={14} />
              재연
            </Link>
          ) : null}
          <Link to={graph} className={BUTTON} title="장애가 시작된 순간의 관계 그래프를 봅니다">
            <RewindIcon width={14} height={14} />
            시작 순간 보기
          </Link>
        </div>
      </div>
      {open ? (
        <div id={detailId} className="unfold lg:pl-[210px]">
          <ul aria-label="이유" className="mt-2 flex flex-wrap gap-1.5">
            {it.reasons.map((r) => (
              <li key={r.reason} className="tnum rounded border border-line bg-raised px-2 py-0.5 text-xs text-ink-2" title={explainReason(r.reason) ?? reasonTitle(r.reason)}>
                <span className="font-semibold text-ink">{r.reason}</span> · 리소스 {r.resources}개
              </li>
            ))}
          </ul>
          <Evidence it={it} />
          <div className="mt-3 empty:hidden">
            <AskAbout resource={it.root} at={it.end === null ? url.at : it.start} />
          </div>
          <Members it={it} />
          {(it.warnings?.length ?? 0) > 0 ? (
            <ul aria-label="장애 동안의 경고" className="mt-3 space-y-1.5">
              {it.warnings?.map((w) => (
                <li key={`${w.resource.uid}-${w.reason}-${w.probe ?? ""}`} className="min-w-0 text-sm text-ink-2">
                  <span className="font-semibold text-ink">{w.probe ? `${w.reason} (${w.probe})` : w.reason}</span>
                  <span className="tnum text-ink-3"> ×{w.count} · {w.resource.name}</span>
                  <span className="block truncate text-xs text-ink-3" title={w.message}>
                    {w.message}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export default function IncidentsPage() {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const now = useNow();
  const span = SPANS.find((s) => s.key === sp.get("span")) ?? SPANS[1];
  const query = useQuery(incidentsQuery({ namespace: url.namespace, spanMs: span.ms, at: url.at }));
  // 챗봇 수정안 (로그인했고 이 KubeScope 의 클러스터일 때만. 못 보면 없는 것처럼)
  const fixesVisible = useFixesVisible();
  const fixNamespace = url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM ? url.namespace : "";
  const fixes = useQuery({ ...fixesQuery(false, fixNamespace), enabled: fixesVisible }).data?.items ?? NO_FIXES;
  const [text, setText] = useSearchText();
  const found = text.trim();
  const all = query.data?.items ?? [];
  // 진행 중인 것이 먼저 (나머지 차례는 서버가 준 대로)
  const items = all.filter((i) => incidentMatches(i, found)).sort((a, b) => Number(a.end !== null) - Number(b.end !== null));
  const ongoing = items.filter((i) => i.end === null).length;
  const scope = url.namespace ? `${namespaceLabel(url.namespace)} 네임스페이스, ` : "";
  const until = url.at ? "보고 있는 시점까지 " : "최근 ";

  const setSpan = (key: string) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (key === DEFAULT_SPAN) next.delete("span");
        else next.set("span", key);
        return next;
      },
      { replace: true },
    );

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-5 py-3">
        <p className="min-w-0 text-sm text-ink-2">
          <span className="font-bold text-ink">
            {scope}
            {until}
            {span.label} 동안의 {found ? `‘${found}’ ` : ""}장애{query.data ? ` ${items.length}건` : ""}
            {ongoing > 0 ? <span className="ml-1 text-st-error">(진행 중 {ongoing}건)</span> : null}
          </span>
          <span className="ml-2">배포 중 잠깐 생겼다 회복한 것은 제외</span>
        </p>
        <input
          type="search"
          aria-label="장애 찾기"
          placeholder="리소스 이름으로 찾기"
          maxLength={120}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="ml-auto h-8 w-full rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 sm:w-56"
        />
        <div role="group" aria-label="구간" className="inline-flex shrink-0 overflow-hidden rounded-md border border-line-strong">
          {SPANS.map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={s.key === span.key}
              onClick={() => setSpan(s.key)}
              className={`h-8 border-l border-line-strong px-3 text-sm font-semibold first:border-l-0 ${s.key === span.key ? "bg-ink text-surface" : "bg-surface text-ink-2 hover:bg-raised"}`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>
      {query.isPending ? (
        <SkeletonRows rows={6} height={120} />
      ) : query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : items.length === 0 && all.length > 0 ? (
        <EmptyState
          title={`‘${found}’ 의 장애가 없습니다`}
          hint={`${until}${span.label} 동안의 장애 ${all.length}건에는 이 이름이 없습니다.`}
          action={
            <button type="button" onClick={() => setText("")} className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised">
              전체 장애 보기
            </button>
          }
        />
      ) : items.length === 0 ? (
        <EmptyState
          title={`${until}${span.label} 동안 장애가 없습니다`}
          hint="컨테이너 재시작, 크래시 루프, OOM, 이미지·볼륨·스케줄링 실패, 몇 분 넘게 이어진 준비 안 됨이 생기면 여기에 나옵니다. 배포 중의 잠깐 전환은 장애로 세지 않습니다."
          action={
            span.key !== "7d" ? (
              <button type="button" onClick={() => setSpan("7d")} className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised">
                7일로 넓혀 보기
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <ul aria-label="장애">
            {items.map((it) => (
              <Row key={it.id} it={it} now={now} namespace={url.namespace} fixes={fixes} />
            ))}
          </ul>
          {query.data?.more ? <p className="px-5 py-3 text-sm text-ink-3">장애가 많아 앞의 200건만 보여 줍니다. 구간을 줄이거나 네임스페이스를 고르세요.</p> : null}
          {query.isError ? <p className="px-5 py-3 text-sm text-st-error">갱신에 실패해 이전 결과를 보여 주고 있습니다.</p> : null}
        </div>
      )}
    </div>
  );
}
