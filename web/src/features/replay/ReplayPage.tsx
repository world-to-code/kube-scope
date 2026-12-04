import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { storyQuery } from "../../api/queries";
import type { StoryResponse } from "../../api/types";
import { JailStories } from "../security/JailStories";
import { ChevronDownIcon, GraphIcon, InfoIcon, PauseIcon, PlayIcon, StepBackIcon, StepForwardIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { ErrorState, SkeletonBlock } from "../../components/States";
import { StatusPill } from "../../components/StatusIcon";
import { useMediaQuery } from "../../lib/hooks";
import { namespaceLabel, namespaceParam } from "../../lib/kinds";
import { OLD_REPLICA_SETS } from "../../lib/oldReplicaSets";
import { refreshLabel, useRefreshSetting } from "../../lib/refresh";
import {
  SPEEDS,
  activityDomain,
  adjacentStepTime,
  buildHeadline,
  commitUrl,
  shortRevision,
  filterSteps,
  formatElapsed,
  stateAt,
  stepIndexAt,
  summarizePods,
  warnSteps,
  type Speed,
  type Win,
  readVia,
  VIA_LABEL,
} from "../../lib/replay";
import { buildScene, momentTimes, playClock, sliderMarks, type MarkTone } from "../../lib/scene";
import { useStoredFlag } from "../../lib/storage";
import { formatClock, formatFull, parseTime, toIso } from "../../lib/time";
import { LayoutMenu } from "./LayoutMenu";
import { ScenePanel } from "./ScenePanel";
import { CountPanel, LIMITS_NOTE, LanesPanel, StepsPanel } from "./panels";
import { useDock } from "./useDock";
import { ReplayViewContext, type ReplayView } from "./view";

// 도킹 라이브러리는 크다. 넓은 화면에서 작업 공간을 그릴 때에만 받는다 (좁은 화면의 쌓기에서는 받지 않는다).
const Workspace = lazy(() => import("./Workspace"));

const HOUR = 3_600_000;
/** 서버 한도는 24시간. 끝이 "지금" 일 때 시계 차이로 넘지 않게 조금 짧게 잡는다. */
const MAX_SPAN = 24 * HOUR - 2 * 60_000;
/** 이보다 좁거나 낮은 화면에서는 패널을 끌어 놓을 자리가 없으므로, 한 줄로 쌓아 세로로 스크롤한다. */
const DOCK_QUERY = "(min-width: 1024px) and (min-height: 620px)";

/** 방금 일어난 일로 보여 주는 시간 (화면의 시간, ms). 재생 속도를 곱해 기록의 시간으로 바꾼다. */
/** 방금 일어난 일로 보여 주는 시간 (재생한 시간) */
const FRESH_MS = 2200;
const MARK: Record<MarkTone, string> = { error: "bg-st-error", warn: "bg-st-degraded", born: "bg-st-healthy", died: "bg-st-terminating", info: "bg-ink-3 opacity-50" };

const btn = "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-sm font-bold whitespace-nowrap text-ink hover:bg-raised disabled:opacity-40";
const iconBtn = "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-line-strong bg-surface text-ink hover:bg-raised disabled:opacity-40";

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

  const [showOld] = useStoredFlag(OLD_REPLICA_SETS, false);
  const scene = useMemo(() => buildScene(story, win, showOld), [story, win, showOld]);
  const moments = useMemo(() => momentTimes(scene, story.steps, win), [scene, story.steps, win]);
  const marks = useMemo(() => sliderMarks(story.steps, domain), [story.steps, domain]);
  const [skipQuiet, setSkipQuiet] = useStoredFlag("kubescope.replay.skipQuiet", true);
  const clock = useMemo(() => playClock(moments, story.steps, domain, speed, skipQuiet), [moments, story.steps, domain, speed, skipQuiet]);
  // 보는 범위 앞에서 일어난 일은 방금 일어난 것이 아니다.
  const until = useCallback((at: number) => (at < domain.from ? at : clock.toTime(clock.toPlay(at) + FRESH_MS)), [clock, domain.from]);

  // 타이머와 키보드 처리기가 늘 최신 값을 보게 한다.
  const live2 = useRef({ cursor, domain, steps, playing, clock });
  useLayoutEffect(() => {
    live2.current = { cursor, domain, steps, playing, clock };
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
        const next = s.clock.toTime(s.clock.toPlay(s.cursor) + now - last);
        last = now;
        setCursor(next);
        if (next >= s.domain.to) setPlaying(false);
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
      // 패널의 탭 줄에 초점이 있으면 ←/→ 는 탭 사이를 옮기고 스페이스는 그 탭을 고른다 (도킹 라이브러리가 처리).
      if (el?.closest('[role="tab"]')) return;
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
  // 격리 이벤트(Quarantined)가 있으면 보안 화면의 사건 경과로 잇는다
  const [jailOpen, setJailOpen] = useState(false);
  const via = readVia(sp.get("via"));
  const viaLink = (() => {
    const q = new URLSearchParams(VIA_LABEL[via].search ?? "");
    if (sp.get("namespace")) q.set("namespace", sp.get("namespace") ?? "");
    const qs = q.toString();
    return { pathname: VIA_LABEL[via].pathname, search: qs ? `?${qs}` : "" };
  })();
  const jailed = useMemo(() => [...new Set(story.steps.filter((x) => x.type === "event" && x.reason === "Quarantined").map((x) => x.object.name))], [story.steps]);
  const state = useMemo(() => stateAt(story, win, cursor), [story, win, cursor]);
  const warnCount = useMemo(() => warnSteps(story.steps).length, [story.steps]);

  // 넓은 화면에서는 패널을 끌어 배치하는 작업 공간, 좁으면 한 줄로 쌓는다. (matchMedia 가 없는 환경은 쌓기)
  const wide = useMediaQuery(DOCK_QUERY);
  const dockMode = wide && typeof window.matchMedia === "function";
  const dock = useDock();
  const [headerOpen, setHeaderOpen] = useStoredFlag("kubescope.replay.header.open", false);
  /** 요약을 다 펼쳐 보이는가. 쌓기에서는 늘 펼친다. */
  const full = !dockMode || headerOpen;

  const view = useMemo<ReplayView>(
    () => ({ story, win, domain, refTime, cursor, playing, reduced, live, scene, until, seek, patch, showAll, canZoom, steps, currentIndex, actorParam, objectUid, state }),
    [story, win, domain, refTime, cursor, playing, reduced, live, scene, until, seek, patch, showAll, canZoom, steps, currentIndex, actorParam, objectUid, state],
  );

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
  const recordedFrom = parseTime(story.recordedFrom);
  const exploreSearch = new URLSearchParams();
  if (sp.get("namespace")) exploreSearch.set("namespace", namespaceParam(w.namespace));
  exploreSearch.set("at", toIso(cursor));
  exploreSearch.set("uid", w.uid);

  const deploys = story.deploys ?? [];
  const lastDeploy = deploys[deploys.length - 1];
  const lastDeployMs = lastDeploy ? parseTime(lastDeploy.deployedAt) : null;
  const windowButtons = (
    <span className="flex flex-wrap items-center gap-2">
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
  );
  const windowText = (
    <span className="tnum whitespace-nowrap" title={`${formatFull(win.from)} ~ ${formatFull(win.to)}`}>
      구간 <span className="font-bold text-ink">{formatClock(win.from, refTime)}</span> ~ <span className="font-bold text-ink">{live ? "지금" : formatClock(win.to, refTime)}</span> ({formatElapsed(win.to - win.from)})
    </span>
  );

  return (
    <ReplayViewContext.Provider value={view}>
      <div className={`h-full bg-bg ${dockMode ? "flex flex-col overflow-hidden" : "overflow-y-auto"}`} data-testid="replay" data-layout={dockMode ? "dock" : "stack"}>
        {/* ---- 한 줄 요약 ---- */}
        <header className={`shrink-0 bg-surface px-5 ${full ? "pt-4 pb-5" : "pt-2.5 pb-3"}`}>
          <div className={`flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-ink-2 ${full ? "mb-2" : "mb-1.5"}`}>
            <Link to={viaLink} className="font-semibold text-accent underline-offset-2 hover:underline">
              {VIA_LABEL[via].label}
            </Link>
            <span aria-hidden>›</span>
            <KindBadge kind={w.kind} />
            <span className="font-bold text-ink">{w.name}</span>
            <span>{namespaceLabel(w.namespace)}</span>
            {state.status ? <StatusPill status={state.status} reason={state.reason} /> : null}
            {dockMode ? (
              <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1.5">
                {full ? null : windowText}
                {full ? null : windowButtons}
                <button type="button" className={btn} aria-expanded={headerOpen} onClick={() => setHeaderOpen(!headerOpen)} title={headerOpen ? "요약을 접어 패널에 자리를 내줍니다" : "요약 전체와 배포 내역을 봅니다"}>
                  {headerOpen ? "요약 접기" : "요약 펼치기"}
                  <ChevronDownIcon width={14} height={14} className={headerOpen ? "rotate-180" : ""} />
                </button>
              </span>
            ) : null}
          </div>
          <p className={full ? "display max-w-[70ch] text-2xl text-balance text-ink" : "display line-clamp-2 text-lg text-ink"} title={full ? undefined : headline.text} data-testid="headline">
            {headline.text}
          </p>
          {jailed.length > 0 ? (
            <p role="note" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-l-4 border-line border-l-st-error bg-surface px-3 py-2 text-sm">
              <span className="font-bold text-st-error">{`🔒 이 구간에 보안 탐지로 격리된 파드가 있습니다: ${jailed.join(", ")}`}</span>
              <span className="text-ink-2">
                {story.steps.some((x) => x.type === "security")
                  ? "파드 안에서 실행한 명령과 Tetragon 차단, 누가 격리했는지는 단계 기록에 시각 순으로 있습니다. 알림·조사·격리 뒤에 생긴 일까지 한 번에 보려면 사건 경과를 펼치세요."
                  : story.security?.state === "forbidden"
                    ? "Tetragon 기록을 볼 권한(로그 보기)이 없어 파드 안에서 한 일은 보이지 않습니다. 격리와 파드 교체만 보입니다."
                    : "이 구간에서 Tetragon 기록을 읽지 못해 격리와 파드 교체만 보입니다. 사건 경과에서 다시 찾아 볼 수 있습니다."}
              </span>
              <button type="button" className="font-semibold text-accent hover:underline" aria-expanded={jailOpen} onClick={() => setJailOpen(!jailOpen)}>
                {jailOpen ? "사건 경과 접기" : "사건 경과 펼치기"}
              </button>
              <Link to={{ pathname: "/security", search: `?view=quarantine&namespace=${encodeURIComponent(w.namespace)}` }} className="text-ink-2 hover:underline">
                보안 화면에서 보기
              </Link>
            </p>
          ) : null}
          {jailed.length > 0 && jailOpen ? (
            <div className="mt-2 max-h-[70vh] overflow-y-auto">
              <JailStories namespace={w.namespace} pods={jailed} />
            </div>
          ) : null}
          {full ? (
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-ink-2">
              {windowText}
              <span className="text-ink-3">{live ? `지금까지 이어지는 구간 — ${refreshLabel(refresh)}` : "끝이 고정된 과거 구간이라 자동 갱신하지 않습니다"}</span>
              <span className="ml-auto">{windowButtons}</span>
            </div>
          ) : lastDeploy ? (
            <p className="mt-1 truncate text-sm text-ink-2" data-testid="deploys-brief">
              <span className="font-semibold text-ink">Argo CD 배포 {deploys.length}건</span> — <span className="tnum">{lastDeployMs === null ? "—" : formatClock(lastDeployMs, refTime)}</span> 앱 <span className="font-bold text-ink">{lastDeploy.application.name}</span> 커밋{" "}
              <span className="font-mono font-bold text-ink">{shortRevision(lastDeploy.revision)}</span>
              {deploys.length > 1 ? ` 외 ${deploys.length - 1}건` : ""}
              <span className="text-ink-3"> · 자세한 내역은 요약 펼치기</span>
            </p>
          ) : null}
          {full && deploys.length > 0 ? (
            <ul className="mt-3 flex flex-col gap-1.5 rounded-md border border-line bg-raised px-3 py-2.5 text-sm text-ink-2" data-testid="deploys" aria-label="이 구간의 Argo CD 배포">
              {deploys.map((d) => {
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
                    {d.commit ? (
                      <span className="basis-full pl-1 text-ink-2" data-testid="deploy-commit">
                        ↳ <span className="font-semibold text-ink">{d.commit.title}</span>
                        <span className="text-ink-3">{` — ${d.commit.author}`}</span>
                        {d.commit.pulls.map((p) => (
                          <a key={p.number} href={p.url} target="_blank" rel="noreferrer" title={p.title} className="ml-2 font-semibold text-accent underline-offset-2 hover:underline">
                            {`PR #${p.number}`}
                          </a>
                        ))}
                        {d.commit.source ? (
                          <span className="block pl-4" data-testid="deploy-source">
                            원본{" "}
                            <a href={d.commit.source.url} target="_blank" rel="noreferrer" className="font-mono font-bold text-accent underline-offset-2 hover:underline">
                              {`${d.commit.source.repo}@${shortRevision(d.commit.source.sha)}`}
                            </a>{" "}
                            <span className="font-semibold text-ink">{d.commit.source.title}</span>
                            <span className="text-ink-3">{` — ${d.commit.source.author}`}</span>
                            {d.commit.source.pulls.map((p) => (
                              <a key={p.number} href={p.url} target="_blank" rel="noreferrer" title={p.title} className="ml-2 font-semibold text-accent underline-offset-2 hover:underline">
                                {`PR #${p.number}`}
                              </a>
                            ))}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {full && headline.quiet ? (
            <p className="mt-3 rounded-md border border-line bg-raised px-3 py-2 text-sm text-ink-2">
              이 구간에는 이 워크로드와 그 아래 Pod 에 기록된 변화가 없습니다. 위의 버튼으로 구간을 넓혀 보세요 (최대 24시간).
            </p>
          ) : null}
          {recordedFrom !== null ? (
            <p className={`text-sm text-ink-2 ${full ? "mt-3" : "mt-1"}`} data-testid="recorded-from">
              이 워크로드의 기록은 <span className="tnum font-bold text-ink">{formatClock(recordedFrom, refTime)}</span> 부터 있어, 거기서부터 재연합니다. 그 전의 일은 알 수 없습니다.
            </p>
          ) : null}
          {story.truncated ? <p className={`text-sm text-st-degraded ${full ? "mt-3" : "mt-1"}`}>단계가 2,000개를 넘어 최근 것만 보여 줍니다. 구간을 줄이면 전부 볼 수 있습니다.</p> : null}
        </header>

        {/* ---- 재생 ---- */}
        <div className={`z-30 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-y border-line-strong bg-surface px-5 py-2.5 ${dockMode ? "relative" : "sticky top-0"}`} role="group" aria-label="재생">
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
          <div role="group" aria-label="재생 속도" className="inline-flex shrink-0 overflow-hidden rounded-md border border-line-strong" title="실제 시간의 몇 배로 재생할지. 일이 몰린 곳은 하나씩 볼 수 있게 더 천천히 갑니다">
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
          <button
            type="button"
            className={skipQuiet ? btn.replace("border-line-strong bg-surface", "border-accent bg-accent-soft").replace("text-ink hover:bg-raised", "text-accent") : btn}
            aria-pressed={skipQuiet}
            onClick={() => setSkipQuiet(!skipQuiet)}
            title="아무 일도 없는 동안은 다음 일까지 빨리 감습니다"
          >
            조용한 구간 건너뛰기
          </button>
          <label className="relative flex min-w-[160px] flex-1 items-center gap-2 text-sm text-ink-2">
            <span className="sr-only">재연 시각</span>
            {/* 손잡이의 절반(8px)만큼 안쪽이 실제로 움직이는 폭이다 */}
            <span className="pointer-events-none absolute inset-x-2 top-0 h-2" aria-hidden data-testid="slider-marks">
              {marks.map((m) => (
                <span key={m.at} className={`absolute h-2 w-[3px] -translate-x-1/2 rounded-full ${MARK[m.tone]}`} style={{ left: `${((m.at - domain.from) / (domain.to - domain.from)) * 100}%` }} />
              ))}
            </span>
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
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-sm" aria-live={playing ? "off" : "polite"} data-testid="state-at">
            <span className="whitespace-nowrap text-ink-3">이 시각의 상태</span>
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
          {dockMode ? <LayoutMenu open={dock.open} notes={warnCount > 0 ? { warn: `${warnCount.toLocaleString("ko-KR")}건` } : undefined} onToggle={dock.toggle} onReset={dock.reset} /> : null}
        </div>

        {dockMode ? (
          <div className="min-h-0 flex-1" data-testid="workspace">
            <Suspense
              fallback={
                <div className="flex h-full flex-col gap-3 bg-surface p-5">
                  <SkeletonBlock className="h-40 w-full" />
                  <SkeletonBlock className="h-24 w-full" />
                  <span className="sr-only" role="status">
                    패널을 준비하는 중
                  </span>
                </div>
              }
            >
              <Workspace dock={dock} />
            </Suspense>
          </div>
        ) : (
          <>
            <ScenePanel mode="stack" />
            <CountPanel mode="stack" />
            <LanesPanel mode="stack" />
            <StepsPanel mode="stack" />
            <p className="flex items-start gap-2 border-t border-line bg-surface px-5 py-4 text-sm text-ink-2">
              <InfoIcon width={16} height={16} className="mt-0.5 shrink-0 text-ink-3" />
              <span>{LIMITS_NOTE}</span>
            </p>
          </>
        )}
      </div>
    </ReplayViewContext.Provider>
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
