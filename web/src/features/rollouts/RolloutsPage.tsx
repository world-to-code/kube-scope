import { Link, useLocation, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { incidentsQuery, rolloutsQuery } from "../../api/queries";
import type { Incident, Rollout, StoryDeploy } from "../../api/types";
import { ChevronDownIcon, SearchIcon } from "../../components/icons";
import { KindGlyph } from "../../components/KindGlyph";
import { MidName } from "../../components/MidName";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { Tag, type TagTone } from "../../components/Tag";
import { TimeText } from "../../components/TimeText";
import { useNow } from "../../lib/clock";
import { headline } from "../../lib/incidents";
import { namespaceLabel } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { DEFAULT_SPAN, SPANS, changesText, commitOf, deployer, entriesOf, entryMatches, resultOf, type Entry, type Outcome, type Result } from "../../lib/rollouts";
import { formatElapsed } from "../../lib/replay";
import { formatClock, parseTime } from "../../lib/time";
import { useSearchText } from "../../lib/useSearchText";

const NO_ITEMS: Rollout[] = [];
const NO_INCIDENTS: Incident[] = [];

const OUTCOME_TAG: Record<Outcome | "sync", { tone: TagTone; label: string }> = {
  trouble: { tone: "error", label: "배포 뒤 장애" },
  done: { tone: "ok", label: "완료" },
  replaced: { tone: "neutral", label: "다음 배포로 바뀜" },
  running: { tone: "accent", label: "진행 중" },
  unknown: { tone: "neutral", label: "기록 없음" },
  sync: { tone: "ok", label: "적용됨" },
};
const MARK: Record<Outcome | "sync", string> = { trouble: "bg-st-error", done: "bg-st-healthy", replaced: "bg-ink-3", running: "bg-accent", unknown: "bg-ink-3", sync: "bg-st-healthy" };

type Source = "argo" | "flux" | "manual";
const SOURCES: ReadonlyArray<{ id: Source | ""; label: string }> = [
  { id: "", label: "모두" },
  { id: "argo", label: "Argo CD" },
  { id: "flux", label: "Flux" },
  { id: "manual", label: "직접 수정" },
];
const originOf = (e: Entry): StoryDeploy | undefined => (e.rollout ? e.rollout.origin : e.sync);
function sourceOf(e: Entry): Source {
  const o = originOf(e);
  if (!o) return "manual";
  return o.application.kind === "Kustomization" || o.application.kind === "HelmRelease" ? "flux" : "argo";
}

/** 바뀐 것: 이미지·요청 변화, 그 아래 장애나 새 ReplicaSet. */
function Changed({ entry, result }: { entry: Entry; result: Result | null }) {
  const changed = entry.sync?.changed ?? [];
  const what = entry.rollout
    ? changesText(entry.rollout.changes)
    : `리소스 ${changed.length}개 바뀜: ${changed.slice(0, 2).map((c) => `${c.kind} ${c.name}`).join(", ")}${changed.length > 2 ? ` 외 ${changed.length - 2}개` : ""}`;
  const trouble = result?.incidents[0];
  const start = parseTime(entry.at) ?? 0;
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      {what ? <span className="truncate text-sm text-ink" title={what}>{what}</span> : null}
      {trouble ? (
        <span className={`truncate text-xs font-semibold ${trouble.end === null ? "text-st-error" : "text-st-degraded"}`}>
          <span className="sr-only">{`배포 뒤 장애${trouble.end === null ? "" : " (회복됨)"}: ${headline(trouble)}`}</span>
          <span aria-hidden>{`${formatElapsed(Math.max(0, (parseTime(trouble.start) ?? start) - start))} 뒤 장애${trouble.end === null ? "" : " (회복됨)"} · ${headline(trouble)}`}</span>
        </span>
      ) : entry.rollout && (!what || entry.rollout.changes === null) ? (
        <span className="truncate text-xs text-ink-3">{`새 ReplicaSet ${entry.rollout.replicaSet.name}`}</span>
      ) : null}
    </span>
  );
}

/** 출처: 커밋 제목과 PR, 그 아래 도구와 자동·수동. */
function Origin({ entry }: { entry: Entry }) {
  const o = originOf(entry);
  const commit = commitOf(o);
  if (!o) return <span className="text-sm text-ink-2">직접 수정</span>;
  const tool = sourceOf(entry) === "flux" ? "Flux" : "Argo CD";
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      {commit ? (
        <span className="truncate text-sm text-ink" title={commit.title || undefined}>
          {commit.title || <span className="font-mono">{commit.sha}</span>}
          {commit.pull !== null ? <b className="font-bold">{` #${commit.pull}`}</b> : commit.title ? <span className="font-mono text-xs text-ink-3">{` ${commit.sha}`}</span> : null}
        </span>
      ) : null}
      <span className="truncate text-xs text-ink-3">{`${tool}${o.automated === true ? " · 자동" : o.automated === false ? " · 수동" : ""}`}</span>
    </span>
  );
}

const GROUP = "inline-flex shrink-0 overflow-hidden rounded-md border border-line-strong";
const option = (on: boolean) => `h-9 border-l border-line-strong px-3 text-sm font-semibold first:border-l-0 ${on ? "bg-accent-soft text-accent" : "bg-surface text-ink-2 hover:bg-raised"}`;
const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised";

const COLS = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-4 py-3 lg:grid-cols-[132px_minmax(150px,1fr)_minmax(0,1.6fr)_minmax(0,1.1fr)_84px_92px] lg:px-5";

/** 표의 한 줄. 줄 전체가 상세로 가는 링크다. */
function Row({ entry, result, search }: { entry: Entry; result: Result | null; search: string }) {
  const target = entry.rollout?.workload ?? entry.sync?.application;
  if (!target) return null;
  const spaces = entry.sync ? [...new Set(entry.sync.changed.map((c) => c.namespace))] : [target.namespace];
  const ended = result ? result.text : "—";
  const tag = OUTCOME_TAG[result?.outcome ?? "sync"];
  const strong = result?.outcome === "done" || result?.outcome === "trouble";
  return (
    <li className="border-b border-line last:border-b-0" data-outcome={result?.outcome ?? "sync"}>
      <Link to={{ pathname: `/rollouts/${encodeURIComponent(entry.id)}`, search }} className={`${COLS} hover:bg-raised focus-visible:outline-offset-[-2px] ${result?.outcome === "trouble" ? "bg-accent-soft/40" : ""}`}>
        <span className="order-2 justify-self-end lg:order-none lg:justify-self-start">
          <Tag tone={tag.tone}>{tag.label}</Tag>
        </span>
        <span className="order-1 flex min-w-0 items-center gap-2.5 lg:order-none">
          <KindGlyph kind={target.kind} size={16} className="shrink-0 text-ink-3" />
          <span className="flex min-w-0 flex-col">
            <MidName name={`${spaces.map(namespaceLabel).join(", ")}/${target.name}`} className="text-sm font-bold text-ink" />
            <span className="truncate text-xs text-ink-3">{entry.sync ? deployer(target).label : target.kind}</span>
          </span>
        </span>
        <span className="order-3 col-span-2 min-w-0 lg:order-none lg:col-span-1">
          <Changed entry={entry} result={result} />
        </span>
        <span className="order-4 col-span-2 min-w-0 lg:order-none lg:col-span-1">
          <Origin entry={entry} />
        </span>
        <span className={`tnum order-5 text-sm lg:order-none ${strong ? "font-semibold text-ink" : "text-ink-2"}`}>{ended}</span>
        <span className="tnum order-6 justify-self-end text-sm text-ink-2 lg:order-none lg:justify-self-start">
          <TimeText iso={entry.at} relative={false} className="[&>span]:font-normal" />
        </span>
      </Link>
    </li>
  );
}

function Stat({ label, value, tone = "text-ink", sub }: { label: string; value: string; tone?: string; sub: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-line bg-surface px-5 py-4">
      <span className="text-xs font-semibold text-ink-2">{label}</span>
      <span className={`tnum text-2xl font-bold ${tone}`}>{value}</span>
      <span className="truncate text-xs text-ink-3">{sub}</span>
    </div>
  );
}

const hhmm = (t: number) => new Date(t).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });

/** 시간대별 배포: 배포 하나가 막대 하나. 누르면 그 배포의 상세로. */
function Strip({ rows, from, to, search }: { rows: ReadonlyArray<{ entry: Entry; result: Result | null }>; from: number; to: number; search: string }) {
  const span = Math.max(1, to - from);
  const ticks = [0, 1, 2, 3, 4, 5].map((i) => from + (span * i) / 5);
  const legend = [
    ["bg-st-healthy", "완료"],
    ["bg-st-error", "배포 뒤 장애"],
    ["bg-accent", "진행 중"],
  ] as const;
  return (
    <section aria-label="시간대별 배포" className="rounded-lg border border-line bg-surface px-5 pt-4 pb-3">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold text-ink">시간대별 배포</h2>
        <span className="flex gap-3 text-xs text-ink-2">
          {legend.map(([c, l]) => (
            <span key={l} className="inline-flex items-center gap-1.5">
              <span aria-hidden className={`h-2 w-3 rounded-sm ${c}`} />
              {l}
            </span>
          ))}
        </span>
      </div>
      <div className="relative h-10 rounded-md bg-raised">
        {rows.map(({ entry, result }) => {
          const t = parseTime(entry.at) ?? from;
          const x = Math.min(100, Math.max(0, ((t - from) / span) * 100));
          const target = entry.rollout?.workload ?? entry.sync?.application;
          return (
            <Link
              key={entry.id}
              to={{ pathname: `/rollouts/${encodeURIComponent(entry.id)}`, search }}
              // 표에 같은 링크가 있어 읽개와 탭 순서에서는 뺀다
              aria-hidden
              tabIndex={-1}
              title={`${target?.name ?? ""} · ${formatClock(t, to)} · ${OUTCOME_TAG[result?.outcome ?? "sync"].label}`}
              style={{ left: `calc(${x}% - 4px)` }}
              className={`absolute top-2 h-6 w-2 rounded-sm hover:ring-2 hover:ring-line-strong ${MARK[result?.outcome ?? "sync"]}`}
            />
          );
        })}
      </div>
      <div className="tnum mt-1.5 flex justify-between text-[11px] text-ink-3" aria-hidden>
        {ticks.map((t) => (
          <span key={t}>{hhmm(t)}</span>
        ))}
      </div>
    </section>
  );
}

export default function RolloutsPage() {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const location = useLocation();
  const [text, setText] = useSearchText();
  const now = useNow();
  const span = SPANS.find((s) => s.key === sp.get("span")) ?? SPANS[1];
  const query = useQuery(rolloutsQuery({ namespace: url.namespace, spanMs: span.ms, at: url.at }));
  const incidents = useQuery(incidentsQuery({ namespace: url.namespace, spanMs: span.ms, at: url.at })).data?.items ?? NO_INCIDENTS;
  const items = query.data?.items ?? NO_ITEMS;
  const ref = url.at ? Date.parse(url.at) : now;
  const rows = entriesOf(items, query.data?.syncs ?? []).map((entry) => ({ entry, result: entry.rollout ? resultOf(entry.rollout, items, incidents, ref) : null }));
  const found = rows.filter((r) => entryMatches(r.entry, text));
  const troubled = found.filter((r) => r.result?.outcome === "trouble");
  const onlyTrouble = sp.get("only") === "trouble";
  const source = SOURCES.find((o) => o.id === sp.get("source"))?.id ?? "";
  const scope = url.namespace ? `${namespaceLabel(url.namespace)} 네임스페이스, ` : "";
  const until = url.at ? "보고 있는 시점까지 " : "최근 ";

  const set = (key: string, value: string | null) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  const setSpan = (key: string) => set("span", key === DEFAULT_SPAN ? null : key);

  const running = found.filter((r) => r.result?.outcome === "running");
  const durations = found.flatMap((r) => (r.result?.outcome === "done" || r.result?.outcome === "trouble") && r.entry.rollout?.finishedAt ? [Math.max(0, (parseTime(r.entry.rollout.finishedAt) ?? 0) - (parseTime(r.entry.at) ?? 0))] : []);
  const average = durations.length > 0 ? durations.reduce((a, b) => a + b, 0) / durations.length : null;
  const longest = durations.length > 0 ? Math.max(...durations) : null;
  const bySource = (id: Source) => rows.filter((r) => sourceOf(r.entry) === id).length;
  const sourceText = [["Argo CD", bySource("argo")], ["Flux", bySource("flux")], ["직접 수정", bySource("manual")]].filter(([, n]) => Number(n) > 0).map(([l, n]) => `${l} ${n}`).join(" · ");
  const nameOf = (r: { entry: Entry } | undefined) => {
    const t = r?.entry.rollout?.workload ?? r?.entry.sync?.application;
    return t ? `${namespaceLabel(t.namespace)}/${t.name}` : "";
  };
  const onlyRunning = sp.get("only") === "running";
  const visible = (onlyTrouble ? troubled : onlyRunning ? running : found).filter((r) => !source || sourceOf(r.entry) === source);
  const chip = (on: boolean) => `inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold ${on ? "border-ink bg-ink text-surface" : "border-line text-ink-2 hover:border-line-strong hover:bg-raised"}`;

  return (
    <div className="h-full min-h-0 overflow-y-auto bg-canvas">
      <div className="flex flex-col gap-4 px-5 py-5 lg:px-6">
      {query.data && rows.length > 0 ? (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <Stat label={`${span.label} 배포`} value={String(rows.length)} sub={sourceText || "—"} />
            <Stat label="진행 중" value={String(running.length)} tone={running.length > 0 ? "text-accent" : "text-ink"} sub={running.length > 0 ? nameOf(running[0]) : "없음"} />
            <Stat label="배포 뒤 장애" value={String(troubled.length)} tone={troubled.length > 0 ? "text-st-error" : "text-ink"} sub={troubled.length > 0 ? `${nameOf(troubled[0])}${troubled[0]?.result?.incidents.some((i) => i.end === null) ? " · 회복 안 됨" : ""}` : "없음"} />
            <Stat label="평균 걸린 시간" value={average === null ? "—" : formatElapsed(average)} sub={longest === null ? "끝난 배포 없음" : `가장 길었던 것 ${formatElapsed(longest)}`} />
          </div>
          <Strip rows={found} from={ref - span.ms} to={ref} search={location.search} />
        </>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="결과" className="flex flex-wrap gap-1.5">
          <button type="button" aria-pressed={!onlyTrouble && !onlyRunning} onClick={() => set("only", null)} className={chip(!onlyTrouble && !onlyRunning)}>
            전체 <span className="tnum text-xs opacity-80">{found.length}</span>
          </button>
          <button type="button" aria-pressed={onlyTrouble} onClick={() => set("only", onlyTrouble ? null : "trouble")} className={chip(onlyTrouble)} title="배포가 시작된 뒤 한 시간 안에 같은 워크로드에서 장애가 시작된 배포">
            배포 뒤 장애 <span className="tnum text-xs opacity-80">{troubled.length}</span>
          </button>
          <button type="button" aria-pressed={onlyRunning} onClick={() => set("only", onlyRunning ? null : "running")} className={chip(onlyRunning)}>
            진행 중 <span className="tnum text-xs opacity-80">{running.length}</span>
          </button>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div role="group" aria-label="구간" className={GROUP}>
            {SPANS.map((s) => (
              <button key={s.key} type="button" aria-pressed={s.key === span.key} onClick={() => setSpan(s.key)} className={option(s.key === span.key)}>
                {s.label}
              </button>
            ))}
          </div>
          <label className="relative inline-flex h-9 items-center rounded-md border border-line-strong bg-surface pr-2 pl-3 text-sm font-semibold text-ink-2">
            <span className="pointer-events-none">출처:</span>
            <select aria-label="출처" value={source} onChange={(e) => set("source", e.target.value || null)} className="appearance-none bg-transparent pr-4 pl-1 text-ink outline-none">
              {SOURCES.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            <ChevronDownIcon width={14} height={14} className="pointer-events-none absolute right-2 text-ink-3" />
          </label>
          <div className="relative w-full sm:w-56">
            <SearchIcon width={15} height={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <input
              type="search"
              aria-label="배포 찾기"
              placeholder="리소스 이름으로 찾기"
              maxLength={120}
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="h-9 w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-sm text-ink placeholder:text-ink-3"
            />
          </div>
        </div>
      </div>

      {query.isPending ? (
        <SkeletonRows rows={8} height={68} />
      ) : query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          title={`${until}${span.label} 동안 시작된 배포가 없습니다`}
          hint={
            <>
              <strong>Deployment 나 Argo Rollouts 의 Rollout 이 새 ReplicaSet 을 만든 때</strong>와 <strong>Argo CD·Flux 가 리소스를 바꾼 때</strong>를 배포로 셉니다. Pod 수만 바꾼 것과 StatefulSet·DaemonSet 의 변화는 리소스 상세의 "재연 보기" 로 봅니다.
            </>
          }
          action={
            span.key !== "24h" ? (
              <button type="button" onClick={() => setSpan("24h")} className={BUTTON}>
                24시간으로 넓혀 보기
              </button>
            ) : undefined
          }
        />
      ) : visible.length === 0 ? (
        <EmptyState
          title={found.length === 0 ? `‘${text.trim()}’ 의 배포가 없습니다` : onlyTrouble ? "장애로 이어진 배포가 없습니다" : "고른 배포가 없습니다"}
          hint={`${until}${span.label} 동안의 배포는 모두 ${rows.length}건입니다.`}
          action={
            <button
              type="button"
              onClick={() => {
                if (found.length === 0) setText("");
                set("only", null);
                set("source", null);
              }}
              className={BUTTON}
            >
              전체 배포 보기
            </button>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-lg border border-line bg-surface">
          <div aria-hidden className={`${COLS} hidden border-b border-line bg-raised py-2.5! text-xs font-semibold text-ink-2 lg:grid`}>
            <span>결과</span>
            <span>대상</span>
            <span>바뀐 것</span>
            <span>출처</span>
            <span>걸린 시간</span>
            <span>시작</span>
          </div>
          <ul aria-label="배포 기록">
            {visible.map((r) => (
              <Row key={r.entry.id} entry={r.entry} result={r.result} search={location.search} />
            ))}
          </ul>
          <p className="flex flex-wrap items-center gap-x-2 border-t border-line px-5 py-3 text-xs text-ink-3">
            {scope}
            {until}
            {span.label} 동안의 배포 {rows.length}건
            {span.key !== "24h" ? (
              <button type="button" onClick={() => setSpan("24h")} className="font-bold text-link hover:underline">
                · 24시간으로 넓히기
              </button>
            ) : null}
          </p>
          {query.data?.truncated ? <p className="border-t border-line px-5 py-3 text-sm text-ink-3">배포가 많아 최근 것만 보여 줍니다. 구간을 줄이거나 네임스페이스를 고르세요.</p> : null}
          {query.isError ? <p className="border-t border-line px-5 py-3 text-sm text-st-error">갱신에 실패해 이전 결과를 보여 주고 있습니다.</p> : null}
        </div>
      )}
      </div>
    </div>
  );
}
