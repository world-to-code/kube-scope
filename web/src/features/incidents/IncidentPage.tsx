import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { fixesQuery, incidentEvidenceQuery, incidentsQuery } from "../../api/queries";
import type { Fix, Incident } from "../../api/types";
import { ChevronLeftIcon, LogsIcon, ReplayIcon, RewindIcon, SearchIcon, ShieldIcon, TimelineIcon, UsageIcon, WarnIcon, WorkloadIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { Course } from "../../components/Course";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { TimeText } from "../../components/TimeText";
import { useNow } from "../../lib/clock";
import { reasonLine } from "../../lib/feedText";
import { causesOf, findIncident, momentsOf, type Cause } from "../../lib/incidentDetail";
import { LEVEL_LABEL, causeChange, causeWarning, durationText, headline, incidentFixes, incidentReplay, spanOf, warningTitle } from "../../lib/incidents";
import { namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState, withView } from "../../lib/params";
import { fixesLink } from "../../lib/recordLinks";
import { formatElapsed } from "../../lib/replay";
import { parseTime } from "../../lib/time";
import { CauseChange } from "./CauseChange";
import { useFixesVisible } from "../../lib/useFixesVisible";
import { AskAbout } from "../channels/AskAbout";
import { StateBadge } from "../fixes/StateBadge";
import { JailStories } from "../security/JailStories";
import { Restarts, UsageView, usageOf } from "./Evidence";

const NO_FIXES: Fix[] = [];
const ACTION = "inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised";
const PRIMARY = "inline-flex h-9 items-center gap-2 rounded-md bg-primary px-3 text-sm font-bold text-primary-ink hover:opacity-90";

export function Members({ it }: { it: Incident }) {
  const [url] = useUrlState();
  return (
    <div className="overflow-x-auto rounded-md border border-line">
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
                    <span key={r} className="block">
                      {reasonLine(r)}
                    </span>
                  ))}
                </td>
                <td className="px-3 py-2">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <TimeText iso={m.start} relative={false} dated />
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

const LEVEL_CLASS: Record<Cause["level"], string> = {
  cause: "border-st-error text-st-error",
  likely: "border-st-degraded text-st-degraded",
  context: "border-line-strong text-ink-3",
};
function CauseList({ causes }: { causes: readonly Cause[] }) {
  return (
    <ul className="flex flex-col divide-y divide-line">
      {causes.map((c) => (
        <li key={c.key} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
          <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="text-base font-bold text-ink">{c.title}</span>
            <span className={`rounded border px-1.5 text-xs font-bold ${LEVEL_CLASS[c.level]}`}>{LEVEL_LABEL[c.level]}</span>
          </span>
          {c.detail ? <span className="text-sm break-words text-ink-2">{c.detail}</span> : null}
          {c.href ? (
            <Link to={c.href} className="self-start text-sm font-semibold text-link hover:underline">
              {c.hrefLabel}
            </Link>
          ) : null}
          {c.where[0] ? (
            <span className="text-xs break-all text-ink-3" title={c.where.join("\n")}>
              {c.where[0]}
              {c.where.length > 1 ? ` 외 ${c.where.length - 1}곳` : ""}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Warnings({ it }: { it: Incident }) {
  if (!it.warnings?.length) return <Nothing text="장애 동안 나온 경고가 없습니다." />;
  return (
    <ul aria-label="장애 동안의 경고" className="flex flex-col divide-y divide-line">
      {it.warnings?.map((w, i) => (
        <li key={`${w.resource.uid}-${w.reason}-${i}`} className="flex flex-col gap-0.5 py-3 first:pt-0">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <b className="text-sm text-ink">{warningTitle(w.reason, w.probe)}</b>
            <span className="tnum text-xs text-ink-3">{w.count}회</span>
          </span>
          <span className="text-sm break-words text-ink-2">{w.message}</span>
          <span className="text-xs text-ink-3">
            {w.resource.name} · 마지막 <TimeText iso={w.last} relative={false} dated className="[&>span]:text-xs [&>span]:font-normal [&>span]:text-ink-3" />
          </span>
        </li>
      ))}
    </ul>
  );
}

type TabKey = "course" | "cause" | "members" | "usage" | "warnings" | "jail";
const TAB_ICON: Record<TabKey, typeof TimelineIcon> = { course: TimelineIcon, cause: SearchIcon, members: WorkloadIcon, usage: UsageIcon, warnings: WarnIcon, jail: ShieldIcon };

function Nothing({ text }: { text: string }) {
  return <p className="rounded-lg border border-dashed border-line-strong px-4 py-6 text-center text-sm text-ink-3">{text}</p>;
}

/** 경과 옆의 숫자: 변경에서 장애까지, 첫 재시작, 회복 */
function CourseFacts({ it, ev, changeAt, now }: { it: Incident; ev: { restarts: { at: string }[] } | undefined; changeAt: string | undefined; now: number }) {
  const start = parseTime(it.start) ?? now;
  const after = (iso: string | undefined) => {
    const t = iso ? parseTime(iso) : null;
    return t === null ? null : t - start;
  };
  const change = after(changeAt);
  const firstRestart = ev?.restarts.map((r) => after(r.at)).filter((v): v is number => v !== null && v >= 0).sort((a, b) => a - b)[0];
  const rows: [string, string][] = [
    ["변경에서 장애까지", change === null ? "—" : formatElapsed(Math.abs(change))],
    ["첫 재시작", firstRestart === undefined ? "없음" : `장애 ${formatElapsed(firstRestart)} 뒤`],
    ["회복", it.end === null ? "아직" : `${durationText(it, now).replace(" 동안", "")} 만에`],
    ["재시작 · 메모리 부족", `${it.restarts} · ${it.oomKills}`],
  ];
  return (
    <dl aria-label="경과 요약" className="flex flex-col gap-3 rounded-lg border border-line bg-surface px-4 py-3.5 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="flex flex-col gap-0.5">
          <dt className="text-xs text-ink-3">{k}</dt>
          <dd className="tnum font-semibold text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Detail({ it, now }: { it: Incident; now: number }) {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const evidence = useQuery(incidentEvidenceQuery({ root: it.root.uid, start: it.start, end: it.end }));
  const cause = causeChange(evidence.data?.findings ?? []);
  const fixesVisible = useFixesVisible();
  const allFixes = useQuery({ ...fixesQuery(false, it.root.namespace), enabled: fixesVisible }).data?.items ?? NO_FIXES;
  const fixes = incidentFixes(it, allFixes, now);
  const ev = evidence.data;
  const ongoing = it.end === null;
  const namespace = url.namespace;
  const replay = incidentReplay(it, now, namespace);
  const graph = { pathname: "/explore", search: carrySearch(url, { namespace: namespace ?? namespaceParam(it.root.namespace), uid: it.root.uid, tab: "graph", at: it.start }) };
  // 재시작이 가장 많은 파드의 로그
  const pod = it.members.filter((m) => m.resource.kind === "Pod").sort((a, b) => b.restarts - a.restarts)[0]?.resource;

  // 격리된 파드: 근거의 보안 경고, 또는 장애 이유가 Quarantined 인 파드 (경고 이벤트가 근거 구간 밖에 있어도)
  const jailed = [
    ...new Set([
      ...(ev?.findings ?? []).filter((f) => f.code === "security" && f.resource).map((f) => f.resource?.uid ?? ""),
      ...it.members.filter((m) => m.resource.kind === "Pod" && m.reasons.includes("Quarantined")).map((m) => m.resource.uid),
    ]),
  ];
  const causes = causesOf(ev?.findings ?? [], it.start, jailed.length > 0);
  const near = causeWarning(it) ?? it.warnings?.[0] ?? null;
  const usage = ev ? usageOf(ev, it) : null;
  // 탭은 늘 같은 순서로 다 둔다. 없으면 안에서 "없음" 으로 알린다
  const tabs: { key: TabKey; label: string; count?: number }[] = [
    { key: "course", label: "경과" },
    { key: "cause", label: "원인", count: causes.length || undefined },
    { key: "members", label: "리소스", count: it.memberCount },
    { key: "usage", label: "사용량" },
    { key: "warnings", label: "경고", count: it.warnings?.length || undefined },
    { key: "jail", label: "보안 사건", count: jailed.length || undefined },
  ];
  const tab = tabs.find((t) => t.key === sp.get("view"))?.key ?? tabs[0]?.key ?? "course";
  const go = (key: TabKey) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (key === tabs[0]?.key) next.delete("view");
        else next.set("view", key);
        return next;
      },
      { replace: true },
    );
  const tone = ongoing ? (it.severe ? "text-st-error" : "text-st-degraded") : "text-ink";
  const facts = [`나빠진 리소스 ${it.memberCount}개`, it.restarts > 0 ? `재시작 ${it.restarts}회${it.oomKills > 0 ? ` (메모리 부족 ${it.oomKills}회)` : ""}` : ""].filter(Boolean);

  return (
    <article aria-label={it.root.name} className="mx-auto flex w-full max-w-[1200px] flex-col gap-5 px-4 pt-5 pb-12 sm:px-6">
      <header className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 flex-col gap-1.5">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <Link to={{ pathname: `/inspect/${encodeURIComponent(it.root.uid)}`, search: carrySearch(url) }} title={`${it.root.name} 자세히 보기`} className="min-w-0 truncate text-base font-bold text-ink hover:underline">
              {it.root.name}
            </Link>
            <KindBadge kind={it.root.kind} className="h-5! w-auto! px-1.5!" />
            <span className="text-sm text-ink-3">{namespaceLabel(it.root.namespace)}</span>
            {jailed.length > 0 ? <span className="rounded bg-st-error-soft px-1.5 text-xs leading-5 font-bold text-st-error">격리 {jailed.length}</span> : null}
          </p>
          <h2 className={`text-xl leading-snug font-bold text-balance ${tone}`}>{headline(it)}</h2>
          <p className="tnum flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-ink-2">
            <b className={ongoing ? tone : "text-st-healthy"}>{ongoing ? "진행 중" : "끝남"}</b>
            <span className="font-semibold text-ink">{durationText(it, now)}</span>
            <span className="inline-flex items-baseline gap-1 before:mr-1 before:content-['·']">
              <TimeText iso={it.start} relative={false} dated />
              {it.end !== null ? (
                <>
                  ~ <TimeText iso={it.end} relative={false} dated />
                </>
              ) : (
                "부터"
              )}
            </span>
            {facts.map((f) => (
              <span key={f} className="before:mr-2 before:content-['·']">
                {f}
              </span>
            ))}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {replay ? (
            <Link to={replay} className={PRIMARY} title="장애 10분 전부터 관련 리소스가 어떻게 움직였는지 순서대로 봅니다">
              <ReplayIcon width={16} height={16} />
              재연으로 보기
            </Link>
          ) : null}
          {pod ? (
            <Link to={{ pathname: `/inspect/${encodeURIComponent(pod.uid)}`, search: withView(carrySearch(url), "logs") }} className={ACTION} title={`${pod.name} 의 로그`}>
              <LogsIcon width={16} height={16} />
              로그 보기
            </Link>
          ) : null}
          <Link to={graph} className={ACTION} title="장애가 시작된 순간의 관계 그래프를 봅니다">
            <RewindIcon width={16} height={16} />
            시작 순간의 그래프
          </Link>
          <AskAbout resource={it.root} at={ongoing ? url.at : it.start} />
        </div>
      </header>

      {cause || fixes.length > 0 ? (
        <div className="grid gap-3 lg:grid-cols-2">
          {cause ? <CauseChange f={cause} start={it.start} /> : <p className="rounded-lg border border-dashed border-line-strong px-4 py-3 text-sm text-ink-3">원인이 된 변경을 기록에서 찾지 못했습니다.</p>}
          {fixes.length > 0 ? (
            <section aria-label="수정안" className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-4 py-3">
              <h3 className="text-xs font-semibold text-ink-3">수정안</h3>
              {fixes.slice(0, 2).map((f) => (
                <span key={f.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                  <Link to={`/fixes/${f.id}`} className="min-w-0 truncate text-sm font-bold text-link hover:underline">
                    {f.title || `수정안 ${f.id.slice(0, 8)}`}
                  </Link>
                  <StateBadge fix={f} />
                </span>
              ))}
              {fixes.length > 2 ? (
                <Link to={fixesLink(it.root)} className="text-sm text-ink-2 hover:underline">
                  외 {fixes.length - 2}개
                </Link>
              ) : null}
            </section>
          ) : (
            <p className="rounded-lg border border-dashed border-line-strong px-4 py-3 text-sm text-ink-3">이 장애의 수정안이 아직 없습니다.</p>
          )}
        </div>
      ) : null}

      <section>
        <div role="tablist" aria-label="장애 상세" className="mb-4 flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]">
          {tabs.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => go(t.key)} className={`inline-flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm font-semibold ${tab === t.key ? "border-ink text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}>
{(() => {
                const Icon = TAB_ICON[t.key];
                return <Icon width={16} height={16} />;
              })()}
              {t.label}
              {t.count ? <span className="tnum text-xs font-normal text-ink-3">{t.count}</span> : null}
            </button>
          ))}
        </div>
        <div role="tabpanel" aria-label={tabs.find((t) => t.key === tab)?.label}>
          {tab === "jail" ? (
            jailed.length > 0 ? <JailStories namespace={it.root.namespace} pods={jailed} /> : <Nothing text="이 장애에는 격리, 런타임 탐지, 막힌 요청이 없습니다." />
          ) : tab === "cause" ? (
            <section aria-label="원인" className="rounded-lg border border-line bg-surface px-4 py-3.5">
              {evidence.isPending ? (
                <SkeletonRows rows={2} height={32} />
              ) : evidence.isError ? (
                <ErrorState compact error={evidence.error} onRetry={() => void evidence.refetch()} />
              ) : causes.length > 0 ? (
                <CauseList causes={causes} />
              ) : (
                <>
                  <p className="text-base font-bold text-ink">기록에서 원인을 찾지 못함</p>
                  <p className="mt-1 text-sm break-words text-ink-2">{near ? near.message : "장애 앞 2시간 동안의 변경과 경고가 기록에 없습니다. 재연에서 그때의 흐름을 보세요."}</p>
                </>
              )}
              <p className="mt-3 border-t border-line pt-3 text-xs text-ink-3">기록으로 확인: 변경·종료 기록이 직접 가리킴 · 가능성 높음: 시각이 맞는 후보 · 참고: 함께 있었던 일</p>
            </section>
          ) : tab === "members" ? (
            <div className="flex flex-col gap-4">
              <Members it={it} />
              {ev && ev.restarts.length > 0 ? <Restarts restarts={ev.restarts} /> : null}
            </div>
          ) : tab === "warnings" ? (
            <Warnings it={it} />
          ) : tab === "usage" ? (
            ev && usage ? <UsageView ev={ev} it={it} shown={usage} /> : evidence.isPending ? <SkeletonRows rows={2} height={120} /> : <Nothing text="이 구간의 사용 기록이 없습니다." />
          ) : evidence.isPending ? (
            <SkeletonRows rows={3} height={44} />
          ) : (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
              <div className="min-w-0">
                <Course moments={momentsOf(it, ev ?? { findings: [], restarts: [] }, fixes)} ongoing={ongoing ? "이어지는 중" : null} />
                {ev?.truncated ? <p className="mt-3 text-xs text-ink-3">관측이 많아 최근 것만 살폈습니다.</p> : null}
              </div>
              <CourseFacts it={it} ev={ev} changeAt={cause?.at} now={now} />
            </div>
          )}
        </div>
      </section>
    </article>
  );
}

export default function IncidentPage() {
  const { id = "" } = useParams();
  const [url] = useUrlState();
  const [sp] = useSearchParams();
  const location = useLocation();
  const now = useNow();
  // 목록에서 온 것이면 이미 받은 답을 쓴다. 링크로 열어 그 구간에 없으면 7일, 모든 네임스페이스에서 찾는다.
  const near = useQuery(incidentsQuery({ namespace: url.namespace, spanMs: spanOf(sp).ms, at: url.at }));
  const here = findIncident(near.data?.items ?? [], id);
  const missed = !here && !near.isPending && !near.isPlaceholderData;
  const wide = useQuery({ ...incidentsQuery({ namespace: null, spanMs: 168 * 3_600_000, at: url.at }), enabled: missed });
  const it = here ?? (missed ? findIncident(wide.data?.items ?? [], id) : null);

  const back = new URLSearchParams(location.search);
  back.delete("view");
  const list = { pathname: "/incidents", search: back.toString() };
  const failed = missed && wide.isError;
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <nav aria-label="위치" className="flex h-11 shrink-0 items-center border-b border-line px-3 sm:px-5">
        <Link to={list} className="inline-flex h-8 items-center gap-1 rounded-md pr-2 text-sm font-semibold text-ink-2 hover:text-accent">
          <ChevronLeftIcon width={16} height={16} />
          장애 목록
        </Link>
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {it ? (
          <Detail key={it.id} it={it} now={now} />
        ) : failed ? (
          <ErrorState error={wide.error} onRetry={() => void wide.refetch()} />
        ) : !missed || wide.isPending ? (
          <SkeletonRows rows={6} height={56} />
        ) : (
          <EmptyState
            title="이 장애를 찾지 못했습니다"
            hint="최근 7일의 장애만 볼 수 있습니다. 더 오래됐거나 볼 권한이 없는 네임스페이스일 수 있습니다."
            action={
              <Link to={list} className={ACTION}>
                장애 목록 보기
              </Link>
            }
          />
        )}
      </div>
    </div>
  );
}
