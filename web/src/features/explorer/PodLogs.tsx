import { IdleNote } from "../../components/States";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import type { FollowEnd } from "../../api/types";
import { CopyTextButton } from "../../components/CopyTextButton";
import { ChevronRightIcon } from "../../components/icons";
import { causeOf, filterLogs, groupLogs, LEVEL_LABEL, LOG_LEVELS, LogTail, parseLogs, shortFields, type LogLevel, type LogLine } from "../../lib/logs";
import { useStoredFlag } from "../../lib/storage";
import { formatClock, formatFull, parseTime } from "../../lib/time";
import { useNarrow } from "../../lib/useNarrow";

/** following: 새 줄을 받는 중. read 는 읽을 때마다 다르다. note 는 이어보기가 멈춘 이유다. */
type Opened = { at: "open"; read: number; lines: readonly LogLine[]; truncated: boolean; readAt: string | null; following: boolean; note: string | null };
type State = { at: "closed" } | { at: "loading" } | Opened | { at: "failed"; message: string };

/** 이어보기에서 화면에 남기는 줄과, 화면을 고치는 간격(ms). */
const FOLLOW_KEEP = 2000;
const FOLLOW_PAINT = 250;
const DENIED = "로그인 상태나 권한이 바뀌어 이어보기를 멈추고 로그를 지웠습니다.";
const END_NOTE: Record<Exclude<FollowEnd, "denied">, string> = {
  ended: "로그가 끝났습니다. 컨테이너가 끝났거나 다시 시작했을 수 있습니다.",
  gone: "Pod가 없어졌거나 다시 만들어져 멈췄습니다.",
  logs_unavailable: "이 컨테이너에는 읽을 로그가 없습니다.",
  unavailable: "권한을 다시 확인하지 못했거나 로그를 더 읽지 못해 멈췄습니다.",
  timeout: "이어보기는 한 번에 10분까지입니다. 더 보려면 다시 시작하세요.",
  limit: "한 번에 받을 수 있는 양을 넘어 멈췄습니다. 더 보려면 다시 시작하세요.",
  shutdown: "서버가 다시 시작되어 멈췄습니다. 잠시 뒤 다시 시작하세요.",
  lost: "연결이 끊겼습니다. 더 보려면 다시 시작하세요.",
};

const LINES = [100, 500, 2000] as const;
const FIELD = "h-8 max-w-full rounded-md border border-line-strong bg-surface px-2 text-sm text-ink";
const BUTTON = "inline-flex h-8 shrink-0 items-center rounded-md border border-line-strong bg-surface px-2.5 text-xs font-bold text-ink hover:bg-raised";
const LEVEL_TEXT: Record<LogLevel, string> = { error: "text-st-error", warn: "text-st-degraded", info: "text-st-pending", debug: "text-ink-3", unknown: "text-ink-3" };
const LEVEL_BAR: Record<LogLevel, string> = { error: "bg-st-error", warn: "bg-st-degraded", info: "bg-st-pending", debug: "bg-line-strong", unknown: "bg-line" };

/** 이보다 많이 이어지면 접어 둔다. */
const FOLD = 3;

/**
 * 로그 한 건. JSON 은 펼치면 필드마다 나오고, 평문은 원문 그대로 나온다.
 * more 는 이어지는 줄이다. 배열이 아니라 글이라서 이어보는 동안 바뀌지 않은 건을 다시 그리지 않는다.
 */
const Row = memo(function Row({ line, more, cause, plain, narrow, unfold }: { line: LogLine; more: string | null; cause: string | null; plain: boolean; narrow: boolean; unfold: boolean }) {
  const [open, setOpen] = useState(false);
  const count = more === null ? 0 : more.split("\n").length;
  const folds = count > FOLD && !unfold;
  const json = line.json && !plain;
  const stamp = line.time === null ? null : (
    <span className="tnum shrink-0 text-ink-3" title={formatFull(line.time)}>
      {formatClock(line.time)}
    </span>
  );
  const level = (
    <span className={`w-11 shrink-0 font-bold ${LEVEL_TEXT[line.level]}`}>{line.level === "unknown" ? "" : LEVEL_LABEL[line.level]}</span>
  );
  const bar = <span className={`absolute inset-y-0.5 left-0 w-[3px] rounded-full ${LEVEL_BAR[line.level]}`} aria-hidden />;
  // 좁으면 시각과 레벨을 윗줄에 둬서, 내용이 전체 너비를 쓰게 한다.
  const layout = `relative flex w-full gap-x-2.5 py-1 pr-2 pl-3 text-left ${narrow ? "flex-wrap items-center" : "items-baseline"}`;
  const body = narrow ? "w-full min-w-0" : "min-w-0 flex-1";
  if (!json) {
    return (
      <li className={`${layout} border-b border-line`}>
        {bar}
        {stamp}
        {level}
        <div className={`${body} break-words whitespace-pre-wrap text-ink`}>
          {line.raw || " "}
          {more === null ? null : !folds || open ? <div className="text-ink-2">{more}</div> : cause === null ? null : <div className="text-ink-2">{cause}</div>}
          {folds ? (
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="mt-0.5 inline-flex items-center gap-1 font-sans font-bold text-accent hover:underline">
              <ChevronRightIcon width={11} height={11} className={open ? "rotate-90" : ""} />
              {open ? "접기" : `이어지는 ${count}줄 보기`}
            </button>
          ) : null}
        </div>
      </li>
    );
  }
  return (
    <li className="border-b border-line">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`${layout} hover:bg-raised focus-visible:outline-offset-[-2px]`}>
        {bar}
        {stamp}
        {level}
        <span className={`${body} flex items-baseline gap-2`}>
          <ChevronRightIcon width={11} height={11} className={`shrink-0 self-center text-ink-3 ${open ? "rotate-90" : ""}`} />
          <span className="min-w-0 break-words text-ink">
            {line.message}
            {open ? null : shortFields(line).map((f) => (
              <span key={f.key} className="ml-2.5 text-ink-3">
                {f.key}=<span className="text-ink-2">{f.value}</span>
              </span>
            ))}
          </span>
        </span>
      </button>
      {open ? (
        <div className="unfold relative bg-raised py-2 pr-2 pl-6">
          <dl className={narrow ? "flex flex-col" : "grid grid-cols-[minmax(90px,auto)_minmax(0,1fr)] gap-x-4 gap-y-1"}>
            {line.fields.map((f) => (
              <div key={f.key} className={narrow ? "mb-1.5" : "contents"}>
                <dt className="break-all text-ink-3">{f.key}</dt>
                <dd className="break-words whitespace-pre-wrap text-ink">{f.value || "(빈 값)"}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-2">
            <CopyTextButton text={line.raw} label="원문 복사" />
          </div>
        </div>
      ) : null}
    </li>
  );
});

function LogLines({ lines, read, following, container, wide }: { lines: readonly LogLine[]; read: number; following: boolean; container: string; wide: boolean }) {
  const [query, setQuery] = useState("");
  const [hidden, setHidden] = useState<ReadonlySet<LogLevel>>(new Set());
  const [plain, setPlain] = useStoredFlag("kubescope.logs.plain", false);
  // 원문은 묶지 않고 줄마다 보여 준다.
  const entries = useMemo(() => (plain ? lines.map((head) => ({ head, rest: [] })) : groupLogs(lines)), [lines, plain]);
  const shown = useMemo(() => filterLogs(entries, query, hidden), [entries, query, hidden]);
  const shownLines = useMemo(() => shown.flatMap((e) => [e.head, ...e.rest]), [shown]);
  const counts = useMemo(() => {
    const m = new Map<LogLevel, number>();
    for (const { head } of entries) m.set(head.level, (m.get(head.level) ?? 0) + 1);
    return m;
  }, [entries]);
  const list = useRef<HTMLUListElement>(null);
  const [box, narrow] = useNarrow(640);
  const bottom = useRef(true); // 위쪽을 읽는 중이면 새 줄이 와도 움직이지 않는다
  useEffect(() => {
    bottom.current = true;
  }, [read]);
  // 최근 줄이 아래에 있다. 너비를 재고 나면 줄의 높이가 바뀌므로 그때도 다시 내린다.
  useEffect(() => {
    const down = () => {
      if (list.current && bottom.current) list.current.scrollTop = list.current.scrollHeight;
    };
    down();
    const id = requestAnimationFrame(down);
    return () => cancelAnimationFrame(id);
  }, [lines, narrow, read]);
  const toggle = (l: LogLevel) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (!next.delete(l)) next.add(l);
      return next;
    });

  if (lines.length === 0) return <p className="text-sm text-ink-3">{following ? "새 로그를 기다리는 중입니다." : "(로그가 없습니다)"}</p>;
  return (
    <div ref={box} className={`flex flex-col gap-2 ${wide ? "min-h-0 flex-1" : ""}`}>
      <div className="flex flex-wrap items-center gap-2">
        <input type="search" aria-label="로그에서 찾기" placeholder="로그에서 찾기" value={query} onChange={(e) => setQuery(e.target.value)} className={`${FIELD} ${narrow ? "w-full" : "w-72"}`} />
        {LOG_LEVELS.filter((l) => counts.has(l)).map((l) => (
          <button
            key={l}
            type="button"
            aria-pressed={!hidden.has(l)}
            onClick={() => toggle(l)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-bold ${hidden.has(l) ? "border-line text-ink-3 line-through opacity-70" : `border-line-strong bg-surface ${LEVEL_TEXT[l]}`}`}
          >
            {LEVEL_LABEL[l]} <span className="tnum">{counts.get(l)}</span>
          </button>
        ))}
        <label className="inline-flex h-8 items-center gap-1.5 text-sm text-ink-2">
          <input type="checkbox" checked={plain} onChange={(e) => setPlain(e.target.checked)} />
          원문
        </label>
        <CopyTextButton text={shownLines.map((l) => l.raw).join("\n")} label="보이는 줄 복사" />
        <span role="status" aria-live={following ? "off" : "polite"} className="tnum text-xs text-ink-3">
          {shownLines.length === lines.length ? `${lines.length}줄` : `${lines.length}줄 중 ${shownLines.length}줄`}
        </span>
      </div>
      <ul
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          bottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        tabIndex={0}
        aria-label={`${container} 로그`}
        className={`overflow-auto rounded-md border border-line bg-sunken font-mono text-xs leading-relaxed ${wide ? "min-h-[240px] flex-1" : "max-h-[460px]"}`}
      >
        {shown.length === 0 ? <li className="p-3 font-sans text-sm text-ink-3">조건에 맞는 줄이 없습니다.</li> : shown.map((e) => (
          <Row
            key={e.head.id}
            line={e.head}
            more={e.rest.length === 0 ? null : e.rest.map((l) => l.raw).join("\n")}
            cause={causeOf(e)}
            plain={plain}
            narrow={narrow}
            unfold={query.trim() !== ""} // 찾은 말이 접힌 곳에 있을 수 있다
          />
        ))}
      </ul>
    </div>
  );
}

/**
 * 지금 로그를 로그인한 사용자의 권한으로 읽는다. 이어보기를 눌렀을 때만 새 줄을 계속 받고, 끊겨도 저절로 다시 시작하지 않는다.
 * 로그는 이 컴포넌트에만 있다. 다른 Pod 에 다시 쓰지 않도록 key 를 준다. wide 면 남은 높이를 다 쓴다.
 */
/** 재시작 경계 줄: 지금 로그가 마지막 재시작 뒤부터임을, 재시작 전 로그면 그것이 앞 컨테이너의 끝임을 알린다. */
function RestartBoundary({ previous, restarts, onPrevious }: { previous: boolean; restarts: number; onPrevious: () => void }) {
  return (
    <div role="note" aria-label="재시작 경계" className="flex items-center gap-3 text-xs text-ink-3">
      <span aria-hidden className="h-px flex-1 bg-line-strong" />
      <span className="flex items-center gap-2">
        {previous ? (
          "재시작 전 컨테이너의 마지막 로그입니다"
        ) : (
          <>
            <span>{`마지막 재시작 뒤의 로그입니다 · 재시작 ${restarts}번`}</span>
            <button type="button" onClick={onPrevious} className="font-semibold text-link hover:underline">
              재시작 전 로그 보기
            </button>
          </>
        )}
      </span>
      <span aria-hidden className="h-px flex-1 bg-line-strong" />
    </div>
  );
}

export function PodLogsView({ pod, containers, wide = false, restarts = 0 }: { pod: { namespace: string; name: string; uid: string }; containers: readonly string[]; wide?: boolean; restarts?: number }) {
  const [container, setContainer] = useState(containers[0] ?? "");
  const [previous, setPrevious] = useState(false);
  const [lines, setLines] = useState<number>(500);
  const [state, setState] = useState<State>({ at: "closed" });
  const request = useRef<AbortController | null>(null);
  const reads = useRef(0);
  useEffect(() => () => request.current?.abort(), []);

  const close = () => {
    request.current?.abort();
    setState({ at: "closed" });
  };
  const open = async (prev: boolean = previous) => {
    request.current?.abort();
    const mine = new AbortController();
    request.current = mine;
    setState({ at: "loading" });
    const read = ++reads.current;
    let next: State;
    try {
      const { text, truncated, readAt } = await api.podLogs({ namespace: pod.namespace, name: pod.name, uid: pod.uid, container, previous: prev, lines }, mine.signal);
      next = { at: "open", read, lines: parseLogs(text), truncated, readAt, following: false, note: null };
    } catch (err) {
      next = { at: "failed", message: err instanceof ApiError ? err.message : "로그를 읽지 못했습니다." };
    }
    if (!mine.signal.aborted) setState(next); // 닫거나 조건을 바꾼 뒤에 온 로그는 버린다
  };
  const follow = async () => {
    request.current?.abort();
    const mine = new AbortController();
    request.current = mine;
    const tail = new LogTail(FOLLOW_KEEP);
    const opened: Opened = { at: "open", read: ++reads.current, lines: [], truncated: false, readAt: null, following: true, note: null };
    setState(opened);
    // 줄마다 그리면 로그가 많을 때 화면이 멈춘다.
    let timer: ReturnType<typeof setTimeout> | undefined;
    mine.signal.addEventListener("abort", () => clearTimeout(timer));
    const paint = () => {
      timer = undefined;
      setState({ ...opened, lines: tail.current() });
    };
    let next: State;
    try {
      const end = await api.followLogs(
        { namespace: pod.namespace, name: pod.name, uid: pod.uid, container, lines },
        (text) => {
          if (mine.signal.aborted) return;
          tail.add(text);
          timer ??= setTimeout(paint, FOLLOW_PAINT);
        },
        mine.signal,
      );
      tail.end();
      next = end === "denied" ? { at: "failed", message: DENIED } : { ...opened, lines: tail.current(), following: false, note: END_NOTE[end] };
    } catch (err) {
      next = { at: "failed", message: err instanceof ApiError ? err.message : "로그를 읽지 못했습니다." };
    }
    if (mine.signal.aborted) return;
    clearTimeout(timer);
    setState(next);
  };
  /** 받은 로그는 남기고 멈춘다. */
  const pause = () => {
    request.current?.abort();
    setState((s) => (s.at === "open" ? { ...s, following: false, note: "이어보기를 멈췄습니다." } : s));
  };

  const readAt = state.at === "open" && state.readAt !== null ? parseTime(state.readAt) : null;
  const following = state.at === "open" && state.following;
  return (
    <div className={`flex flex-col gap-2 ${wide ? "min-h-0 flex-1" : ""}`}>
      {/* 조건을 바꾸면 지운다: 화면의 로그가 고른 조건의 것이 아닐 수 있다. */}
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="컨테이너" value={container} onChange={(e) => { close(); setContainer(e.target.value); }} className={FIELD}>
          {containers.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select aria-label="줄 수" value={lines} onChange={(e) => { close(); setLines(Number(e.target.value)); }} className={FIELD}>
          {LINES.map((n) => (
            <option key={n} value={n}>
              최근 {n}줄
            </option>
          ))}
        </select>
        <label className="inline-flex h-8 items-center gap-1.5 text-sm text-ink-2">
          <input type="checkbox" checked={previous} onChange={(e) => { close(); setPrevious(e.target.checked); }} />
          재시작 전 로그
        </label>
        {state.at === "loading" ? (
          <button type="button" onClick={close} className={BUTTON}>
            읽는 중, 취소
          </button>
        ) : (
          <button type="button" onClick={() => void open()} className={BUTTON}>
            {state.at === "open" ? "새로 읽기" : "로그 보기"}
          </button>
        )}
        {following ? (
          <button type="button" onClick={pause} className={BUTTON}>
            멈추기
          </button>
        ) : previous || state.at === "loading" ? null : (
          <button type="button" onClick={() => void follow()} className={BUTTON}>
            이어보기
          </button>
        )}
        {state.at === "open" ? (
          <button type="button" onClick={close} className={BUTTON}>
            숨기기
          </button>
        ) : null}
        {readAt === null ? null : <span className="text-xs text-ink-3">{formatClock(readAt)}에 읽음</span>}
        {following ? (
          <span className="inline-flex items-center gap-1.5 text-xs font-bold text-st-healthy">
            <span className="size-2 rounded-full bg-st-healthy" aria-hidden />새 로그를 받는 중
          </span>
        ) : null}
      </div>
      {state.at === "closed" ? (
        <IdleNote title="로그는 누를 때 읽습니다">
          "로그 보기"는 지금 컨테이너의 최근 {lines}줄을 내 권한으로 한 번 읽고, "이어보기"는 새 줄을 10분까지 계속 받습니다.
        </IdleNote>
      ) : null}
      {state.at === "failed" ? (
        <p role="alert" className="text-sm text-st-error">
          {state.message}
        </p>
      ) : null}
      {state.at === "open" ? (
        <>
          {state.truncated ? <p className="text-sm text-ink-2">로그가 1MiB를 넘어 최근 줄 일부가 빠졌습니다. 줄 수를 줄여 보세요.</p> : null}
          {state.note === null ? null : <p className="text-sm text-ink-2">{state.note}</p>}
          {restarts > 0 ? (
            <RestartBoundary
              previous={previous}
              restarts={restarts}
              onPrevious={() => {
                setPrevious(true);
                void open(true);
              }}
            />
          ) : null}
          <LogLines lines={state.lines} read={state.read} following={state.following} container={container} wide={wide} />
        </>
      ) : null}
    </div>
  );
}
