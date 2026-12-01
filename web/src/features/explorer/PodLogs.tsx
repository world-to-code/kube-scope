import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import type { PodLogs } from "../../api/types";
import { formatClock, parseTime } from "../../lib/time";

type State = { at: "closed" } | { at: "loading" } | { at: "open"; data: PodLogs } | { at: "failed"; message: string };

const LINES = [100, 500, 2000] as const;
const FIELD = "h-8 max-w-full rounded-md border border-line-strong bg-surface px-2 text-sm text-ink";
const BUTTON = "inline-flex h-8 items-center rounded-md border border-line-strong bg-surface px-2.5 text-xs font-bold text-ink hover:bg-raised";

/**
 * 누를 때마다 지금 로그를 로그인한 사용자의 권한으로 읽는다. 자동으로 다시 읽지 않는다.
 * 로그는 이 컴포넌트에만 있다. 다른 Pod 에 다시 쓰지 않도록 key 를 준다.
 */
export function PodLogsView({ pod, containers }: { pod: { namespace: string; name: string; uid: string }; containers: readonly string[] }) {
  const [container, setContainer] = useState(containers[0] ?? "");
  const [previous, setPrevious] = useState(false);
  const [lines, setLines] = useState<number>(500);
  const [state, setState] = useState<State>({ at: "closed" });
  const request = useRef<AbortController | null>(null);
  const output = useRef<HTMLPreElement>(null);
  useEffect(() => () => request.current?.abort(), []);
  // 최근 줄이 아래에 있다.
  useEffect(() => {
    if (state.at === "open" && output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [state]);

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
    <div className="flex flex-col gap-2">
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
      </div>
      <div className="flex flex-wrap items-center gap-2">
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
          <pre ref={output} tabIndex={0} aria-label={`${container} 로그`} className="max-h-[420px] overflow-auto rounded-md border border-line bg-sunken p-2.5 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-ink">
            {state.data.text || "(로그가 없습니다)"}
          </pre>
        </>
      ) : null}
    </div>
  );
}
