import { useMemo, useRef, useState, type ReactNode } from "react";
import { InfoIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { Toggle } from "../../components/States";
import { StatusIcon, StatusPill } from "../../components/StatusIcon";
import { STATUS_TEXT } from "../../components/statusClasses";
import { useElementSize, useMediaQuery } from "../../lib/hooks";
import { useStoredFlag } from "../../lib/storage";
import { KIND_SHORT } from "../../lib/kinds";
import {
  COUNT_LABEL,
  LANE_LIMIT,
  SEGMENT_LABEL,
  actorLabel,
  countSeries,
  keySteps,
  laneGroups,
  limitLanes,
  pct,
  podsAtByOwner,
  stepIndexAt,
  summarizePods,
  warnSteps,
  type Win,
} from "../../lib/replay";
import { STATUS_LABEL } from "../../lib/status";
import { axisTicks, formatClock, formatTick } from "../../lib/time";
import { COUNT_HEIGHT, CountChart, LineSample } from "./CountChart";
import { Lanes, PhaseLegend } from "./Lanes";
import { PANEL_TITLE, type PanelId } from "./layout";
import { StepList } from "./StepList";
import { useView, type PanelMode } from "./view";

/**
 * 이름 칸 · 시간 축 · 값 칸. 파드 수 그림과 Pod 줄이 같은 격자를 써서 시각이 세로로 맞는다.
 * 패널이 좁으면 양쪽 칸을 줄인다 — 같은 폭의 패널끼리는 같은 문턱에서 같이 줄어들어 축이 계속 맞는다.
 */
const GUTTER =
  "grid [--lane-name:280px] [--lane-val:136px] grid-cols-[var(--lane-name)_minmax(0,1fr)_var(--lane-val)] @max-4xl:[--lane-name:176px] @max-4xl:[--lane-val:108px] @max-lg:[--lane-name:120px] @max-lg:[--lane-val:92px]";

const btn = "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-sm font-bold whitespace-nowrap text-ink hover:bg-raised disabled:opacity-40";

// ---- 틀 ----

export function Frame({ id, mode, hint, aside, children }: { id: PanelId; mode: PanelMode; hint?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  const title = PANEL_TITLE[id];
  if (mode === "card") {
    return (
      <section className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-surface" aria-label={title}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 pt-4 pb-3">
          <h2 className="text-base font-bold text-ink">{title}</h2>
          {hint ? <div className="min-w-0 text-sm text-ink-2">{hint}</div> : null}
          {aside ? <div className="ml-auto flex flex-wrap items-center gap-3">{aside}</div> : null}
        </div>
        {children}
      </section>
    );
  }
  if (mode === "stack") {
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
  // 제목과 이름표(region · tabpanel)는 패널의 탭 줄이 맡는다. 여기에는 보조 설명과 조작만 둔다.
  return (
    <div className="@container flex h-full min-h-0 flex-col bg-surface text-ink" data-panel={id}>
      {hint || aside ? (
        <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-4 py-1">
          {hint ? <div className="min-w-0 text-sm text-ink-2">{hint}</div> : null}
          {aside ? <div className="flex min-w-0 flex-1 items-center justify-end gap-x-3 gap-y-1 @max-md:flex-wrap">{aside}</div> : null}
        </div>
      ) : null}
      {children}
    </div>
  );
}

function TimeAxis({ domain, sticky = false }: { domain: Win; sticky?: boolean }) {
  const span = domain.to - domain.from;
  // 눈금 글자가 겹치지 않을 만큼만 둔다 (패널이 좁으면 줄인다).
  const trackRef = useRef<HTMLDivElement>(null);
  const width = useElementSize(trackRef)?.width ?? null;
  const ticks = axisTicks({ ...domain, anchoredToNow: false }, width === null ? 6 : Math.max(1, Math.min(6, Math.floor(width / 104))));
  return (
    <div className={`${GUTTER} h-7 border-b border-line text-xs text-ink-3 ${sticky ? "sticky top-0 z-[25] bg-surface" : ""}`} aria-hidden>
      <div />
      <div ref={trackRef} className="relative">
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

function ZoomToggle() {
  const { canZoom, showAll, patch } = useView();
  if (!canZoom && !showAll) return null;
  return (
    <Toggle checked={!showAll} onChange={(v) => patch({ zoom: v ? null : "all" })} title="끄면 받아 온 구간 전체를 같은 축에 그립니다">
      변화가 있는 곳만 넓혀 보기
    </Toggle>
  );
}

/** 세로로 스크롤되는 패널 본문. 스크롤바 자리를 늘 비워 두어, 위아래로 쌓인 패널의 시간 축이 어긋나지 않게 한다. */
const SCROLL = "min-h-0 flex-1 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable]";

// ---- 파드 수 흐름 ----

const AXIS_HEIGHT = 28;

export function CountPanel({ mode }: { mode: PanelMode }) {
  const { story, win, domain, refTime, cursor, seek } = useView();
  const series = useMemo(() => countSeries(story.workload.points, win), [story.workload.points, win]);
  const boxRef = useRef<HTMLDivElement>(null);
  const box = useElementSize(boxRef);
  // 패널 안에서는 그림이 남는 높이를 다 쓴다 (축과 아래 여백을 뺀 만큼).
  const height = mode === "dock" && box ? Math.max(72, box.height - AXIS_HEIGHT - 5) : COUNT_HEIGHT;
  const body = (
    <>
      <div className="relative pb-1">
        <CountChart series={series} domain={domain} refTime={refTime} onSeek={seek} gutterClass={GUTTER} height={height} />
        {series.length > 0 ? <CursorOverlay domain={domain} t={cursor} refTime={refTime} label /> : null}
      </div>
      <TimeAxis domain={domain} />
    </>
  );
  return (
    <Frame
      id="count"
      mode={mode}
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
      aside={<ZoomToggle />}
    >
      {mode === "dock" ? (
        <div ref={boxRef} className={SCROLL}>
          {body}
        </div>
      ) : (
        body
      )}
    </Frame>
  );
}

// ---- Pod 별 생애 ----

export function LanesPanel({ mode }: { mode: PanelMode }) {
  const { story, win, domain, refTime, cursor, seek } = useView();
  const lanes = useMemo(() => laneGroups(story, win), [story, win]);
  const [expanded, setExpanded] = useState(false);
  const limited = useMemo(() => (expanded ? { groups: lanes.groups, hidden: 0 } : limitLanes(lanes.groups, LANE_LIMIT)), [lanes.groups, expanded]);
  const totalPods = lanes.groups.reduce((n, g) => n + g.pods.length, 0);
  const dock = mode === "dock";
  // 범례는 낮은 화면에서는 처음에 접어 둔다 (줄이 보일 자리가 먼저다). 한 번 고르면 그대로 기억한다.
  const tall = useMediaQuery("(min-height: 800px)");
  const [legend, setLegend] = useStoredFlag("kubescope.replay.legend", tall);

  const rows = (
    <div className={`relative ${dock ? "" : "border-t border-line"}`}>
      <Lanes groups={limited.groups} workloadUid={story.workload.uid} win={win} domain={domain} cursor={cursor} refTime={refTime} gutterClass={GUTTER} onSeek={seek} />
      <CursorOverlay domain={domain} t={cursor} refTime={refTime} />
    </div>
  );
  const more =
    limited.hidden > 0 || (expanded && totalPods > LANE_LIMIT) || lanes.emptyOwners > 0 ? (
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
    ) : dock ? null : (
      <div className="h-2.5" />
    );
  const empty = <p className="px-5 py-4 text-sm text-ink-3">이 구간에 이 워크로드 아래에 있던 Pod 가 없습니다.</p>;

  return (
    <Frame
      id="lanes"
      mode={mode}
      hint={dock ? <span title="줄에 올리거나 초점을 주면 단계별 시각과 머문 시간이 나옵니다.">Pod {totalPods}개</span> : `Pod ${totalPods}개. 줄에 올리거나 초점을 주면 단계별 시각과 머문 시간이 나옵니다.`}
      aside={
        dock ? (
          <>
            <Toggle checked={legend} onChange={setLegend} title="막대의 무늬가 무슨 단계인지 패널 아래에 보여 줍니다">
              범례
            </Toggle>
            <ZoomToggle />
          </>
        ) : undefined
      }
    >
      {dock ? (
        <>
          <div className={SCROLL} data-lane-scroll>
            {totalPods === 0 ? (
              empty
            ) : (
              <>
                <TimeAxis domain={domain} sticky />
                {rows}
                {more}
              </>
            )}
          </div>
          {legend ? (
            <div className="max-h-[30%] shrink-0 overflow-y-auto border-t border-line px-4 py-2">
              <PhaseLegend />
            </div>
          ) : null}
        </>
      ) : (
        <>
          <div className="px-5 pb-3">
            <PhaseLegend />
          </div>
          {totalPods === 0 ? (
            empty
          ) : (
            <>
              {rows}
              <TimeAxis domain={domain} />
              {more}
            </>
          )}
        </>
      )}
    </Frame>
  );
}

// ---- 단계 기록 ----

export const LIMITS_NOTE =
  'Event 의 시각은 초 단위라, 같은 초에 일어난 일은 컨트롤러, 스케줄러, kubelet 차례로 놓았습니다. "누가" 는 그 일을 한 쿠버네티스 구성요소이며, 변경을 일으킨 사람이나 도구가 아닙니다.';

export function StepsPanel({ mode }: { mode: PanelMode }) {
  const { story, steps, currentIndex, refTime, reduced, playing, seek, patch, allSteps, actorParam, objectUid } = useView();
  const [note, setNote] = useState(false);
  const dock = mode === "dock";
  const actors = useMemo(() => [...new Set(story.steps.map((s) => s.source))], [story.steps]);
  const keys = useMemo(() => keySteps(story.steps).length, [story.steps]);
  const now = steps[currentIndex];
  const objects = useMemo(() => {
    const seen = new Map<string, { uid: string; label: string }>();
    for (const s of story.steps) if (!seen.has(s.object.uid)) seen.set(s.object.uid, { uid: s.object.uid, label: `${KIND_SHORT[s.object.kind] ?? s.object.kind} ${s.object.name}` });
    return [...seen.values()];
  }, [story.steps]);
  const select = "h-8 min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-2 text-sm font-medium text-ink";

  return (
    <Frame
      id="steps"
      mode={mode}
      hint={
        <span role="group" aria-label="보일 단계" className="inline-flex overflow-hidden rounded-md border border-line-strong">
          {[false, true].map((all) => (
            <button
              key={String(all)}
              type="button"
              aria-pressed={all === allSteps}
              title={all ? "이미지 받기, 컨테이너 시작 같은 단계까지 봅니다" : "경고, 배포, 파드 수, Pod 의 생성·준비·삭제만 봅니다"}
              onClick={() => patch(all ? { steps: "all" } : { steps: null, actor: null, obj: null })}
              className={`tnum h-8 px-2.5 text-sm ${all ? "border-l border-line-strong" : ""} ${all === allSteps ? "bg-ink font-bold text-surface" : "font-medium text-ink-2 hover:bg-raised"}`}
            >
              {all ? "전부" : "주요 단계"} {(all ? story.steps.length : keys).toLocaleString("ko-KR")}
            </button>
          ))}
        </span>
      }
      aside={
        <>
          {dock ? (
            <button
              type="button"
              aria-expanded={note}
              aria-label="이 기록의 한계"
              title="이 기록의 한계"
              onClick={() => setNote(!note)}
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line-strong hover:bg-raised ${note ? "bg-accent-soft text-accent" : "bg-surface text-ink-2"}`}
            >
              <InfoIcon width={16} height={16} />
            </button>
          ) : null}
        </>
      }
    >
      {allSteps ? (
        <div className="grid shrink-0 grid-cols-2 gap-3 border-b border-line px-4 py-1.5">
          <label className="flex min-w-0 items-center gap-2 text-sm whitespace-nowrap text-ink-2">
            누가
            <select className={select} value={actorParam ?? ""} onChange={(e) => patch({ steps: "all", actor: e.target.value || null })}>
              <option value="">전부</option>
              {actors.map((a) => (
                <option key={a || "__change"} value={a === "" ? "__change" : a}>
                  {actorLabel(a)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 items-center gap-2 text-sm whitespace-nowrap text-ink-2">
            대상
            <select className={select} value={objectUid ?? ""} onChange={(e) => patch({ steps: "all", obj: e.target.value || null })}>
              <option value="">전부</option>
              {objects.map((o) => (
                <option key={o.uid} value={o.uid}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
      {dock && note ? <p className="shrink-0 border-b border-line bg-raised px-4 py-2.5 text-xs text-ink-2">{LIMITS_NOTE}</p> : null}
      {steps.length === 0 ? (
        <p className={`px-5 text-sm text-ink-3 ${dock ? "py-4" : "pb-5"}`}>{story.steps.length === 0 ? "이 구간에 기록된 단계가 없습니다." : "고른 조건에 맞는 단계가 없습니다."}</p>
      ) : dock || mode === "card" ? (
        <div className={mode === "card" ? "flex h-[380px] min-h-0 flex-col border-t border-line" : "min-h-0 flex-1"}>
          <StepList steps={steps} currentIndex={currentIndex} refTime={refTime} smooth={!reduced && !playing} fill onPick={seek} />
        </div>
      ) : (
        <StepList steps={steps} currentIndex={currentIndex} refTime={refTime} smooth={!reduced && !playing} onPick={seek} />
      )}
      {now && now.message && (now.type === "event" || now.type === "security") ? (
        <div className="max-h-[30%] shrink-0 overflow-y-auto border-t border-line bg-raised px-4 py-2.5 text-sm" data-testid="step-detail">
          <p className="text-xs text-ink-3">
            {actorLabel(now.source)} <span className="font-mono">{now.reason}</span>
          </p>
          <p className="mt-0.5 break-words text-ink">{now.message}</p>
        </div>
      ) : null}
    </Frame>
  );
}

// ---- 이 시각의 상태 ----

export function StatePanel({ mode }: { mode: PanelMode }) {
  const { story, win, state, cursor, refTime } = useView();
  const groups = useMemo(() => podsAtByOwner(story, win, state.pods), [story, win, state.pods]);
  const short = state.desired !== null && state.ready !== null && state.ready < state.desired;
  const counts: { label: string; value: number | null; warn?: boolean }[] = [
    { label: COUNT_LABEL.desired, value: state.desired },
    { label: COUNT_LABEL.ready, value: state.ready, warn: short },
    { label: COUNT_LABEL.available, value: state.available },
    { label: "새 버전", value: state.upToDate },
  ].filter((c) => c.value !== null);

  return (
    <Frame id="state" mode={mode}>
      <div className={mode === "dock" ? "min-h-0 flex-1 overflow-y-auto" : undefined} data-testid="state-panel">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 pt-3 pb-2.5">
          <span className="tnum display text-xl text-ink">{formatClock(cursor, refTime)}</span>
          {state.status ? <StatusPill status={state.status} reason={state.reason} /> : null}
        </div>
        {story.workload.kind === "Pod" ? null : counts.length > 0 ? (
          <dl className="grid grid-cols-[repeat(auto-fit,minmax(76px,1fr))] border-y border-line">
            {counts.map((c) => (
              <div key={c.label} className="border-l border-line px-4 py-2 first:border-l-0">
                <dt className="text-xs whitespace-nowrap text-ink-3">{c.label}</dt>
                <dd className={`tnum display text-2xl ${c.warn ? "text-st-degraded" : "text-ink"}`}>{c.value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="border-y border-line px-4 py-2.5 text-sm text-ink-3">이 종류는 파드 수가 기록되지 않습니다.</p>
        )}
        <p className="px-4 pt-3 pb-2 text-sm text-ink-2">
          <span className="font-bold text-ink">Pod {state.pods.length}개</span>
          {state.pods.length > 0
            ? ` · ${summarizePods(state.pods)}`
            : story.workload.kind === "Pod"
              ? " — 이 시각에는 이 Pod 가 없었습니다."
              : " — 이 시각에는 이 워크로드 아래에 Pod 가 없습니다."}
        </p>
        {groups.map((g) => (
          <section key={g.owner.uid} aria-label={`이 시각의 ${g.owner.kind} ${g.owner.name}`}>
            {g.owner.uid === story.workload.uid ? null : (
              <div className="flex h-8 min-w-0 items-center gap-2 border-y border-line bg-raised px-4">
                <KindBadge kind={g.owner.kind} className="h-5" />
                <span className="truncate text-sm font-bold text-ink" title={g.owner.name}>
                  {g.owner.name}
                </span>
                <span className="ml-auto shrink-0 text-xs text-ink-3">Pod {g.pods.length}개</span>
              </div>
            )}
            <ul>
              {g.pods.map((p) => (
                <li key={p.uid} className="flex min-w-0 items-center gap-3 border-b border-line px-4 py-1.5">
                  <span className={`seg ${p.kind ? `seg-${p.kind}` : "seg-prior"} inline-block h-3.5 w-6 shrink-0 rounded-[3px]`} aria-hidden />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-semibold text-ink" title={p.name}>
                      {p.name}
                    </span>
                    <span className="truncate text-xs text-ink-2">{p.kind ? SEGMENT_LABEL[p.kind] : "단계 모름"}</span>
                  </span>
                  {p.status ? (
                    <span className={`flex max-w-[45%] shrink-0 items-center gap-1.5 text-xs font-semibold ${STATUS_TEXT[p.status]}`}>
                      <StatusIcon status={p.status} size={14} decorative />
                      <span className="truncate" title={p.reason || undefined}>
                        {STATUS_LABEL[p.status]}
                        {p.reason && p.reason !== STATUS_LABEL[p.status] ? ` · ${p.reason}` : ""}
                      </span>
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Frame>
  );
}

// ---- 경고만 ----

export function WarnPanel({ mode }: { mode: PanelMode }) {
  const { story, cursor, refTime, reduced, playing, seek } = useView();
  const warns = useMemo(() => warnSteps(story.steps), [story.steps]);
  const current = useMemo(() => stepIndexAt(warns, cursor), [warns, cursor]);
  return (
    <Frame id="warn" mode={mode} hint={warns.length > 0 ? `경고 ${warns.length.toLocaleString("ko-KR")}건. 누르면 그 시각으로 옮깁니다.` : undefined}>
      {warns.length === 0 ? (
        <p className="px-5 py-4 text-sm text-ink-3">이 구간에는 경고로 기록된 단계가 없습니다.</p>
      ) : (
        <div className={mode === "dock" ? "min-h-0 flex-1" : undefined}>
          <StepList steps={warns} currentIndex={current} refTime={refTime} smooth={!reduced && !playing} fill={mode === "dock"} label="경고 단계" onPick={seek} />
        </div>
      )}
    </Frame>
  );
}
