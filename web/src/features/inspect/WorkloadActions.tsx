import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, api } from "../../api/client";
import type { ResourceRef, WorkloadChange, WorkloadChangeResult } from "../../api/types";
import { CHANGE_KINDS as KINDS, canChange } from "../../lib/changeKinds";
import { CenterDialog, DialogActions } from "../../components/CenterDialog";

type Action = WorkloadChange["action"];
type State =
  | { at: "closed" }
  | { at: "edit"; message?: string } // 크기를 적는 중
  | { at: "checking" }
  | { at: "ready"; result: WorkloadChangeResult }
  | { at: "running" }
  | { at: "done" }
  | { at: "failed"; message: string };

const LABEL: Record<Action, string> = { restart: "재시작", scale: "크기 조정" };
const MAX = 100;
const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:opacity-50";
const PRIMARY = "inline-flex h-9 items-center rounded-md bg-primary px-3.5 text-sm font-bold text-primary-ink hover:opacity-90 disabled:opacity-50";

const messageOf = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/**
 * 워크로드를 재시작하거나 크기를 바꾼다. 서버가 로그인한 사용자의 권한으로 먼저 확인하고(dry-run), 한 번 더 눌러야 바꾼다.
 * 다른 리소스에 다시 쓰지 않도록 key 를 준다.
 */
/** open 은 kubectl 입력이 연 작업이다. 미리 보기까지만 하고 실행은 사람이 누른다. */
export function WorkloadActions({ target, open }: { target: ResourceRef; open?: { action: Action; replicas: string } | undefined }) {
  const ready = open && (open.action === "restart" || (/^\d{1,3}$/.test(open.replicas) && Number(open.replicas) <= MAX));
  const [action, setAction] = useState<Action>(open?.action ?? "restart");
  const [state, setState] = useState<State>(!open ? { at: "closed" } : ready ? { at: "checking" } : { at: "edit" });
  const [size, setSize] = useState(open?.action === "scale" ? open.replicas : "");
  const request = useRef<AbortController | null>(null);

  const { kind, namespace, name, uid } = target;
  const replicas = Number(size);
  const base = (next: Action): WorkloadChange => ({ action: next, kind, namespace, name, uid, ...(next === "scale" ? { replicas } : {}) });

  const check = async (next: Action) => {
    setState({ at: "checking" });
    await preview(next);
  };
  const preview = async (next: Action) => {
    request.current?.abort();
    const mine = new AbortController();
    request.current = mine;
    let after: State;
    try {
      after = { at: "ready", result: await api.changeWorkload({ ...base(next), preview: true }, mine.signal) };
    } catch (e) {
      after = { at: "failed", message: messageOf(e, "확인하지 못했습니다.") };
    }
    if (!mine.signal.aborted) setState(after); // 닫은 뒤에 온 것은 버린다
  };
  const run = async (result: WorkloadChangeResult) => {
    setState({ at: "running" });
    try {
      // 실행은 중간에 취소하지 않는다. 취소해도 서버는 끝까지 한다.
      await api.changeWorkload({ ...base(action), ...(action === "scale" && result.replicas !== undefined ? { from: result.replicas } : {}) });
      setState({ at: "done" });
    } catch (e) {
      setState({ at: "failed", message: messageOf(e, "바뀌었는지 확인하지 못했습니다. 다시 하기 전에 지금 상태를 보세요.") });
    }
  };
  const start = (next: Action) => {
    request.current?.abort();
    setAction(next);
    setSize("");
    if (next === "scale") setState({ at: "edit" });
    else void check(next);
  };
  const close = () => {
    request.current?.abort();
    setState({ at: "closed" });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{1,3}$/.test(size) || replicas > MAX) setState({ at: "edit", message: `0에서 ${MAX} 사이의 수를 적으세요.` });
    else void check("scale");
  };

  // 처음 한 번만: kubectl 입력이 연 작업의 미리 보기
  const first = useRef(ready ? open.action : null);
  useEffect(() => {
    if (first.current && canChange(kind)) void preview(first.current);
    return () => request.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 처음 열 때만
  }, []);

  if (!canChange(kind)) return null;
  const busy = state.at === "checking" || state.at === "running";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {(["restart", "scale"] as const)
          .filter((a) => KINDS[a].has(kind))
          .map((a) => (
            <button key={a} type="button" disabled={busy} aria-expanded={state.at !== "closed" && action === a} onClick={() => start(a)} className={BUTTON}>
              {LABEL[a]}
            </button>
          ))}
      </div>
      {state.at === "closed" ? null : (
        <CenterDialog label={LABEL[action]} title={`${name} ${LABEL[action]}`} onClose={close}>
          {state.at === "edit" ? (
            <form noValidate onSubmit={submit} className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 font-semibold text-ink-2">
                새 복제본 수
                <input
                  inputMode="numeric"
                  autoComplete="off"
                  value={size}
                  onChange={(e) => setSize(e.target.value.trim())}
                  className="h-9 w-28 rounded-md border border-line-strong bg-surface px-2.5 font-normal text-ink"
                />
              </label>
              {state.message ? (
                <p role="alert" className="font-semibold text-st-error">
                  {state.message}
                </p>
              ) : null}
              <DialogActions>
                <button type="submit" className={PRIMARY}>
                  확인하기
                </button>
                <button type="button" onClick={close} className={BUTTON}>
                  취소
                </button>
              </DialogActions>
            </form>
          ) : state.at === "checking" ? (
            <>
              <p>권한과 정책을 확인하는 중입니다. 아직 바꾸지 않았습니다.</p>
              <DialogActions>
                <button type="button" onClick={close} className={BUTTON}>
                  취소
                </button>
              </DialogActions>
            </>
          ) : state.at === "ready" ? (
            <>
              <p className="break-all">
                <b>
                  {namespace}/{name}
                </b>
                {action === "scale" ? `의 복제본을 ${state.result.replicas ?? "?"}개에서 ${replicas}개로 바꿉니다.` : "의 Pod를 업데이트 방식에 따라 새로 만듭니다."}
              </p>
              <ul className="flex list-disc flex-col gap-1 pl-5 text-ink-2">
                {action === "scale" && replicas === 0 ? <li className="font-semibold text-st-error">0개로 바꾸면 이 워크로드의 Pod가 모두 꺼집니다.</li> : null}
                {action === "scale" && replicas === state.result.replicas ? <li>지금과 같은 크기입니다.</li> : null}
                {action === "restart" && state.result.onDelete ? <li className="font-semibold text-st-degraded">업데이트 방식이 OnDelete라서 Pod를 직접 지울 때까지 바뀌지 않습니다.</li> : null}
                {state.result.argocd ? <li>Argo CD가 관리합니다. 자동 복구(selfHeal)가 켜져 있으면 Git의 값과 다른 변경은 되돌아갈 수 있습니다.</li> : null}
                {action === "scale" ? <li>HPA가 관리하면 HPA가 크기를 다시 바꿀 수 있습니다.</li> : <li>복제본이 하나이거나 업데이트 방식에 따라 잠시 끊길 수 있습니다.</li>}
              </ul>
              <DialogActions>
                <button type="button" onClick={() => void run(state.result)} className={PRIMARY}>
                  {action === "scale" ? `${replicas}개로 바꾸기` : "재시작하기"}
                </button>
                <button type="button" onClick={close} className={BUTTON}>
                  취소
                </button>
              </DialogActions>
            </>
          ) : state.at === "running" ? (
            <p>바꾸는 중입니다.</p>
          ) : (
            <>
              {state.at === "done" ? (
                <p role="status" className="font-semibold text-st-healthy">
                  API 서버가 변경을 받았습니다. Pod가 바뀌는 과정은 상태와 변경 이력에서 볼 수 있습니다.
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
