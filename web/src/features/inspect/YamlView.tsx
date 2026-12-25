import { IdleNote } from "../../components/States";
import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import type { ResourceRef } from "../../api/types";
import { CopyTextButton } from "../../components/CopyTextButton";
import { YamlEditor } from "../../components/YamlEditor";
import { EDIT_KINDS } from "../../lib/changeKinds";
import { formatClock, parseTime } from "../../lib/time";
import { YamlEdit } from "./YamlEdit";

type State = { at: "closed" } | { at: "loading" } | { at: "open"; object: object; text: string; masked: number; readAt: string } | { at: "failed"; message: string };

const BUTTON = "inline-flex h-8 shrink-0 items-center rounded-md border border-line-strong bg-surface px-2.5 text-xs font-bold text-ink hover:bg-raised";

/**
 * 지금 객체를 로그인한 사용자의 권한으로 읽어 YAML 로 보여 준다. 서버가 비밀이 있을 수 있는 값을 가려서 준다.
 * 내용은 이 컴포넌트에만 있다. 다른 리소스에 다시 쓰지 않도록 key 를 준다.
 */
export function YamlView({ target, canEdit }: { target: ResourceRef; canEdit: boolean }) {
  const [state, setState] = useState<State>({ at: "closed" });
  const [editing, setEditing] = useState(false);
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
      const { kind, namespace, name, uid } = target;
      const res = await api.resourceYaml({ kind, namespace, name, uid }, mine.signal);
      const { stringify } = await import("yaml");
      next = { at: "open", object: res.object, text: stringify(res.object, { lineWidth: 0, aliasDuplicateObjects: false }), masked: res.masked, readAt: res.readAt };
    } catch (err) {
      next = { at: "failed", message: err instanceof ApiError ? err.message : "YAML을 읽지 못했습니다." };
    }
    if (!mine.signal.aborted) setState(next); // 닫은 뒤에 온 것은 버린다
  };

  if (editing && state.at === "open") {
    return (
      <YamlEdit
        target={target}
        base={state.object}
        text={state.text}
        masked={state.masked}
        onClose={() => {
          // 고친 뒤에는 읽어 둔 것이 예전 것이다.
          setEditing(false);
          close();
        }}
      />
    );
  }
  const readAt = state.at === "open" ? parseTime(state.readAt) : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {state.at === "loading" ? (
          <button type="button" onClick={close} className={BUTTON}>
            읽는 중, 취소
          </button>
        ) : (
          <button type="button" onClick={() => void open()} className={BUTTON}>
            {state.at === "open" ? "새로 읽기" : "YAML 보기"}
          </button>
        )}
        {state.at === "open" ? (
          <>
            <button type="button" onClick={close} className={BUTTON}>
              숨기기
            </button>
            <CopyTextButton text={state.text} label="복사" />
            {canEdit && EDIT_KINDS.has(target.kind) ? (
              <button type="button" onClick={() => setEditing(true)} className={BUTTON}>
                수정
              </button>
            ) : null}
          </>
        ) : null}
        {readAt === null ? null : <span className="text-xs text-ink-3">{formatClock(readAt)}에 읽음</span>}
      </div>
      {state.at === "closed" ? (
        <IdleNote title="YAML은 누를 때 읽습니다">
          API 서버에서 지금 값을 읽어 보여 줍니다. 비밀일 수 있는 값은 가리고 보여 줍니다.{canEdit && EDIT_KINDS.has(target.kind) ? " 읽은 뒤 \"수정\"으로 고칠 수 있고, 바꾼 것은 감사 기록에 남습니다." : ""}
        </IdleNote>
      ) : null}
      {state.at === "failed" ? (
        <p role="alert" className="text-sm text-st-error">
          {state.message}
        </p>
      ) : null}
      {state.at === "open" ? (
        <>
          {state.masked > 0 ? (
            <p className="text-sm text-ink-2">
              환경 변수나 명령처럼 비밀이 있을 수 있는 값 <span className="tnum font-bold">{state.masked}</span>곳을 {"<가림>"}으로 바꿨습니다. 이 YAML을 kubectl로 그대로 적용하지 마세요.
            </p>
          ) : null}
          <YamlEditor label={`${target.name} YAML`} value={state.text} readOnly fold={["status"]} className="h-[420px] min-h-[280px] flex-auto" />
        </>
      ) : null}
    </div>
  );
}
