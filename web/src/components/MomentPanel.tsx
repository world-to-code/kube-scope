import { memo, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { errorMessage } from "../lib/errors";
import { eventName, reasonLine } from "../lib/feedText";
import { namespaceLabel } from "../lib/kinds";
import { momentSteps, nextStep, prevStep, type Moment, type MomentType } from "../lib/moments";
import { carrySearch, useUrlState, type UrlPatch } from "../lib/params";
import { STATUS_LABEL } from "../lib/status";
import { formatElapsed } from "../lib/replay";
import { formatClock, toIso } from "../lib/time";
import { useStoredFlag } from "../lib/storage";
import { useMoments } from "../lib/useMoments";
import { ChevronRightIcon, CloseIcon, PauseIcon, PlayIcon, StepBackIcon, StepForwardIcon, WarnIcon } from "./icons";
import { KindBadge } from "./KindBadge";
import { StatusIcon } from "./StatusIcon";
import { STATUS_TEXT } from "./statusClasses";

const SPEEDS = [
  { label: "느리게", ms: 3000 },
  { label: "보통", ms: 1500 },
  { label: "빠르게", ms: 700 },
] as const;

const TYPE_LABEL: Record<MomentType, string> = { warn: "경고", bad: "나빠짐", recovered: "회복", other: "변화" };
const CHANGE_LABEL = { Created: "생성", Updated: "변경", Deleted: "삭제" } as const;

/** 무슨 일인지 우리말로, 쿠버네티스가 적은 원문은 따로. */
function describe(m: Moment): { text: string; raw: string } {
  if (m.event) {
    const times = m.event.count > 1 ? ` ${m.event.count}번` : "";
    const name = eventName(m.event);
    return { text: `${name ?? m.event.reason}${times}`, raw: m.event.message };
  }
  const c = m.change;
  if (!c) return { text: "", raw: "" };
  const raw = c.reason ? reasonLine(c.reason) : "";
  if (c.change === "Deleted") return { text: "삭제됨", raw: "" };
  if (c.prevStatus === null || c.prevStatus === c.status) return { text: `${CHANGE_LABEL[c.change]}: ${STATUS_LABEL[c.status]}`, raw };
  return { text: `${STATUS_LABEL[c.prevStatus]} → ${STATUS_LABEL[c.status]}`, raw };
}

const iconBtn = "inline-flex h-8 w-8 items-center justify-center rounded-md border border-line-strong text-ink hover:bg-raised disabled:opacity-50 disabled:hover:bg-transparent";

const Row = memo(function Row({ m, current, future, refTime, onPick }: { m: Moment; current: boolean; future: boolean; refTime: number; onPick: (m: Moment) => void }) {
  const tone = m.type === "warn" ? "text-st-degraded" : m.change ? STATUS_TEXT[m.change.status] : "text-ink-2";
  const what = describe(m);
  return (
    <li>
      <button
        type="button"
        onClick={() => onPick(m)}
        aria-current={current ? "step" : undefined}
        title={what.raw ? `${what.text}: ${what.raw}` : what.text}
        className={`grid w-full grid-cols-[var(--time-col)_minmax(0,1fr)] sm:grid-cols-[var(--time-col)_minmax(0,1fr)_minmax(0,1.7fr)] items-center gap-3 border-l-4 px-3 py-1 text-left text-sm focus-visible:outline-offset-[-2px] ${
          current ? "border-l-past bg-raised" : "border-l-transparent hover:bg-raised"
        } ${future ? "opacity-60" : ""}`}
      >
        <span className="tnum font-semibold whitespace-nowrap text-ink">{formatClock(m.ts, refTime)}</span>
        <span className="flex min-w-0 items-center gap-2">
          <span className={`shrink-0 ${tone}`} title={TYPE_LABEL[m.type]}>
            {m.type === "warn" || !m.change ? <WarnIcon width={14} height={14} /> : <StatusIcon status={m.change.status} size={14} decorative />}
            <span className="sr-only">{TYPE_LABEL[m.type]}</span>
          </span>
          <KindBadge kind={m.resource.kind} />
          <span className="truncate font-semibold text-ink">{m.resource.name}</span>
          <span className="shrink truncate text-xs text-ink-3">{namespaceLabel(m.resource.namespace)}</span>
        </span>
        <span className="truncate max-sm:col-span-2">
          <span className={`font-semibold ${m.type === "other" ? "text-ink-2" : tone}`}>{what.text}</span>
          {what.raw ? <span className="ml-2 text-ink-3">{what.raw}</span> : null}
        </span>
      </button>
    </li>
  );
});

/** 시간 막대 아래: 고른 시점 무렵(또는 고른 구간)에 일어난 일과, 구간 재생. */
export function MomentPanel({ now, cursor, onSeek }: { now: number; cursor: number | null; onSeek: (t: number, patch?: UrlPatch) => void }) {
  const [url, update] = useUrlState();
  const { span, query, moments, truncated, all, setAll } = useMoments();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [listOpen, setListOpen] = useStoredFlag("kubescope.moments.expanded", false);
  const listRef = useRef<HTMLUListElement>(null);

  const clip = url.clip;
  const steps = span ? momentSteps(moments, span) : [];
  const here = cursor ?? span?.to ?? 0;
  const next = nextStep(steps, here);
  const prev = prevStep(steps, here);
  const delay = SPEEDS[speed]?.ms ?? 1500;
  const running = playing && clip !== null && next !== null;

  useEffect(() => {
    if (!running || next === null) return;
    const id = window.setTimeout(() => onSeek(next), delay);
    return () => window.clearTimeout(id);
  }, [running, next, delay, onSeek]);

  // 지금 커서까지 일어난 마지막 일
  let currentStep: number | null = null;
  for (const m of moments) if (m.step <= here) currentStep = m.step;
  useEffect(() => {
    const el = listRef.current?.querySelector('[aria-current="step"]');
    el?.scrollIntoView?.({ block: "nearest" });
  }, [currentStep]);

  if (!span) return null;

  const toggle = () => {
    if (running) {
      setPlaying(false);
      return;
    }
    if (next === null && clip) onSeek(clip.from); // 끝까지 본 뒤에는 처음부터
    setPlaying(true);
  };
  const seek = (t: number | null) => {
    setPlaying(false);
    if (t !== null) onSeek(t);
  };
  const pick = (m: Moment) => {
    setPlaying(false);
    if (pathname === "/explore") {
      onSeek(m.step, { uid: m.resource.uid }); // URL 은 한 번에 고친다 (연달아 고치면 앞의 것이 사라진다)
    } else {
      void navigate({ pathname: "/explore", search: carrySearch(url, { at: toIso(m.step), uid: m.resource.uid }) });
    }
  };

  const counts = { warn: 0, bad: 0, recovered: 0 };
  for (const m of moments) if (m.type !== "other") counts[m.type] += 1;

  return (
    <section className="mt-2 border-t border-line pt-2" aria-label={clip ? "고른 구간에서 일어난 일" : "이 무렵 일어난 일"}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <button
          type="button"
          onClick={() => setListOpen(!listOpen)}
          aria-expanded={listOpen}
          title={listOpen ? "목록 접기" : "목록 펼치기"}
          className="-ml-1 inline-flex items-center gap-1 rounded-md px-1 text-base font-bold text-ink hover:bg-raised"
        >
          <ChevronRightIcon width={15} height={15} className={`shrink-0 transition-transform ${listOpen ? "rotate-90" : ""}`} />
          {clip ? "고른 구간" : "이 무렵 일어난 일"}
        </button>
        <span className="tnum text-sm text-ink-2">
          {formatClock(span.from, now)} ~ {formatClock(Math.min(span.to, now), now)}
          {clip ? ` (${formatElapsed(clip.to - clip.from)})` : ""}
        </span>
        {query.data ? (
          <span className="text-sm font-semibold text-ink-2">
            경고 {counts.warn}건, 나빠짐 {counts.bad}건, 회복 {counts.recovered}건
          </span>
        ) : null}
        {listOpen ? (
          <label className="inline-flex items-center gap-1.5 text-sm text-ink-2">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            생성·삭제도 보기
          </label>
        ) : null}
        {clip ? (
          <div className="ml-auto flex flex-wrap items-center gap-2" role="group" aria-label="구간 재생">
            <button type="button" className={iconBtn} disabled={prev === null} onClick={() => seek(prev)} aria-label="이전 일" title="이전 일">
              <StepBackIcon width={15} height={15} />
            </button>
            <button type="button" onClick={toggle} disabled={steps.length === 0} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-bold text-primary-ink hover:opacity-90 disabled:opacity-50">
              {running ? <PauseIcon width={14} height={14} /> : <PlayIcon width={14} height={14} />}
              {running ? "멈춤" : "구간 재생"}
            </button>
            <button type="button" className={iconBtn} disabled={next === null} onClick={() => seek(next)} aria-label="다음 일" title="다음 일">
              <StepForwardIcon width={15} height={15} />
            </button>
            <select aria-label="재생 속도" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} className="h-8 rounded-md border border-line-strong bg-surface px-2 text-sm font-semibold text-ink">
              {SPEEDS.map((s, i) => (
                <option key={s.label} value={i}>
                  {s.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                setPlaying(false);
                update({ clip: null }, { replace: true });
              }}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-line-strong px-2.5 text-sm font-semibold text-ink hover:bg-raised"
            >
              <CloseIcon width={13} height={13} />
              구간 해제
            </button>
          </div>
        ) : null}
      </div>
      {!listOpen ? null : truncated ? <p className="mt-1 text-sm text-st-degraded">일어난 일이 많아 구간 끝에서 가까운 것만 보여 줍니다. 구간을 좁히면 전부 볼 수 있습니다.</p> : null}
      {!listOpen ? null : query.isError && !query.data ? (
        <p className="py-2 text-sm text-st-error">불러오지 못했습니다: {errorMessage(query.error)}</p>
      ) : !query.data ? (
        <div className="skeleton mt-2 h-16" aria-hidden />
      ) : moments.length === 0 ? (
        <p className="py-2 text-sm text-ink-2">{clip ? "이 구간에는" : "이 무렵에는"} 경고도, 나빠지거나 회복한 리소스도 없습니다.</p>
      ) : (
        <ul ref={listRef} className="mt-1.5 max-h-40 overflow-y-auto">
          {moments.map((m) => (
            <Row key={m.key} m={m} current={m.step === currentStep} future={m.step > here} refTime={now} onPick={pick} />
          ))}
        </ul>
      )}
    </section>
  );
}
