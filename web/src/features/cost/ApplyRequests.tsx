import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import type { EditResult } from "../../api/types";
import { CenterDialog, DialogActions } from "../../components/CenterDialog";
import { withRequests } from "./recommend";

type Target = { kind: string; namespace: string; name: string; uid: string };
type State =
  | { at: "closed" }
  | { at: "checking" }
  | { at: "ready"; base: object; object: object; result: EditResult }
  | { at: "running" }
  | { at: "done" }
  | { at: "failed"; message: string };

const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:opacity-50";
const PRIMARY = "inline-flex h-9 items-center rounded-md bg-primary px-3.5 text-sm font-bold text-primary-ink hover:opacity-90 disabled:opacity-50";

const messageOf = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/**
 * 비용 추천을 클러스터에 바로 넣는다. Git 이 관리하지 않는 워크로드용 (설계: 비용 고치기 "바로 적용").
 * 지금 YAML 을 읽어 요청만 바꾸고, YAML 수정과 같은 길로 먼저 확인(dry-run)한 뒤 한 번 더 눌러야 바꾼다.
 * Argo CD 가 관리하면 바꾸지 않고 수정안으로 돌린다.
 */
export function ApplyRequests({ target, cpu, memory, pods }: { target: Target; cpu: string; memory: string; pods: number }) {
  const [state, setState] = useState<State>({ at: "closed" });
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const check = async () => {
    request.current?.abort();
    const mine = new AbortController();
    request.current = mine;
    setState({ at: "checking" });
    let next: State;
    try {
      const read = await api.resourceYaml(target, mine.signal);
      const object = withRequests(read.object, cpu, memory);
      if (typeof object === "string") next = { at: "failed", message: object };
      else next = { at: "ready", base: read.object, object, result: await api.editResource({ ...target, base: read.object, object, preview: true }, mine.signal) };
    } catch (e) {
      next = { at: "failed", message: messageOf(e, "확인하지 못했습니다.") };
    }
    if (!mine.signal.aborted) setState(next);
  };
  const run = async (base: object, object: object) => {
    setState({ at: "running" });
    try {
      await api.editResource({ ...target, base, object }); // 실행은 취소하지 않는다
      setState({ at: "done" });
    } catch (e) {
      setState({ at: "failed", message: messageOf(e, "바뀌었는지 확인하지 못했습니다. 다시 하기 전에 지금 상태를 보세요.") });
    }
  };
  const close = () => {
    request.current?.abort();
    setState({ at: "closed" });
  };

  return (
    <>
      <button type="button" aria-expanded={state.at !== "closed"} onClick={() => void check()} className={BUTTON}>
        바로 적용
      </button>
      {state.at === "closed" ? null : (
        <CenterDialog label="요청 바로 적용" title={`${target.name} 요청 바꾸기`} onClose={close}>
          <p className="text-ink-2">
            요청을 <b className="font-mono text-ink">{`cpu ${cpu} · memory ${memory}`}</b> 로 바꿉니다. {`Pod ${pods}개가 차례로 다시 뜹니다.`}
          </p>
          {state.at === "checking" ? (
            <p role="status">지금 YAML 을 읽고 권한과 정책을 확인하는 중입니다. 아직 바꾸지 않았습니다.</p>
          ) : state.at === "running" ? (
            <p role="status">바꾸는 중입니다.</p>
          ) : state.at === "done" ? (
            <p role="status" className="font-semibold text-st-healthy">
              바꿨습니다. Pod 가 다시 뜨는지는 상태에서 확인하세요.
            </p>
          ) : state.at === "failed" ? (
            <p role="alert" className="font-semibold break-words text-st-error">
              {state.message}
            </p>
          ) : state.result.argocd ? (
            <p role="alert" className="font-semibold text-st-degraded">
              Argo CD 가 관리하는 워크로드입니다. 바로 바꾸면 다음 동기화에서 되돌아갑니다. 수정안 만들기로 Git 을 고치세요.
            </p>
          ) : (
            <ul className="flex flex-col gap-1 rounded-lg border border-line px-3 py-2 font-mono text-xs text-ink-2">
              {state.result.changes.map((c) => (
                <li key={c.path} className="break-all">
                  {`${c.path}: ${String(c.before ?? "(없음)")} → `}
                  <b className="text-ink">{String(c.after ?? "(없음)")}</b>
                </li>
              ))}
              {state.result.changes.length === 0 ? <li>이미 이 요청입니다. 바뀌는 곳이 없습니다.</li> : null}
            </ul>
          )}
          <DialogActions>
            {state.at === "ready" && !state.result.argocd && state.result.changes.length > 0 ? (
              <button type="button" onClick={() => void run(state.base, state.object)} className={PRIMARY}>
                적용
              </button>
            ) : null}
            {state.at !== "running" ? (
              <button type="button" onClick={close} className={BUTTON}>
                {state.at === "done" ? "닫기" : "취소"}
              </button>
            ) : null}
          </DialogActions>
        </CenterDialog>
      )}
    </>
  );
}
