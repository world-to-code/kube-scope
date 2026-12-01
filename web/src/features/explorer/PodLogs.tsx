import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import type { PodLogs } from "../../api/types";
import { CopyTextButton } from "../../components/CopyTextButton";
import { ChevronRightIcon } from "../../components/icons";
import { filterLogs, LEVEL_LABEL, LOG_LEVELS, parseLogs, shortFields, type LogLevel, type LogLine } from "../../lib/logs";
import { useStoredFlag } from "../../lib/storage";
import { formatClock, formatFull, parseTime } from "../../lib/time";
import { useNarrow } from "../../lib/useNarrow";

type State = { at: "closed" } | { at: "loading" } | { at: "open"; data: PodLogs } | { at: "failed"; message: string };

const LINES = [100, 500, 2000] as const;
const FIELD = "h-8 max-w-full rounded-md border border-line-strong bg-surface px-2 text-sm text-ink";
const BUTTON = "inline-flex h-8 shrink-0 items-center rounded-md border border-line-strong bg-surface px-2.5 text-xs font-bold text-ink hover:bg-raised";
const LEVEL_TEXT: Record<LogLevel, string> = { error: "text-st-error", warn: "text-st-degraded", info: "text-st-pending", debug: "text-ink-3", unknown: "text-ink-3" };
const LEVEL_BAR: Record<LogLevel, string> = { error: "bg-st-error", warn: "bg-st-degraded", info: "bg-st-pending", debug: "bg-line-strong", unknown: "bg-line" };

/** 로그 한 건. JSON 은 펼치면 필드마다 나오고, 평문은 원문 그대로 다 나온다. */
const Row = memo(function Row({ line, plain, narrow }: { line: LogLine; plain: boolean; narrow: boolean }) {
  const [open, setOpen] = useState(false);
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
        <span className={`${body} break-words whitespace-pre-wrap text-ink`}>{line.raw || " "}</span>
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
        <div className="relative bg-raised py-2 pr-2 pl-6">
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

function LogLines({ data, container, wide }: { data: PodLogs; container: string; wide: boolean }) {
  const [query, setQuery] = useState("");
  const [hidden, setHidden] = useState<ReadonlySet<LogLevel>>(new Set());
  const [plain, setPlain] = useStoredFlag("kubescope.logs.plain", false);
  const lines = useMemo(() => parseLogs(data.text), [data.text]);
  const shown = useMemo(() => filterLogs(lines, query, hidden), [lines, query, hidden]);
  const counts = useMemo(() => {
    const m = new Map<LogLevel, number>();
    for (const l of lines) m.set(l.level, (m.get(l.level) ?? 0) + 1);
    return m;
  }, [lines]);
  const list = useRef<HTMLUListElement>(null);
  const [box, narrow] = useNarrow(640);
  // 최근 줄이 아래에 있다. 너비를 재고 나면 줄의 높이가 바뀌므로 그때도 다시 내린다.
  useEffect(() => {
    const down = () => {
      if (list.current) list.current.scrollTop = list.current.scrollHeight;
    };
    down();
    const id = requestAnimationFrame(down);
    return () => cancelAnimationFrame(id);
  }, [lines, narrow]);
  const toggle = (l: LogLevel) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (!next.delete(l)) next.add(l);
      return next;
    });

  if (lines.length === 0) return <p className="text-sm text-ink-3">(로그가 없습니다)</p>;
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
        <CopyTextButton text={shown.map((l) => l.raw).join("\n")} label="보이는 줄 복사" />
        <span role="status" className="tnum text-xs text-ink-3">
          {shown.length === lines.length ? `${lines.length}줄` : `${lines.length}줄 중 ${shown.length}줄`}
        </span>
      </div>
      <ul
        ref={list}
        tabIndex={0}
        aria-label={`${container} 로그`}
        className={`overflow-auto rounded-md border border-line bg-sunken font-mono text-xs leading-relaxed ${wide ? "min-h-[240px] flex-1" : "max-h-[460px]"}`}
      >
        {shown.length === 0 ? <li className="p-3 font-sans text-sm text-ink-3">조건에 맞는 줄이 없습니다.</li> : shown.map((l) => <Row key={l.id} line={l} plain={plain} narrow={narrow} />)}
      </ul>
    </div>
  );
}

/**
 * 지금 로그를 로그인한 사용자의 권한으로 읽는다. 자동으로 다시 읽지 않는다.
 * 로그는 이 컴포넌트에만 있다. 다른 Pod 에 다시 쓰지 않도록 key 를 준다. wide 면 남은 높이를 다 쓴다.
 */
export function PodLogsView({ pod, containers, wide = false }: { pod: { namespace: string; name: string; uid: string }; containers: readonly string[]; wide?: boolean }) {
  const [container, setContainer] = useState(containers[0] ?? "");
  const [previous, setPrevious] = useState(false);
  const [lines, setLines] = useState<number>(500);
  const [state, setState] = useState<State>({ at: "closed" });
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const close = () => {
    request.current?.abort();
    setState({ at: "closed" });
  };
  const open = async () => {
    request.current?.abort();
    const mine = new AbortController();
    request.current = mine;
    setState({ at: "loading" });
    let next: State;
    try {
      next = { at: "open", data: await api.podLogs({ namespace: pod.namespace, name: pod.name, uid: pod.uid, container, previous, lines }, mine.signal) };
    } catch (err) {
      next = { at: "failed", message: err instanceof ApiError ? err.message : "로그를 읽지 못했습니다." };
    }
    if (!mine.signal.aborted) setState(next); // 닫거나 조건을 바꾼 뒤에 온 로그는 버린다
  };

  const readAt = state.at === "open" ? parseTime(state.data.readAt) : null;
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
        {state.at === "open" ? (
          <button type="button" onClick={close} className={BUTTON}>
            숨기기
          </button>
        ) : null}
        {readAt === null ? null : <span className="text-xs text-ink-3">{formatClock(readAt)}에 읽음</span>}
      </div>
      {state.at === "failed" ? (
        <p role="alert" className="text-sm text-st-error">
          {state.message}
        </p>
      ) : null}
      {state.at === "open" ? (
        <>
          {state.data.truncated ? <p className="text-sm text-ink-2">로그가 1MiB를 넘어 최근 줄 일부가 빠졌습니다. 줄 수를 줄여 보세요.</p> : null}
          <LogLines data={state.data} container={container} wide={wide} />
        </>
      ) : null}
    </div>
  );
}
