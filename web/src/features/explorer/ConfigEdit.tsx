import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import type { ConfigEditResult, ConfigValue } from "../../api/types";

type State = { at: "edit"; message?: string } | { at: "checking" } | { at: "ready"; result: ConfigEditResult } | { at: "running" } | { at: "done" };

const MAX_BYTES = 256 * 1024; // 서버와 같다
const BUTTON = "inline-flex h-8 items-center rounded-md border border-line-strong bg-surface px-2.5 text-xs font-bold text-ink hover:bg-raised";
const PRIMARY = "inline-flex h-8 items-center rounded-md bg-primary px-3 text-xs font-bold text-primary-ink hover:opacity-90";
const BOX = "max-h-[240px] overflow-auto rounded-md border border-line bg-sunken p-2 font-mono text-xs break-all whitespace-pre-wrap text-ink";

/**
 * 읽은 값 하나를 고친다. 서버가 먼저 확인하고(dry-run), 바꾸기 전과 후를 본 뒤 한 번 더 눌러야 바꾼다.
 * 읽은 뒤에 ConfigMap 이 바뀌었으면 서버가 거부한다. 고치던 값은 이 컴포넌트에만 있다.
 */
export function ConfigEdit({ namespace, name, dataKey, data, onClose }: { namespace: string; name: string; dataKey: string; data: ConfigValue; onClose: () => void }) {
  const [text, setText] = useState(data.value);
  const [state, setState] = useState<State>({ at: "edit" });
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const body = { namespace, name, key: dataKey, value: text, resourceVersion: data.resourceVersion };
  const check = async () => {
    if (text === data.value) return setState({ at: "edit", message: "바뀐 내용이 없습니다." });
    if (new Blob([text]).size > MAX_BYTES) return setState({ at: "edit", message: "값이 256KiB를 넘습니다." });
    const mine = new AbortController();
    request.current = mine;
    setState({ at: "checking" });
    let next: State;
    try {
      next = { at: "ready", result: await api.editConfig({ ...body, preview: true }, mine.signal) };
    } catch (e) {
      next = { at: "edit", message: e instanceof ApiError ? e.message : "확인하지 못했습니다." };
    }
    if (!mine.signal.aborted) setState(next);
  };
  const run = async () => {
    setState({ at: "running" });
    try {
      await api.editConfig(body); // 실행은 중간에 취소하지 않는다
      setState({ at: "done" });
    } catch (e) {
      setState({ at: "edit", message: e instanceof ApiError ? e.message : "바뀌었는지 확인하지 못했습니다. 값을 다시 읽어 보세요." });
    }
  };

  if (state.at === "done") {
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm">
        <p role="status" className="font-semibold text-st-healthy">
          값을 바꿨습니다. 환경 변수나 subPath로 쓰는 Pod는 재시작해야 새 값을 씁니다.
        </p>
        <button type="button" onClick={onClose} className={BUTTON}>
          닫기
        </button>
      </div>
    );
  }
  return (
    <section aria-label={`${dataKey} 수정`} className="mt-1.5 flex flex-col gap-2 text-sm text-ink">
      {state.at === "ready" ? (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="min-w-0">
              <p className="mb-1 text-xs font-bold text-ink-2">바꾸기 전</p>
              <pre tabIndex={0} aria-label="바꾸기 전" className={BOX}>{data.value || "(빈 값)"}</pre>
            </div>
            <div className="min-w-0">
              <p className="mb-1 text-xs font-bold text-ink-2">바꾼 후</p>
              <pre tabIndex={0} aria-label="바꾼 후" className={BOX}>{text || "(빈 값)"}</pre>
            </div>
          </div>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-ink-2">
            <li>이 ConfigMap을 쓰는 모든 앱에 영향을 줍니다.</li>
            {state.result.argocd ? <li>Argo CD가 관리합니다. 자동 복구(selfHeal)가 켜져 있으면 Git의 값으로 되돌아갈 수 있습니다.</li> : null}
          </ul>
        </>
      ) : (
        <textarea
          aria-label={`${dataKey} 새 값`}
          value={text}
          rows={10}
          spellCheck={false}
          autoComplete="off"
          disabled={state.at !== "edit"}
          onChange={(e) => {
            setText(e.target.value);
            setState({ at: "edit" });
          }}
          className="w-full rounded-md border border-line-strong bg-surface p-2 font-mono text-xs text-ink"
        />
      )}
      {state.at === "edit" && state.message ? (
        <p role="alert" className="font-semibold text-st-error">
          {state.message}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {state.at === "edit" ? (
          <button type="button" onClick={() => void check()} className={PRIMARY}>
            확인하기
          </button>
        ) : state.at === "ready" ? (
          <>
            <button type="button" onClick={() => void run()} className={PRIMARY}>
              값 바꾸기
            </button>
            <button type="button" onClick={() => setState({ at: "edit" })} className={BUTTON}>
              더 고치기
            </button>
          </>
        ) : (
          <span className="text-xs text-ink-2">{state.at === "checking" ? "권한과 정책을 확인하는 중입니다. 아직 바꾸지 않았습니다." : "바꾸는 중입니다."}</span>
        )}
        {state.at === "running" ? null : (
          <button type="button" onClick={onClose} className={BUTTON}>
            취소
          </button>
        )}
      </div>
    </section>
  );
}
