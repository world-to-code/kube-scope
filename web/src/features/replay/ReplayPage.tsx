import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { storyQuery } from "../../api/queries";
import type { StoryResponse } from "../../api/types";
import { GraphIcon, InfoIcon, PauseIcon, PlayIcon, StepBackIcon, StepForwardIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { ErrorState, SkeletonBlock, Toggle } from "../../components/States";
import { StatusPill } from "../../components/StatusIcon";
import { useMediaQuery } from "../../lib/hooks";
import { KIND_SHORT, namespaceLabel, namespaceParam } from "../../lib/kinds";
import { refreshLabel, useRefreshSetting } from "../../lib/refresh";
import {
  COUNT_LABEL,
  LANE_LIMIT,
  SPEEDS,
  activityDomain,
  actorLabel,
  adjacentStepTime,
  advanceCursor,
  buildHeadline,
  commitUrl,
  shortRevision,
  countSeries,
  filterSteps,
  formatElapsed,
  laneGroups,
  limitLanes,
  pct,
  stateAt,
  stepIndexAt,
  summarizePods,
  type Speed,
  type Win,
} from "../../lib/replay";
import { axisTicks, formatClock, formatFull, formatTick, parseTime, toIso } from "../../lib/time";
import { CountChart, LineSample } from "./CountChart";
import { Lanes, PhaseLegend } from "./Lanes";
import { StepList } from "./StepList";

const HOUR = 3_600_000;
/** 서버 한도는 24시간. 끝이 "지금" 일 때 시계 차이로 넘지 않게 조금 짧게 잡는다. */
const MAX_SPAN = 24 * HOUR - 2 * 60_000;
/** 이름 칸 · 시간 축 · 값 칸. 파드 수 그림과 Pod 줄이 같은 격자를 써서 시각이 세로로 맞는다. */
const GUTTER = "grid grid-cols-[280px_minmax(0,1fr)_136px]";

const btn = "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-sm font-bold whitespace-nowrap text-ink hover:bg-raised disabled:opacity-40";
const iconBtn = "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-line-strong bg-surface text-ink hover:bg-raised disabled:opacity-40";

function Section({ title, hint, aside, children }: { title: string; hint?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-t border-line bg-surface" aria-label={title}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 pt-4 pb-3">
        <h2 className="text-lg font-bold text-ink">{title}</h2>
        {hint ? <div className="min-w-0 text-sm text-ink-2">{hint}</div> : null}
        {aside ? <div className="ml-auto flex flex-wrap items-center gap-3">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

function TimeAxis({ domain }: { domain: Win }) {
  const span = domain.to - domain.from;
  const ticks = axisTicks({ ...domain, anchoredToNow: false }, 6);
  return (
    <div className={`${GUTTER} h-7 border-b border-line text-xs text-ink-3`} aria-hidden>
      <div />
      <div className="relative">
        {ticks.map((t, i) => (
          <span key={t} className={`tnum absolute top-1.5 whitespace-nowrap ${i === 0 ? "" : i === ticks.length - 1 ? "-translate-x-full" : "-translate-x-1/2"}`} style={{ left: `${pct(t, domain)}%` }}>
            {formatTick(t, span)}
          </span>
        ))}
      </div>
      <div />
    </div>
  );
}

/** 시간 축 위의 커서. 그림 위에 겹쳐 놓는다. */
function CursorOverlay({ domain, t, refTime, label = false }: { domain: Win; t: number; refTime: number; label?: boolean }) {
  return (
    <div className={`${GUTTER} pointer-events-none absolute inset-0 z-20`} aria-hidden>
      <div />
      <div className="relative">
        <span className="absolute top-0 bottom-0 w-0.5 -translate-x-1/2 bg-accent" style={{ left: `${pct(t, domain)}%` }} data-testid="cursor-line" />
        {label ? (
          <span
            className={`tnum absolute top-0 rounded-b-md bg-accent px-1.5 py-0.5 text-xs font-bold whitespace-nowrap text-accent-ink ${pct(t, domain) > 85 ? "-translate-x-full" : ""}`}
            style={{ left: `${pct(t, domain)}%` }}
          >
            {formatClock(t, refTime)}
          </span>
        ) : null}
      </div>
      <div />
    </div>
  );
}

function Replay({ story, from, live }: { story: StoryResponse; from: string; live: boolean }) {
  const [sp, setSp] = useSearchParams();
  const setRef = useRef(setSp);
  useLayoutEffect(() => {
    setRef.current = setSp;
  });
  const patch = useCallback((changes: Record<string, string | null>) => {
    setRef.current(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(changes)) {
          if (v === null || v === "") next.delete(k);
          else next.set(k, v);
        }
        return next;
      },
      { replace: true },
    );
  }, []);

  const refresh = useRefreshSetting();
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const fromMs = parseTime(story.from) ?? parseTime(from) ?? 0;
  const toMs = parseTime(story.to) ?? fromMs + HOUR;
  const win = useMemo<Win>(() => ({ from: fromMs, to: Math.max(toMs, fromMs + 1000) }), [fromMs, toMs]);
  const refTime = win.to;

  const showAll = sp.get("zoom") === "all";
  const focused = useMemo(() => activityDomain(story, win), [story, win]);
  const canZoom = focused.from !== win.from || focused.to !== win.to;
  const domain = showAll ? win : focused;

  // ---- 커서와 재생 ----
  const [cursorState, setCursor] = useState<number | null>(() => parseTime(sp.get("t")));
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>(4);
  const cursor = Math.min(domain.to, Math.max(domain.from, cursorState ?? domain.to));
  const atEnd = cursor >= domain.to;

  const actorParam = sp.get("actor");
  // 출처가 빈 문자열인 것(관측된 상태 변화)은 URL 에 "__change" 로 적는다.
  const actor = actorParam === null ? null : actorParam === "__change" ? "" : actorParam;
  const objectUid = sp.get("obj");
  const steps = useMemo(() => filterSteps(story.steps, actor, objectUid), [story.steps, actor, objectUid]);
  const currentIndex = useMemo(() => stepIndexAt(steps, cursor), [steps, cursor]);

  // 타이머와 키보드 처리기가 늘 최신 값을 보게 한다.
  const live2 = useRef({ cursor, domain, steps, playing });
  useLayoutEffect(() => {
    live2.current = { cursor, domain, steps, playing };
  });

  const seek = useCallback((t: number) => {
    setPlaying(false);
    setCursor(Math.round(t));
  }, []);
  const stepBy = useCallback((dir: 1 | -1) => {
    const s = live2.current;
    setPlaying(false);
    setCursor(adjacentStepTime(s.steps, s.cursor, dir, s.domain));
  }, []);
  const togglePlay = useCallback(() => {
    const s = live2.current;
    // 끝에서 누르면 처음부터 다시 튼다.
    if (!s.playing && s.cursor >= s.domain.to) setCursor(s.domain.from);
    setPlaying(!s.playing);
  }, []);

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    // 움직임 줄이기: 커서를 미끄러뜨리지 않고 단계에서 단계로 건너뛴다.
    const id = window.setInterval(
      () => {
        const s = live2.current;
        if (reduced) {
          const next = adjacentStepTime(s.steps, s.cursor, 1, s.domain);
          setCursor(next);
          if (next >= s.domain.to) setPlaying(false);
          return;
        }
        const now = performance.now();
        const r = advanceCursor(s.cursor, now - last, speed, s.domain);
        last = now;
        setCursor(r.t);
        if (r.done) setPlaying(false);
      },
      reduced ? Math.max(200, 1200 / speed) : 50,
    );
    return () => window.clearInterval(id);
  }, [playing, speed, reduced]);

  // 멈춰 있을 때의 커서 위치를 URL 에 둔다 (그 순간을 링크로 나눌 수 있게). 끝에 있으면 지운다.
  useEffect(() => {
    if (playing) return;
    const id = window.setTimeout(() => patch({ t: cursorState === null || cursorState >= domain.to ? null : new Date(cursor).toISOString() }), 250);
    return () => window.clearTimeout(id);
  }, [playing, cursorState, cursor, domain.to, patch]);

  // 키보드: 스페이스 = 재생/일시정지, ←/→ = 이전/다음 단계. 입력 칸에서는 건드리지 않는다.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      const tag = el?.tagName ?? "";
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || el?.isContentEditable) return;
      if (e.key === " " || e.code === "Space") {
        if (tag === "BUTTON" || tag === "A") return;
        e.preventDefault();
        togglePlay();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepBy(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepBy(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePlay, stepBy]);

  // ---- 그릴 것 ----
  const headline = useMemo(() => buildHeadline(story, win, refTime), [story, win, refTime]);
  const series = useMemo(() => countSeries(story.workload.points, win), [story.workload.points, win]);
  const lanes = useMemo(() => laneGroups(story, win), [story, win]);
  const [expanded, setExpanded] = useState(false);
  const limited = useMemo(() => (expanded ? { groups: lanes.groups, hidden: 0 } : limitLanes(lanes.groups, LANE_LIMIT)), [lanes.groups, expanded]);
  const totalPods = lanes.groups.reduce((n, g) => n + g.pods.length, 0);
  const state = useMemo(() => stateAt(story, win, cursor), [story, win, cursor]);

  const actors = useMemo(() => [...new Set(story.steps.map((s) => s.source))], [story.steps]);
  const objects = useMemo(() => {
    const seen = new Map<string, { uid: string; label: string }>();
    for (const s of story.steps) if (!seen.has(s.object.uid)) seen.set(s.object.uid, { uid: s.object.uid, label: `${KIND_SHORT[s.object.kind] ?? s.object.kind} ${s.object.name}` });
    return [...seen.values()];
  }, [story.steps]);

  // ---- 구간 바꾸기 ----
  const setWindow = (nextFrom: number, nextTo: number | null) => {
    setPlaying(false);
    setCursor(null);
    patch({ from: toIso(nextFrom), to: nextTo === null ? null : toIso(nextTo), t: null, zoom: null });
  };
  const widen = () => {
    const span = Math.min(MAX_SPAN, (win.to - win.from) * 2);
    const now = Date.now();
    const center = (win.from + win.to) / 2;
    const to = Math.min(now, center + span / 2);
    setWindow(to - span, live || to >= now - 1000 ? null : to);
  };
  const recent = (hours: number) => setWindow(Date.now() - Math.min(hours * HOUR, MAX_SPAN), null);

  const w = story.workload;
  const exploreSearch = new URLSearchParams();
  if (sp.get("namespace")) exploreSearch.set("namespace", namespaceParam(w.namespace));
  exploreSearch.set("at", toIso(cursor));
  exploreSearch.set("uid", w.uid);

  const select = "h-9 max-w-[260px] rounded-md border border-line-strong bg-surface px-2 text-sm font-medium text-ink";

  return (
    <div className="h-full overflow-y-auto bg-bg" data-testid="replay">
      {/* ---- 한 줄 요약 ---- */}
      <header className="bg-surface px-5 pt-4 pb-5">
        <div className="mb-2 flex flex-wrap items-center gap-2 text-sm text-ink-2">
          <Link to={{ pathname: "/rollouts", search: sp.get("namespace") ? `?namespace=${encodeURIComponent(sp.get("namespace") ?? "")}` : "" }} className="font-semibold text-accent underline-offset-2 hover:underline">
            배포 기록
          </Link>
          <span aria-hidden>›</span>
          <KindBadge kind={w.kind} />
          <span className="font-bold text-ink">{w.name}</span>
          <span>{namespaceLabel(w.namespace)}</span>
          {state.status ? <StatusPill status={state.status} reason={state.reason} /> : null}
        </div>
        <p className="display max-w-[70ch] text-2xl text-balance text-ink" data-testid="headline">
          {headline.text}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-ink-2">
          <span className="tnum" title={`${formatFull(win.from)} ~ ${formatFull(win.to)}`}>
            구간 <span className="font-bold text-ink">{formatClock(win.from, refTime)}</span> ~ <span className="font-bold text-ink">{live ? "지금" : formatClock(win.to, refTime)}</span> ({formatElapsed(win.to - win.from)})
          </span>
          <span className="text-ink-3">{live ? `지금까지 이어지는 구간 — ${refreshLabel(refresh)}` : "끝이 고정된 과거 구간이라 자동 갱신하지 않습니다"}</span>
          <span className="ml-auto flex flex-wrap items-center gap-2">
            <button type="button" className={btn} onClick={widen} disabled={win.to - win.from >= MAX_SPAN}>
              구간 2배로 넓히기
            </button>
            <button type="button" className={btn} onClick={() => recent(1)}>
              최근 1시간
            </button>
            <button type="button" className={btn} onClick={() => recent(6)}>
              최근 6시간
            </button>
          </span>
        </div>
        {story.deploys && story.deploys.length > 0 ? (
          <ul className="mt-3 flex flex-col gap-1.5 rounded-md border border-line bg-raised px-3 py-2.5 text-sm text-ink-2" data-testid="deploys" aria-label="이 구간의 Argo CD 배포">
            {story.deploys.map((d) => {
              const url = commitUrl(d.repoURL, d.revision);
              const ms = parseTime(d.deployedAt);
              return (
                <li key={`${d.application.uid}-${d.deployedAt}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="tnum font-semibold text-ink">{ms === null ? "—" : formatClock(ms, refTime)}</span>
                  <span>
                    Argo CD 가 앱 <span className="font-bold text-ink">{d.application.name}</span> 을 커밋{" "}
                    {url ? (
                      <a href={url} target="_blank" rel="noreferrer" className="font-mono font-bold text-accent underline-offset-2 hover:underline">
                        {shortRevision(d.revision)}
                      </a>
                    ) : (
                      <span className="font-mono font-bold text-ink">{shortRevision(d.revision)}</span>
                    )}{" "}
                    (으)로 맞췄습니다
                  </span>
                  <span className="text-ink-3">
                    {d.automated === true ? "자동 동기화" : d.automated === false ? `수동 동기화${d.username ? ` — ${d.username}` : ""}` : "시작한 주체는 기록에 남아 있지 않습니다"}
                    {d.path ? ` · 경로 ${d.path}` : ""}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
        {headline.quiet ? (
          <p className="mt-3 rounded-md border border-line bg-raised px-3 py-2 text-sm text-ink-2">
            이 구간에는 이 워크로드와 그 아래 Pod 에 기록된 변화가 없습니다. 위의 버튼으로 구간을 넓혀 보세요 (최대 24시간).
          </p>
        ) : null}
        {story.truncated ? <p className="mt-3 text-sm text-st-degraded">단계가 2,000개를 넘어 최근 것만 보여 줍니다. 구간을 줄이면 전부 볼 수 있습니다.</p> : null}
      </header>

      {/* ---- 재생 ---- */}
      <div className="sticky top-0 z-30 flex flex-wrap items-center gap-x-4 gap-y-2 border-y border-line-strong bg-surface px-5 py-2.5" role="group" aria-label="재생">
        <div className="flex items-center gap-1.5">
          <button type="button" className={iconBtn} onClick={() => stepBy(-1)} aria-label="이전 단계" title="이전 단계 (←)">
            <StepBackIcon width={16} height={16} />
          </button>
          <button
            type="button"
            onClick={togglePlay}
            aria-pressed={playing}
            title="재생 / 일시정지 (스페이스)"
            className="inline-flex h-9 w-[104px] shrink-0 items-center justify-center gap-1.5 rounded-md bg-accent px-3 text-sm font-bold text-accent-ink hover:opacity-90"
          >
            {playing ? <PauseIcon width={15} height={15} /> : <PlayIcon width={15} height={15} />}
            {playing ? "일시정지" : atEnd ? "처음부터" : "재생"}
          </button>
          <button type="button" className={iconBtn} onClick={() => stepBy(1)} aria-label="다음 단계" title="다음 단계 (→)">
            <StepForwardIcon width={16} height={16} />
          </button>
        </div>
        <div role="group" aria-label="재생 속도" className="inline-flex shrink-0 overflow-hidden rounded-md border border-line-strong" title="실제 시간의 몇 배로 재생할지">
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={s === speed}
              onClick={() => setSpeed(s)}
              className={`tnum h-9 border-l border-line-strong px-2.5 text-sm font-semibold first:border-l-0 ${s === speed ? "bg-ink text-surface" : "bg-surface text-ink-2 hover:bg-raised"}`}
            >
              {s}×
            </button>
          ))}
        </div>
        <label className="flex min-w-[160px] flex-1 items-center gap-2 text-sm text-ink-2">
          <span className="sr-only">재연 시각</span>
          <input
            type="range"
            className="h-9 min-w-0 flex-1 accent-[var(--accent)]"
            min={domain.from}
            max={domain.to}
            step={1000}
            value={cursor}
            aria-valuetext={formatClock(cursor, refTime)}
            onChange={(e) => seek(Number(e.target.value))}
          />
        </label>
        <div className="flex min-w-0 items-baseline gap-3 text-sm" aria-live={playing ? "off" : "polite"} data-testid="state-at">
          <span className="text-ink-3">이 시각의 상태</span>
          <span className="tnum text-lg font-bold text-ink">{formatClock(cursor, refTime)}</span>
          {state.desired !== null ? (
            <span className="tnum whitespace-nowrap text-ink-2">
              준비 <span className={`font-bold ${state.ready !== null && state.ready < state.desired ? "text-st-degraded" : "text-ink"}`}>{state.ready ?? "—"}</span>/{state.desired}
            </span>
          ) : null}
          <span className="min-w-0 truncate text-ink-2" title={state.pods.map((p) => p.name).join("\n")}>
            Pod {state.pods.length}개{state.pods.length > 0 ? `: ${summarizePods(state.pods)}` : ""}
          </span>
        </div>
        <Link to={{ pathname: "/explore", search: `?${exploreSearch.toString()}` }} className={btn} title="관계 그래프에서 이 시각의 클러스터 상태를 봅니다">
          <GraphIcon width={15} height={15} />이 시각의 클러스터 보기
        </Link>
      </div>

      {/* ---- 파드 수 흐름 ---- */}
      <Section
        title="파드 수 흐름"
        hint={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {series.map((s) => (
              <span key={s.key} className="inline-flex items-center gap-1.5">
                <LineSample k={s.key} />
                {COUNT_LABEL[s.key]}
              </span>
            ))}
          </span>
        }
        aside={
          canZoom || showAll ? (
            <Toggle checked={!showAll} onChange={(v) => patch({ zoom: v ? null : "all" })} title="끄면 받아 온 구간 전체를 같은 축에 그립니다">
              변화가 있는 곳만 넓혀 보기
            </Toggle>
          ) : undefined
        }
      >
        <div className="relative pb-1">
          <CountChart series={series} domain={domain} refTime={refTime} onSeek={seek} gutterClass={GUTTER} />
          {series.length > 0 ? <CursorOverlay domain={domain} t={cursor} refTime={refTime} label /> : null}
        </div>
        <TimeAxis domain={domain} />
      </Section>

      {/* ---- Pod 별 생애 ---- */}
      <Section title="Pod 별 생애" hint={`Pod ${totalPods}개. 줄에 올리거나 초점을 주면 단계별 시각과 머문 시간이 나옵니다.`}>
        <div className="px-5 pb-3">
          <PhaseLegend />
        </div>
        {totalPods === 0 ? (
          <p className="px-5 pb-5 text-sm text-ink-3">이 구간에 이 워크로드 아래에 있던 Pod 가 없습니다.</p>
        ) : (
          <>
            <div className="relative border-t border-line">
              <Lanes groups={limited.groups} workloadUid={w.uid} win={win} domain={domain} cursor={cursor} refTime={refTime} gutterClass={GUTTER} onSeek={seek} />
              <CursorOverlay domain={domain} t={cursor} refTime={refTime} />
            </div>
            <TimeAxis domain={domain} />
            <div className="flex flex-wrap items-center gap-3 px-5 py-2.5 text-sm text-ink-3">
              {limited.hidden > 0 ? (
                <button type="button" className={btn} onClick={() => setExpanded(true)}>
                  예전 Pod {limited.hidden}개 더 보기
                </button>
              ) : expanded && totalPods > LANE_LIMIT ? (
                <button type="button" className={btn} onClick={() => setExpanded(false)}>
                  줄이기
                </button>
              ) : null}
              {lanes.emptyOwners > 0 ? <span>이 구간에 Pod 가 없던 예전 ReplicaSet {lanes.emptyOwners}개는 줄을 그리지 않았습니다.</span> : null}
            </div>
          </>
        )}
      </Section>

      {/* ---- 단계 기록 ---- */}
      <Section
        title="단계 기록"
        hint={`${steps.length.toLocaleString("ko-KR")}건${steps.length !== story.steps.length ? ` (전체 ${story.steps.length.toLocaleString("ko-KR")}건 중)` : ""}${steps.length > 0 ? ". 행을 누르면 그 시각으로 옮깁니다." : ""}`}
        aside={
          <>
            <label className="flex items-center gap-2 text-sm text-ink-2">
              누가
              <select className={select} value={actorParam ?? ""} onChange={(e) => patch({ actor: e.target.value || null })}>
                <option value="">전부</option>
                {actors.map((a) => (
                  <option key={a || "__change"} value={a === "" ? "__change" : a}>
                    {actorLabel(a)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm text-ink-2">
              대상
              <select className={select} value={objectUid ?? ""} onChange={(e) => patch({ obj: e.target.value || null })}>
                <option value="">전부</option>
                {objects.map((o) => (
                  <option key={o.uid} value={o.uid}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          </>
        }
      >
        {steps.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-ink-3">{story.steps.length === 0 ? "이 구간에 기록된 단계가 없습니다." : "고른 조건에 맞는 단계가 없습니다."}</p>
        ) : (
          <StepList steps={steps} currentIndex={currentIndex} refTime={refTime} smooth={!reduced && !playing} onPick={seek} />
        )}
      </Section>

      <p className="flex items-start gap-2 border-t border-line bg-surface px-5 py-4 text-sm text-ink-2">
        <InfoIcon width={16} height={16} className="mt-0.5 shrink-0 text-ink-3" />
        <span>
          알아 둘 한계: Event 의 시각은 초 단위라, 같은 초에 일어난 일의 순서는 구성요소의 순서(컨트롤러 → 스케줄러 → kubelet)로 놓았습니다. "누가" 는 그 일을 한 쿠버네티스 구성요소이지, 변경을 일으킨 사람이나 도구가 아닙니다 — 그것을
          알려면 감사 로그나 Argo CD 기록이 필요한데, 아직 수집하지 않습니다.
        </span>
      </p>
    </div>
  );
}

export default function ReplayPage() {
  const { uid = "" } = useParams();
  const [sp] = useSearchParams();
  // from 이 없으면 "최근 1시간". 화면을 연 때를 분 단위로 고정해, 갱신할 때마다 구간이 밀리지 않게 한다.
  const [opened] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);
  const toParam = parseTime(sp.get("to"));
  const fromParam = parseTime(sp.get("from"));
  const to = toParam === null ? null : toIso(toParam);
  const from = toIso(fromParam ?? (toParam ?? opened) - HOUR);
  const query = useQuery({ ...storyQuery({ uid, from, to }), enabled: uid !== "" });

  if (query.isPending) {
    return (
      <div className="flex h-full flex-col gap-4 bg-surface p-5">
        <SkeletonBlock className="h-8 w-2/3" />
        <SkeletonBlock className="h-10 w-full" />
        <SkeletonBlock className="h-36 w-full" />
        <SkeletonBlock className="h-48 w-full" />
        <span className="sr-only" role="status">
          재연할 기록을 불러오는 중
        </span>
      </div>
    );
  }
  if (!query.data) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-surface">
        <ErrorState title="재연할 기록을 불러오지 못했습니다" error={query.error} onRetry={() => void query.refetch()} />
        <Link to="/rollouts" className="text-sm font-semibold text-accent underline underline-offset-2">
          배포 기록으로 가기
        </Link>
      </div>
    );
  }
  return <Replay key={uid} story={query.data} from={from} live={to === null} />;
}
