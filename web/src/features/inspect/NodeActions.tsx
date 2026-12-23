import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import type { NodeChange, ResourceRef } from "../../api/types";
import { DrainPanel } from "./DrainPanel";
import { NodeLogsPanel } from "./NodeLogsPanel";
import { NodeShellPanel } from "./NodeShellPanel";
import { CenterDialog } from "../../components/CenterDialog";

type Action = NodeChange["action"];
type State = { at: "closed" } | { at: "checking" } | { at: "ready" } | { at: "running" } | { at: "done" } | { at: "failed"; message: string };

const LABEL: Record<Action, string> = { cordon: "배치 멈춤 (cordon)", uncordon: "다시 배치 (uncordon)" };
const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:opacity-50";
const PRIMARY = "inline-flex h-9 items-center rounded-md bg-primary px-3.5 text-sm font-bold text-primary-ink hover:opacity-90 disabled:opacity-50";

const messageOf = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/**
 * 노드에 새 Pod 가 배치되지 않게 하거나 다시 열어 준다. spec.unschedulable 만 바꾼다.
 * 서버가 로그인한 사용자의 권한으로 먼저 확인하고(dry-run), 한 번 더 눌러야 바꾼다.
 */
/** open 은 kubectl 입력이 연 작업이다. 미리 보기까지만 하고 실행은 사람이 누른다. */
export function NodeActions({ target, open }: { target: ResourceRef; open?: Action | "drain" | undefined }) {
  const [action, setAction] = useState<Action>(open === "uncordon" ? "uncordon" : "cordon");
  const [state, setState] = useState<State>(open === "cordon" || open === "uncordon" ? { at: "checking" } : { at: "closed" });
  const request = useRef<AbortController | null>(null);
  const { name, uid } = target;
  const first = useRef(open === "cordon" || open === "uncordon" ? open : null);

  const start = async (next: Action) => {
    setAction(next);
    setState({ at: "checking" });
    await preview(next);
  };
  const preview = async (next: Action) => {
    request.current?.abort();
    const mine = new AbortController();
    request.current = mine;
    let after: State;
    try {
      await api.changeNode({ action: next, name, uid, preview: true }, mine.signal);
      after = { at: "ready" };
    } catch (e) {
      after = { at: "failed", message: messageOf(e, "확인하지 못했습니다.") };
    }
    if (!mine.signal.aborted) setState(after);
  };
  useEffect(() => {
    if (first.current) void preview(first.current);
    return () => request.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 처음 열 때만
  }, []);
  const run = async () => {
    setState({ at: "running" });
    try {
      await api.changeNode({ action, name, uid }); // 실행은 취소하지 않는다. 취소해도 서버는 끝까지 한다
      setState({ at: "done" });
    } catch (e) {
      setState({ at: "failed", message: messageOf(e, "바뀌었는지 확인하지 못했습니다. 다시 하기 전에 지금 상태를 보세요.") });
    }
  };
  const close = () => {
    request.current?.abort();
    setState({ at: "closed" });
  };

  const [draining, setDraining] = useState(open === "drain");
  const [logs, setLogs] = useState(false);
  const [shell, setShell] = useState(false);
  const busy = state.at === "checking" || state.at === "running";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {(["cordon", "uncordon"] as const).map((a) => (
          <button key={a} type="button" disabled={busy || draining} aria-expanded={state.at !== "closed" && action === a} onClick={() => void start(a)} className={BUTTON}>
            {LABEL[a]}
          </button>
        ))}
        <button
          type="button"
          disabled={busy || draining}
          aria-expanded={draining}
          onClick={() => {
            close();
            setDraining(true);
          }}
          className={BUTTON}
        >
          비우기 (drain)
        </button>
        <button type="button" aria-expanded={logs} onClick={() => setLogs((v) => !v)} className={BUTTON}>
          노드 로그
        </button>
        <button type="button" aria-expanded={shell} onClick={() => setShell(true)} className={BUTTON}>
          긴급 셸
        </button>
      </div>
      {shell ? (
        <section aria-label="긴급 셸" className="flex flex-col gap-3 rounded-lg border border-st-error bg-raised p-3 text-sm text-ink">
          <NodeShellPanel name={name} onClose={() => setShell(false)} />
        </section>
      ) : null}
      {logs ? (
        <section aria-label="노드 로그" className="flex flex-col gap-3 rounded-lg border border-line bg-raised p-3 text-sm text-ink">
          <NodeLogsPanel name={name} onClose={() => setLogs(false)} />
        </section>
      ) : null}
      {draining ? (
        <section aria-label="비우기 (drain)" className="flex max-w-2xl flex-col gap-3 rounded-lg border border-line bg-raised p-3 text-sm text-ink">
          <DrainPanel target={target} onClose={() => setDraining(false)} />
        </section>
      ) : null}
      {state.at === "closed" ? null : (
        <CenterDialog label={LABEL[action]} title={`${target.name} ${LABEL[action]}`} onClose={close}>
          {state.at === "checking" ? (
            <div className="flex flex-wrap items-center gap-2">
              <p>권한과 정책을 확인하는 중입니다. 아직 바꾸지 않았습니다.</p>
              <button type="button" onClick={close} className={BUTTON}>
                취소
              </button>
            </div>
          ) : state.at === "ready" ? (
            <>
              <p className="break-all">
                <b>{name}</b>
                {action === "cordon" ? " 에 새 Pod 가 배치되지 않게 합니다. 지금 도는 Pod 는 그대로입니다." : " 에 다시 새 Pod 가 배치되게 합니다."}
              </p>
              {action === "cordon" ? (
                <ul className="flex list-disc flex-col gap-1 pl-5 text-ink-2">
                  <li>DaemonSet 의 Pod 는 배치 멈춤과 상관없이 이 노드에 남고 새로 뜹니다.</li>
                  <li>노드를 비우려면 멈춘 뒤 Pod 를 다른 노드로 옮깁니다(drain).</li>
                </ul>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void run()} className={PRIMARY}>
                  {action === "cordon" ? "배치 멈추기" : "다시 배치하기"}
                </button>
                <button type="button" onClick={close} className={BUTTON}>
                  취소
                </button>
              </div>
            </>
          ) : state.at === "running" ? (
            <p>바꾸는 중입니다.</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {state.at === "done" ? (
                <p role="status" className="font-semibold text-st-healthy">
                  API 서버가 변경을 받았습니다. 노드 상태에 곧 반영됩니다.
                </p>
              ) : (
                <p role="alert" className="font-semibold break-words text-st-error">
                  {state.message}
                </p>
              )}
              <button type="button" onClick={close} className={BUTTON}>
                닫기
              </button>
            </div>
          )}
        </CenterDialog>
      )}
    </div>
  );
}
