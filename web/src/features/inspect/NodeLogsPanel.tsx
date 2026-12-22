import { useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import type { NodeLogResult } from "../../api/types";

const SERVICES = ["kubelet", "containerd", "crio"] as const;
const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:opacity-50";

type State = { at: "idle" } | { at: "reading" } | { at: "read"; result: NodeLogResult } | { at: "failed"; message: string };

/** 노드의 kubelet, 컨테이너 런타임 로그를 노드에 들어가지 않고 읽는다 (쿠버네티스의 노드 로그 조회). */
export function NodeLogsPanel({ name, onClose }: { name: string; onClose: () => void }) {
  const [service, setService] = useState<(typeof SERVICES)[number]>("kubelet");
  const [state, setState] = useState<State>({ at: "idle" });
  const request = useRef<AbortController | null>(null);

  const read = async () => {
    request.current?.abort();
    const mine = new AbortController();
    request.current = mine;
    setState({ at: "reading" });
    try {
      const result = await api.nodeLogs({ name, service, lines: 500 }, mine.signal);
      if (!mine.signal.aborted) setState({ at: "read", result });
    } catch (e) {
      if (!mine.signal.aborted) setState({ at: "failed", message: e instanceof ApiError ? e.message : "읽지 못했습니다." });
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 font-semibold text-ink-2">
          서비스
          <select value={service} onChange={(e) => setService(e.target.value as (typeof SERVICES)[number])} className="h-9 rounded-md border border-line-strong bg-surface px-2 font-normal text-ink">
            {SERVICES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <button type="button" disabled={state.at === "reading"} onClick={() => void read()} className={BUTTON}>
          {state.at === "reading" ? "읽는 중" : "마지막 500줄 읽기"}
        </button>
        <button type="button" onClick={onClose} className={BUTTON}>
          닫기
        </button>
      </div>
      {state.at === "failed" ? (
        <p role="alert" className="font-semibold break-words text-st-error">
          {state.message}
        </p>
      ) : state.at === "read" ? (
        <>
          {state.result.truncated ? <p className="text-ink-2">1MiB 까지만 보입니다.</p> : null}
          <pre aria-label={`${name} ${service} 로그`} className="max-h-96 overflow-auto rounded-md bg-sunken p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-ink">
            {state.result.text || "로그가 없습니다."}
          </pre>
        </>
      ) : null}
    </div>
  );
}
