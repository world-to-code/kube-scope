import { Link, useLocation, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { fixesQuery, incidentsQuery } from "../../api/queries";
import type { Fix, Incident } from "../../api/types";
import { ChevronRightIcon, ReplayIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { MidName } from "../../components/MidName";
import { SummaryCards } from "../../components/SummaryCards";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { TimeText } from "../../components/TimeText";
import { useNow } from "../../lib/clock";
import { DEFAULT_SPAN, INCIDENT_STATES, SPANS, averageDuration, averageText, durationText, headline, incidentFixes, incidentReplay, incidentStateOf, repeatedIds, spanOf } from "../../lib/incidents";
import { CLUSTER_NAMESPACE_PARAM, namespaceLabel } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { incidentMatches } from "../../lib/recordLinks";
import { useFixesVisible } from "../../lib/useFixesVisible";
import { useSearchText } from "../../lib/useSearchText";
import { StateBadge } from "../fixes/StateBadge";

const NO_FIXES: Fix[] = [];
type RowProps = { it: Incident; now: number; fixes: Fix[]; search: string; namespace: string | null; repeated: boolean };

const detailTo = (it: Incident, search: string) => ({ pathname: `/incidents/${encodeURIComponent(it.id)}`, search });

/** 진행 중인 장애 하나: 어디서, 무슨 일이, 얼마나, 그리고 바로 갈 곳 둘 */
function OpenCard({ it, now, fixes, search, namespace, repeated }: RowProps) {
  const [fix] = incidentFixes(it, fixes, now);
  const replay = incidentReplay(it, now, namespace);
  const facts = [
    it.restarts > 0 ? `재시작 ${it.restarts}` : null,
    it.oomKills > 0 ? `메모리 부족 ${it.oomKills}` : null,
    it.warnings && it.warnings.length > 0 ? `경고 ${it.warnings.reduce((n, w) => n + (w.count || 1), 0)}` : null,
    `리소스 ${it.memberCount}`,
  ].filter(Boolean);
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface p-4 shadow-card">
      <Link to={detailTo(it, search)} className="flex min-w-0 flex-col gap-1 rounded-md focus-visible:outline-offset-2">
        <span className="flex min-w-0 items-center gap-2">
          <StatusIcon status={it.severe ? "error" : "degraded"} size={18} decorative />
          <MidName name={it.root.name} className="text-base font-bold text-ink" />
          <KindBadge kind={it.root.kind} className="h-5! w-auto! px-1.5!" />
          <span className="min-w-0 truncate text-xs text-ink-3">{namespaceLabel(it.root.namespace)}</span>
          <span className="tnum ml-auto shrink-0 text-sm font-bold text-ink">{durationText(it, now)}</span>
        </span>
        <span className={`pl-[26px] text-sm font-semibold ${it.severe ? "text-st-error" : "text-st-degraded"}`}>{headline(it)}</span>
      </Link>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 pl-[26px] text-xs text-ink-2">
        <span className="tnum">{facts.join(" · ")}</span>
        {repeated ? <span className="rounded bg-st-degraded-soft px-1.5 font-bold leading-5 text-st-degraded">다시 남</span> : null}
        {fix ? <StateBadge fix={fix} /> : null}
        <span className="ml-auto flex shrink-0 gap-2">
          {replay ? (
            <Link to={replay} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-bold text-primary-ink hover:opacity-90">
              <ReplayIcon width={14} height={14} />
              재연
            </Link>
          ) : null}
          <Link to={detailTo(it, search)} className="inline-flex h-8 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised">
            열기
          </Link>
        </span>
      </div>
    </li>
  );
}

const ENDED_COLS = "grid grid-cols-[20px_minmax(0,1fr)_16px] items-center gap-x-3 px-4 sm:px-5 md:grid-cols-[20px_minmax(0,1.1fr)_minmax(0,1.5fr)_96px_132px_120px_16px] md:gap-x-4";

/** 끝난 장애 한 줄: 리소스 · 원인 · 지속 · 시작 · 수정안 */
function EndedRow({ it, now, fixes, search, repeated }: RowProps) {
  const [fix] = incidentFixes(it, fixes, now);
  return (
    <li className="border-b border-line last:border-b-0">
      <Link to={detailTo(it, search)} className={`${ENDED_COLS} py-2.5 hover:bg-raised focus-visible:outline-offset-[-2px]`}>
        <StatusIcon status="healthy" size={16} decorative className="col-start-1 row-start-1 opacity-60" />
        <span className="col-start-2 row-start-1 flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <MidName name={it.root.name} className="text-sm font-bold text-ink" />
            <KindBadge kind={it.root.kind} className="h-5! w-auto! px-1.5!" />
            {repeated ? <span className="shrink-0 rounded bg-st-degraded-soft px-1.5 text-xs font-bold leading-5 text-st-degraded">다시 남</span> : null}
          </span>
          <span className="truncate text-xs text-ink-3">{namespaceLabel(it.root.namespace)}</span>
        </span>
        <span className="col-start-2 row-start-2 min-w-0 truncate text-xs text-ink-2 md:col-start-3 md:row-start-1 md:text-sm">{headline(it)}</span>
        <span className="tnum hidden text-sm text-ink md:col-start-4 md:row-start-1 md:block">{durationText(it, now)}</span>
        <span className="tnum hidden text-xs text-ink-3 md:col-start-5 md:row-start-1 md:block">
          <TimeText iso={it.start} relative={false} dated className="[&>span]:text-xs [&>span]:font-normal [&>span]:text-ink-3" />
        </span>
        <span className="hidden min-w-0 md:col-start-6 md:row-start-1 md:block">{fix ? <StateBadge fix={fix} fit /> : <span className="text-xs text-ink-3">—</span>}</span>
        <ChevronRightIcon width={16} height={16} className="col-start-3 row-start-1 text-ink-3 md:col-start-7" />
      </Link>
    </li>
  );
}

function Section({ title, items, open, tone = "text-ink-2", repeats, ...row }: { title: string; items: Incident[]; open: boolean; tone?: string; repeats: Set<string>; now: number; fixes: Fix[]; search: string; namespace: string | null }) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h2 className={`text-sm font-bold ${tone}`}>
        {title} <span className="tnum font-semibold">{items.length}</span>
      </h2>
      {open ? (
        <ul aria-label={title} className="grid gap-3 xl:grid-cols-2">
          {items.map((it) => (
            <OpenCard key={it.id} it={it} repeated={repeats.has(it.id)} {...row} />
          ))}
        </ul>
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          <div aria-hidden className={`${ENDED_COLS} hidden border-b border-line bg-raised py-2 text-xs font-semibold text-ink-3 md:grid`}>
            <span />
            <span>리소스</span>
            <span>원인</span>
            <span>지속</span>
            <span>시작</span>
            <span>수정안</span>
            <span />
          </div>
          <ul aria-label={title}>
            {items.map((it) => (
              <EndedRow key={it.id} it={it} repeated={repeats.has(it.id)} {...row} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Seg<K extends string>({ label, items, value, onPick }: { label: string; items: readonly { key: K; label: string }[]; value: K; onPick: (k: K) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 overflow-hidden rounded-md border border-line-strong">
      {items.map((s) => (
        <button
          key={s.key}
          type="button"
          aria-pressed={s.key === value}
          onClick={() => onPick(s.key)}
          className={`h-8 border-l border-line-strong px-3 text-sm font-semibold first:border-l-0 ${s.key === value ? "bg-raised text-ink" : "bg-surface text-ink-2 hover:bg-raised"}`}
        >
          {s.label}
        </button>
      ))}
    </div>
  );
}

export default function IncidentsPage() {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const location = useLocation();
  const now = useNow();
  const span = spanOf(sp);
  const query = useQuery(incidentsQuery({ namespace: url.namespace, spanMs: span.ms, at: url.at }));
  // 챗봇 수정안 (로그인했고 이 KubeScope 의 클러스터일 때만. 못 보면 없는 것처럼)
  const fixesVisible = useFixesVisible();
  const fixNamespace = url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM ? url.namespace : "";
  const fixes = useQuery({ ...fixesQuery(false, fixNamespace), enabled: fixesVisible }).data?.items ?? NO_FIXES;
  const [text, setText] = useSearchText();
  const found = text.trim();
  const all = query.data?.items ?? [];
  const named = all.filter((i) => incidentMatches(i, found));
  const repeats = repeatedIds(all);
  const state = incidentStateOf(sp);
  const onlyRepeats = sp.get("repeat") === "1";
  const items = named.filter((i) => (state === "open" ? i.end === null : state === "ended" ? i.end !== null : true) && (!onlyRepeats || repeats.has(i.id)));
  const ns = url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM ? url.namespace : null;
  const row = { now, fixes, search: location.search, namespace: ns, repeats };
  const scope = url.namespace ? `${namespaceLabel(url.namespace)} 네임스페이스 · ` : "";
  const until = url.at ? "보고 있는 시점까지 " : "최근 ";
  const openCount = named.filter((i) => i.end === null).length;
  const repeatCount = named.filter((i) => repeats.has(i.id)).length;

  const setParam = (key: string, value: string | null) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  const setSpan = (key: string) => setParam("span", key === DEFAULT_SPAN ? null : key);
  const withParams = (pairs: Record<string, string | null>) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(pairs)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    const q = next.toString();
    return { search: q ? `?${q}` : "" };
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-5 pt-4 pb-3">
        <div className="flex min-w-0 items-baseline gap-2">
          <h1 className="text-xl font-bold text-ink">장애</h1>
          <p className="min-w-0 truncate text-sm text-ink-3">
            {scope}
            {until}
            {span.label} · {found ? `‘${found}’ ` : ""}장애{query.data ? ` ${named.length}건` : ""} · 배포 중 잠깐 생겼다 회복한 것은 제외
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <input
            type="search"
            aria-label="장애 찾기"
            placeholder="리소스 이름으로 찾기"
            maxLength={120}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="h-8 w-full rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 sm:w-56"
          />
          <Seg label="상태" items={INCIDENT_STATES} value={state} onPick={(k) => setParam("state", k === "all" ? null : k)} />
          <Seg label="구간" items={SPANS} value={span.key} onPick={setSpan} />
        </div>
      </div>
      {query.isPending ? (
        <SkeletonRows rows={6} height={68} />
      ) : query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : named.length === 0 && all.length > 0 ? (
        <EmptyState
          title={`‘${found}’ 의 장애가 없습니다`}
          hint={`${until}${span.label} 동안의 장애 ${all.length}건에는 이 이름이 없습니다.`}
          action={
            <button type="button" onClick={() => setText("")} className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised">
              전체 장애 보기
            </button>
          }
        />
      ) : named.length === 0 ? (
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
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto px-5 pb-6">
          <SummaryCards
            label="장애 요약"
            items={[
              { label: "진행 중", value: String(openCount), detail: openCount > 0 ? "지금 이어지는 장애" : "없음", tone: openCount > 0 ? "error" : undefined, to: withParams({ state: "open", repeat: null }) },
              { label: `${span.label} 장애`, value: String(named.length), detail: `끝남 ${named.length - openCount}`, to: withParams({ state: null, repeat: null }) },
              { label: "평균 지속", value: averageText(averageDuration(named)), detail: "끝난 장애 기준" },
              { label: "다시 난 것", value: String(repeatCount), detail: "같은 워크로드, 24시간 안", tone: repeatCount > 0 ? "degraded" : undefined, to: withParams({ repeat: "1", state: null }) },
            ]}
          />
          {onlyRepeats ? (
            <p className="flex items-center gap-2 text-sm text-ink-2">
              다시 난 장애만 보는 중
              <button type="button" onClick={() => setParam("repeat", null)} className="font-bold text-link hover:underline">
                모두 보기
              </button>
            </p>
          ) : null}
          {items.length === 0 ? <p className="py-6 text-center text-sm text-ink-3">고른 조건에 맞는 장애가 없습니다.</p> : null}
          <Section title="진행 중" items={items.filter((i) => i.end === null)} open tone="text-st-error" {...row} />
          <Section title="끝남" items={items.filter((i) => i.end !== null)} open={false} {...row} />
          {query.data?.more ? <p className=" text-sm text-ink-3">장애가 많아 앞의 200건만 보여 줍니다. 구간을 줄이거나 네임스페이스를 고르세요.</p> : null}
          {query.isError ? <p className=" text-sm text-st-error">갱신에 실패해 이전 결과를 보여 주고 있습니다.</p> : null}
        </div>
      )}
    </div>
  );
}
