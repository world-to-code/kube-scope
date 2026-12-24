import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import type { DeleteResult, ResourceRef } from "../../api/types";
import { DELETE_KINDS } from "../../lib/changeKinds";
import { CenterDialog, DialogActions } from "../../components/CenterDialog";

type State = { at: "closed" } | { at: "checking" } | { at: "ready"; result: DeleteResult } | { at: "running" } | { at: "done" } | { at: "failed"; message: string };

const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:opacity-50";
const DANGER = "inline-flex h-9 items-center rounded-md bg-st-error px-3.5 text-sm font-bold text-surface hover:opacity-90 disabled:opacity-50";

const WORKLOADS: ReadonlySet<string> = new Set(["Deployment", "ReplicaSet", "StatefulSet", "DaemonSet", "Job", "CronJob"]);
const EFFECT: Record<string, string> = {
  Service: "이 Service의 주소로 오던 연결이 끊깁니다.",
  NetworkPolicy: "이 정책이 막던 통신이 열릴 수 있습니다.",
  PodDisruptionBudget: "노드를 비울 때 Pod가 한꺼번에 내려갈 수 있습니다.",
};

/**
 * 리소스 하나를 지운다. 서버가 로그인한 사용자의 권한으로 먼저 확인하고(dry-run), 이름을 적어야 지울 수 있다.
 * Pod 는 이름을 적지 않는다. 다른 리소스에 다시 쓰지 않도록 key 를 준다.
 */
/** open 은 kubectl 입력이 연 것이다. 미리 보기까지만 하고, 이름을 적고 눌러야 지운다. */
export function DeleteAction({ target, open = false, menu = false }: { target: ResourceRef; open?: boolean; menu?: boolean }) {
  const [state, setState] = useState<State>(open ? { at: "checking" } : { at: "closed" });
  const [typed, setTyped] = useState("");
  const request = useRef<AbortController | null>(null);

  const { kind, namespace, name, uid } = target;
  const body = { kind, namespace, name, uid };
  const check = async () => {
    setTyped("");
    setState({ at: "checking" });
    await preview();
  };
  const preview = async () => {
    const mine = new AbortController();
    request.current = mine;
    let next: State;
    try {
      next = { at: "ready", result: await api.deleteResource({ ...body, preview: true }, mine.signal) };
    } catch (e) {
      next = { at: "failed", message: e instanceof ApiError ? e.message : "확인하지 못했습니다." };
    }
    if (!mine.signal.aborted) setState(next);
  };
  const first = useRef(open);
  useEffect(() => {
    if (first.current) void preview();
    return () => request.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 처음 열 때만
  }, []);
  const run = async () => {
    setState({ at: "running" });
    try {
      await api.deleteResource(body); // 실행은 중간에 취소하지 않는다
      setState({ at: "done" });
    } catch (e) {
      setState({ at: "failed", message: e instanceof ApiError ? e.message : "지워졌는지 확인하지 못했습니다. 다시 하기 전에 지금 상태를 보세요." });
    }
  };
  const close = () => {
    request.current?.abort();
    setState({ at: "closed" });
  };

  if (!DELETE_KINDS.has(kind)) return null;
  const needsName = kind !== "Pod";
  return (
    <div className="flex flex-col items-start gap-2">
      {state.at === "closed" ? (
        <button type="button" onClick={() => void check()} className={menu ? "flex h-9 w-full items-center rounded-md px-2.5 text-left text-sm font-semibold text-st-error hover:bg-raised" : `${BUTTON} text-st-error`}>
          삭제
        </button>
      ) : (
        <CenterDialog label="삭제" title={`${kind} ${name} 지우기`} onClose={close}>
          {state.at === "checking" ? (
            <>
              <p>권한과 정책을 확인하는 중입니다. 아직 지우지 않았습니다.</p>
              <DialogActions>
                <button type="button" onClick={close} className={BUTTON}>
                  취소
                </button>
              </DialogActions>
            </>
          ) : state.at === "ready" ? (
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!needsName || typed === name) void run();
              }}
            >
              <p className="break-all">
                {kind}{" "}
                <b>
                  {namespace}/{name}
                </b>
                을(를) 지웁니다. KubeScope에서 되돌릴 수 없습니다.
              </p>
              <ul className="flex list-disc flex-col gap-1 pl-5 text-ink-2">
                {WORKLOADS.has(kind) ? <li className="font-semibold text-st-error">이 워크로드가 만든 Pod와 하위 리소스도 함께 지워집니다.</li> : null}
                {EFFECT[kind] ? <li className="font-semibold text-st-error">{EFFECT[kind]}</li> : null}
                {state.result.volatile ? <li className="font-semibold text-st-degraded">emptyDir나 임시 PVC에 둔 데이터도 함께 사라집니다.</li> : null}
                {state.result.owner ? (
                  <li className="break-all">{state.result.owner}이(가) 관리하므로 다시 만들어질 수 있습니다.</li>
                ) : kind === "Pod" ? (
                  <li className="font-semibold text-st-error">관리하는 컨트롤러가 없어서 다시 만들어지지 않습니다.</li>
                ) : null}
                {state.result.argocd ? <li>Argo CD가 관리합니다. 자동 복구(selfHeal)가 켜져 있으면 다시 만들어질 수 있습니다.</li> : null}
              </ul>
              {needsName ? (
                <label className="flex flex-col gap-1 font-semibold text-ink-2">
                  지우려면 이름을 그대로 적으세요
                  <input
                    value={typed}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={name}
                    onChange={(e) => setTyped(e.target.value)}
                    className="h-9 w-full rounded-md border border-line-strong bg-surface px-2.5 font-mono font-normal text-ink"
                  />
                </label>
              ) : null}
              <DialogActions>
                <button type="submit" disabled={needsName && typed !== name} className={DANGER}>
                  지우기
                </button>
                <button type="button" onClick={close} className={BUTTON}>
                  취소
                </button>
              </DialogActions>
            </form>
          ) : state.at === "running" ? (
            <p>지우는 중입니다.</p>
          ) : (
            <>
              {state.at === "done" ? (
                <p role="status" className="font-semibold text-st-healthy">
                  API 서버가 삭제를 받았습니다. 종료 대기나 finalizer 때문에 바로 사라지지 않을 수 있습니다.
                </p>
              ) : (
                <p role="alert" className="font-semibold break-words text-st-error">
                  {state.message}
                </p>
              )}
              <DialogActions>
                <button type="button" onClick={close} className={BUTTON}>
                  닫기
                </button>
              </DialogActions>
            </>
          )}
        </CenterDialog>
      )}
    </div>
  );
}
