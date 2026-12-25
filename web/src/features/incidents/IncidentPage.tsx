import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { fixesQuery, incidentEvidenceQuery, incidentsQuery } from "../../api/queries";
import type { Fix, Incident } from "../../api/types";
import { ChevronRightIcon, GraphIcon, LogsIcon, NamespacesIcon, PullRequestIcon, ReplayIcon } from "../../components/icons";
import { KindGlyph } from "../../components/KindGlyph";
import { Course } from "../../components/Course";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { TimeText } from "../../components/TimeText";
import { useNow } from "../../lib/clock";
import { causesOf, findIncident, momentsOf } from "../../lib/incidentDetail";
import { causeChange, causeWarning, durationText, headline, incidentFixes, incidentReplay, spanOf } from "../../lib/incidents";
import { namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState, withView } from "../../lib/params";
import { fixesLink } from "../../lib/recordLinks";
import { formatClock, parseTime } from "../../lib/time";
import { CauseChange, CauseChangeDetail } from "./CauseChange";
import { CauseCard, CourseSide, MembersTab, Nothing, SecurityTab, Tag, UsageTab, WarningsTab } from "./IncidentTabs";
import { useFixesVisible } from "../../lib/useFixesVisible";
import { AskAbout } from "../channels/AskAbout";
import { StateBadge } from "../fixes/StateBadge";
import { JailStories } from "../security/JailStories";
import { Restarts, UsageView, usageOf } from "./Evidence";

type TabKey = "course" | "cause" | "members" | "usage" | "warnings" | "jail";
const NO_FIXES: Fix[] = [];
const ACTION = "inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised";
const PRIMARY = "inline-flex h-9 items-center gap-2 rounded-md bg-primary px-3 text-sm font-bold text-primary-ink hover:opacity-90";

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
  // 탭은 늘 같은 순서로 다 둔다. 없으면 "없음" 으로 알린다
  const tabs: { key: TabKey; label: string; count: number | null }[] = [
    { key: "course", label: "경과", count: null },
    { key: "cause", label: "원인", count: ev ? causes.length : null },
    { key: "members", label: "리소스", count: it.memberCount },
    { key: "usage", label: "사용량", count: ev && !usage ? 0 : null },
    { key: "warnings", label: "경고", count: it.warnings?.reduce((n, w) => n + w.count, 0) ?? 0 },
    { key: "jail", label: "보안 사건", count: jailed.length },
  ];
  const tab = tabs.find((t) => t.key === sp.get("view"))?.key ?? "course";
  const go = (key: TabKey) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (key === "course") next.delete("view");
        else next.set("view", key);
        return next;
      },
      { replace: true },
    );
  const tone = ongoing ? (it.severe ? "error" : "warn") : "ok";
  const startMs = parseTime(it.start) ?? now;
  const ask = <AskAbout resource={it.root} at={ongoing ? url.at : it.start} />;

  return (
    <article aria-label={it.root.name} className="flex w-full flex-col gap-5 px-4 pt-4 pb-12 sm:px-6">
      <header className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="flex min-w-0 items-center gap-2.5 text-2xl leading-tight font-bold text-ink">
              <KindGlyph kind={it.root.kind} size={24} className="text-ink-2" />
              <span className="min-w-0 break-words">
                <Link to={{ pathname: `/inspect/${encodeURIComponent(it.root.uid)}`, search: carrySearch(url) }} title={`${it.root.name} 자세히 보기`} className="hover:underline">
                  {it.root.namespace ? `${it.root.namespace}/` : ""}
                  {it.root.name}
                </Link>{" "}
                {headline(it)}
              </span>
            </h1>
            <Tag tone={tone}>{ongoing ? `진행 중 · ${durationText(it, now).replace(" 동안", "")}` : `끝남 · ${durationText(it, now)}`}</Tag>
            {jailed.length > 0 ? <Tag tone="error">격리 {jailed.length}</Tag> : null}
          </div>
          <p className="tnum flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-2">
            <span className="inline-flex items-center gap-1.5">
              <NamespacesIcon width={14} height={14} className="text-ink-3" />
              {namespaceLabel(it.root.namespace)}
            </span>
            <span className="inline-flex items-baseline gap-1">
              <TimeText iso={it.start} relative={false} dated className="[&>span]:font-normal" /> 시작 ·
              {it.end !== null ? (
                <>
                  <TimeText iso={it.end} relative={false} dated className="[&>span]:font-normal" /> 끝
                </>
              ) : (
                " 아직 이어짐"
              )}
            </span>
            <span>
              나빠진 리소스 <b className="text-ink">{it.memberCount}</b>
            </span>
            {it.restarts > 0 ? (
              <span>
                재시작 <b className="text-ink">{it.restarts}</b>회{it.oomKills > 0 ? ` (메모리 부족 ${it.oomKills}회)` : ""}
              </span>
            ) : null}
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
            <Link to={{ pathname: `/inspect/${encodeURIComponent(pod.uid)}`, search: withView(carrySearch(url), "logs") }} aria-label="로그 보기" className={ACTION} title={`${pod.name} 의 로그`}>
              <LogsIcon width={16} height={16} />
              로그
            </Link>
          ) : null}
          <Link to={graph} className={ACTION} title="장애가 시작된 순간의 관계 그래프를 봅니다">
            <GraphIcon width={16} height={16} />
            시작 순간의 그래프
          </Link>
          {ask}
        </div>
      </header>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-2">
        {cause ? (
          <CauseChange f={cause} start={it.start} now={now} />
        ) : (
          <p className="flex items-center rounded-lg border border-dashed border-line-strong px-5 py-4 text-sm text-ink-3">{evidence.isPending ? "원인이 된 변경을 찾는 중" : "원인이 된 변경을 기록에서 찾지 못했습니다."}</p>
        )}
        {fixes.length > 0 ? (
          <section aria-label="수정안" className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-5 py-4">
            {fixes.slice(0, 2).map((f) => (
              <div key={f.id} className="flex min-w-0 flex-col gap-1.5">
                <p className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                  <PullRequestIcon width={16} height={16} className="shrink-0 text-st-degraded" />
                  <span className="text-sm font-bold text-ink">수정안</span>
                  <StateBadge fix={f} />
                  <TimeText iso={f.createdAt} className="ml-auto [&>span]:text-xs [&>span]:font-normal [&>span]:text-ink-3" />
                </p>
                <Link to={`/fixes/${f.id}`} className="min-w-0 truncate text-sm font-bold text-ink hover:text-accent hover:underline">
                  {f.title || `수정안 ${f.id.slice(0, 8)}`}
                </Link>
              </div>
            ))}
            {fixes.length > 2 ? (
              <Link to={fixesLink(it.root)} className="text-sm text-ink-2 hover:underline">
                외 {fixes.length - 2}개
              </Link>
            ) : null}
          </section>
        ) : (
          <p className="flex items-center rounded-lg border border-dashed border-line-strong px-5 py-4 text-sm text-ink-3">이 장애의 수정안이 아직 없습니다.</p>
        )}
      </div>

      <section>
        <div role="tablist" aria-label="장애 상세" className="mb-4 flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]">
          {tabs.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => go(t.key)} className={`-mb-px inline-flex h-11 shrink-0 items-center gap-2 border-b-2 px-3 text-sm font-semibold ${tab === t.key ? "border-ink font-bold text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}>
              {t.label}
              {t.count === null ? null : <span className={`tnum rounded px-1.5 text-xs font-semibold ${t.count > 0 ? "bg-raised text-ink-2" : "bg-raised text-ink-3"}`}>{t.count > 0 ? t.count : "없음"}</span>}
            </button>
          ))}
        </div>
        <div role="tabpanel" aria-label={tabs.find((t) => t.key === tab)?.label}>
          {tab === "jail" ? (
            <SecurityTab it={it} ev={ev} jailed={jailed.length} now={now} stories={jailed.length > 0 ? <JailStories namespace={it.root.namespace} pods={jailed} /> : null} />
          ) : tab === "cause" ? (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_400px]">
              <section aria-label="원인" className="flex min-w-0 flex-col gap-3">
                {evidence.isPending ? (
                  <SkeletonRows rows={2} height={32} />
                ) : evidence.isError ? (
                  <ErrorState compact error={evidence.error} onRetry={() => void evidence.refetch()} />
                ) : causes.length > 0 ? (
                  <ul className="flex flex-col gap-3">
                    {causes.map((c) => (
                      <CauseCard key={c.key} c={c} usageTab={usage ? () => go("usage") : null} ask={null} />
                    ))}
                  </ul>
                ) : (
                  <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-5 py-4">
                    <p className="text-base font-bold text-ink">기록에서 원인을 찾지 못함</p>
                    <p className="text-sm break-words text-ink-2">{near ? near.message : "장애 앞 2시간 동안의 변경과 경고가 기록에 없습니다. 재연에서 그때의 흐름을 보세요."}</p>
                    <div>{ask}</div>
                  </div>
                )}
              </section>
              <div className="flex flex-col gap-4">
                {cause ? <CauseChangeDetail f={cause} start={it.start} /> : null}
                <section aria-label="원인을 찾은 방법" className="rounded-lg border border-line bg-surface px-5 py-4">
                  <h3 className="mb-2 text-base font-bold text-ink">원인을 찾은 방법</h3>
                  <p className="text-sm leading-relaxed text-ink-2">장애 앞의 변경·이벤트·사용량 기록을 견주었습니다. "기록으로 확인" 은 변경·종료 기록이 직접 가리키는 것, "가능성 높음" 은 같은 시각·같은 곳에서 일어난 것, "참고" 는 함께 있었던 일입니다.</p>
                </section>
              </div>
            </div>
          ) : tab === "members" ? (
            <MembersTab it={it} ev={ev} restarts={ev && ev.restarts.length > 0 ? <Restarts restarts={ev.restarts} /> : null} />
          ) : tab === "warnings" ? (
            <WarningsTab it={it} now={now} />
          ) : tab === "usage" ? (
            ev && usage ? (
              <UsageTab ev={ev} it={it} shown={usage} now={now} chart={<UsageView ev={ev} it={it} shown={usage} />} />
            ) : evidence.isPending ? (
              <SkeletonRows rows={2} height={120} />
            ) : (
              <Nothing text={`이 구간의 사용 기록이 없습니다 · ${formatClock(startMs - 5 * 60_000, now)} 부터 찾음`} />
            )
          ) : evidence.isPending ? (
            <SkeletonRows rows={3} height={44} />
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
              <div className="min-w-0 self-start rounded-lg border border-line bg-surface px-5 py-4">
                <Course moments={momentsOf(it, ev ?? { findings: [], restarts: [] }, fixes)} ongoing={ongoing ? "이어지는 중" : null} />
                {ev?.truncated ? <p className="mt-1 text-xs text-ink-3">관측이 많아 최근 것만 살폈습니다.</p> : null}
              </div>
              <CourseSide it={it} ev={ev} changeAt={cause?.at} now={now} />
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
      <nav aria-label="위치" className="flex h-11 shrink-0 items-center gap-1.5 px-4 text-sm sm:px-6">
        <Link to={list} aria-label="장애 목록" className="font-semibold text-link hover:underline">
          장애
        </Link>
        {it ? (
          <>
            <ChevronRightIcon width={14} height={14} className="text-ink-3" />
            <span className="min-w-0 truncate text-ink-2">
              {it.root.namespace ? `${it.root.namespace}/` : ""}
              {it.root.name} · {formatClock(parseTime(it.start) ?? now, now)}
            </span>
          </>
        ) : null}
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
