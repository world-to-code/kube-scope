import { lazy, Suspense, useState } from "react";
import { Link } from "react-router";
import { ApiError, api } from "../../api/client";
import type { NodeShellResult } from "../../api/types";
import type { TerminalScreenProps } from "../../components/TerminalScreen";
import { endText } from "../../lib/terminal";
import { formatClock } from "../../lib/time";
import { useUnsaved } from "../../lib/unsaved";

const TerminalScreen = lazy<React.ComponentType<TerminalScreenProps>>(() => import("../../components/TerminalScreen"));

const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:opacity-50";
const DANGER = "inline-flex h-9 items-center rounded-md bg-st-error px-3.5 text-sm font-bold text-white hover:opacity-90 disabled:opacity-50";

type State = { at: "idle" } | { at: "opening" } | { at: "open"; shell: NodeShellResult; ready: boolean } | { at: "ended"; reason: string } | { at: "failed"; message: string; ask: boolean };

/** 노드의 root 셸. 승인 한 번에 한 번 열고, 닫으면 Pod 를 지운다. */
/** fill 이면 부모 높이를 채운다 (터미널 화면). 아니면 고정 높이 (노드 상세). */
export function NodeShellPanel({ name, onClose, fill = false }: { name: string; onClose: () => void; fill?: boolean }) {
  const [state, setState] = useState<State>({ at: "idle" });
  useUnsaved(state.at === "open", "열려 있는 노드 셸이 닫힙니다. 닫으면 다시 요청해야 합니다. 이동할까요?");

  const open = async () => {
    setState({ at: "opening" });
    try {
      setState({ at: "open", shell: await api.openNodeShell(name), ready: false });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404 && e.code !== "not_found") setState({ at: "failed", message: "이 KubeScope 는 긴급 노드 셸을 켜지 않았습니다.", ask: false });
      else setState({ at: "failed", message: e instanceof ApiError ? e.message : "열지 못했습니다.", ask: e instanceof ApiError && (e.code === "forbidden" || e.code === "used") });
    }
  };

  if (state.at === "open") {
    const until = Date.parse(state.shell.expires);
    return (
      <div className={`flex min-h-0 flex-col gap-2 ${fill ? "h-full" : ""}`}>
        <p role="status" className="text-ink-2">
          {state.ready ? `${name} 의 root 셸 · 친 명령을 기록하는 중 · ${formatClock(until)}에 닫힘` : "노드에 연결하는 중"}
        </p>
        <div className={`overflow-hidden rounded-md bg-[#12151c] p-2 ${fill ? "min-h-[24rem] flex-1" : "h-96"}`}>
          <Suspense fallback={null}>
            <TerminalScreen
              target={{ namespace: state.shell.namespace, name: state.shell.pod, uid: state.shell.uid, container: state.shell.container }}
              onReady={() => setState((s) => (s.at === "open" ? { ...s, ready: true } : s))}
              onEnd={(reason) => setState({ at: "ended", reason })}
            />
          </Suspense>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {state.at === "ended" ? (
        <p role="status">{endText(state.reason)} 노드 셸 Pod 를 지웠습니다. 다시 열려면 다시 요청하세요.</p>
      ) : state.at === "failed" ? (
        <p role="alert" className="font-semibold break-words text-st-error">
          {state.message}
        </p>
      ) : (
        <p>
          <b>{name}</b> 의 root 셸을 엽니다. 승인 한 번에 한 번만 열리고, 친 명령은 모두 기록됩니다.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {state.at === "idle" || state.at === "opening" ? (
          <button type="button" disabled={state.at === "opening"} onClick={() => void open()} className={DANGER}>
            {state.at === "opening" ? "노드에 Pod 를 띄우는 중" : "열기"}
          </button>
        ) : null}
        {state.at === "failed" && state.ask ? (
          <Link to={{ pathname: "/access", search: "?view=requests" }} className={BUTTON}>
            권한 요청
          </Link>
        ) : null}
        <button type="button" disabled={state.at === "opening"} onClick={onClose} className={BUTTON}>
          닫기
        </button>
      </div>
    </div>
  );
}
