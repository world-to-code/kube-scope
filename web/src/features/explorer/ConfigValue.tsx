import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import type { ConfigValue } from "../../api/types";
import { ConfigEdit } from "./ConfigEdit";
import { formatClock, parseTime } from "../../lib/time";

type State = { at: "closed" } | { at: "loading" } | { at: "open"; data: ConfigValue } | { at: "failed"; message: string };

/**
 * 누를 때마다 지금 값을 로그인한 사용자의 권한으로 읽는다.
 * 값은 이 컴포넌트에만 있고 숨기거나 화면을 떠나면 사라진다. 다른 키나 리소스에는 다시 쓰지 않도록 key 를 준다.
 */
export function ConfigValueView({ namespace, name, dataKey }: { namespace: string; name: string; dataKey: string }) {
  const [state, setState] = useState<State>({ at: "closed" });
  const [editing, setEditing] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const open = async () => {
    setEditing(false);
    const mine = new AbortController();
    request.current = mine;
    setState({ at: "loading" });
    let next: State;
    try {
      next = { at: "open", data: await api.configValue({ namespace, name, key: dataKey }, mine.signal) };
    } catch (err) {
      next = { at: "failed", message: err instanceof ApiError ? err.message : "값을 읽지 못했습니다." };
    }
    if (!mine.signal.aborted) setState(next); // 닫은 뒤에 온 값은 버린다
  };
  const close = () => {
    request.current?.abort();
    setEditing(false);
    setState({ at: "closed" });
  };

  const readAt = state.at === "open" ? parseTime(state.data.readAt) : null;
  return (
    <div className="mt-1">
      <button
        type="button"
        onClick={() => (state.at === "open" || state.at === "loading" ? close() : void open())}
        aria-expanded={state.at === "open"}
        aria-label={`${dataKey} ${state.at === "open" ? "값 숨기기" : state.at === "loading" ? "읽기 취소" : "지금 값 보기"}`}
        className="inline-flex h-8 items-center rounded-md border border-line-strong bg-surface px-2.5 text-xs font-bold text-ink hover:bg-raised"
      >
        {state.at === "open" ? "숨기기" : state.at === "loading" ? "읽는 중, 취소" : "지금 값 보기"}
      </button>
      {state.at === "failed" ? (
        <p role="alert" className="mt-1.5 text-sm text-st-error">
          {state.message}
        </p>
      ) : null}
      {state.at === "open" ? (
        <>
          <p className="mt-1.5 text-xs text-ink-3">
            {readAt === null ? "" : `${formatClock(readAt)}에 읽은 값`}
            {state.data.binary ? " (바이너리, base64)" : ""}
          </p>
          {editing ? <ConfigEdit namespace={namespace} name={name} dataKey={dataKey} data={state.data} onClose={close} /> : null}
          {editing || state.data.binary || name === "kube-root-ca.crt" ? null : state.data.value.includes("\r") ? (
            // 입력란은 CRLF 를 LF 로 바꾼다. 고치지 않은 줄까지 바뀌므로 막는다.
            <p className="mt-1 text-xs text-ink-3">줄바꿈에 CR이 들어 있어 여기서 고칠 수 없습니다.</p>
          ) : (
            <button type="button" aria-label={`${dataKey} 값 수정`} onClick={() => setEditing(true)} className="mt-1 inline-flex h-8 items-center rounded-md border border-line-strong bg-surface px-2.5 text-xs font-bold text-ink hover:bg-raised">
              수정
            </button>
          )}
          {editing ? null : <pre tabIndex={0} aria-label={`${dataKey} 값`} className="mt-1 max-h-[320px] overflow-auto rounded-md border border-line bg-sunken p-2.5 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-ink">
            {state.data.value || "(빈 값)"}
          </pre>}
        </>
      ) : null}
    </div>
  );
}
