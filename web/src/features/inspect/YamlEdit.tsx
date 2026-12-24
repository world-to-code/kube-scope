import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, api } from "../../api/client";
import { namespacesQuery } from "../../api/queries";
import type { EditResult, ResourceRef } from "../../api/types";
import { useUnsaved } from "../../lib/unsaved";
import { CLUSTER_NAMESPACE_PARAM } from "../../lib/kinds";
import { suggestManifest, type ManifestHints } from "../../lib/manifestComplete";
import { catalogHas, catalogNames, manifestFacts, manifestSchema } from "../../lib/manifestNames";
import { lintManifest } from "../../lib/manifestLint";
import { YamlEditor } from "../../components/YamlEditor";
import { ImpactList } from "./ImpactList";
import { isNetworkPolicyText } from "../../lib/reach";
import { PolicyPreview } from "../security/ReachImpact";
import { AdvicePanel } from "./AdvicePanel";
import { useAdviceUsage } from "./adviceUsage";
import { CheckIcon, ErrorIcon, WarnIcon } from "../../components/icons";
import { RequestFix } from "../fixes/RequestFix";
import { editFixBody } from "../../lib/editFix";

type State = { at: "edit"; message?: string } | { at: "checking" } | { at: "ready"; object: object; result: EditResult } | { at: "running" } | { at: "done"; rolls: boolean };

const MAX_BYTES = 1024 * 1024; // 서버와 같다. 원본과 고친 것을 함께 보낸다
const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised";
const PRIMARY = "inline-flex h-9 items-center rounded-md bg-primary px-3.5 text-sm font-bold text-primary-ink hover:opacity-90";
const NETWORK: ReadonlySet<string> = new Set(["Service", "NetworkPolicy"]);
const WARN = "font-semibold text-st-degraded";
const ADVICE_KINDS: ReadonlySet<string> = new Set(["Pod", "Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "CronJob"]);

/** 바뀌는 값 한 칸. 짧은 값은 그대로, 긴 값(객체)은 접힌 글로 */
function Value({ label, value, strong = false }: { label: string; value: unknown; strong?: boolean }) {
  const text = value === undefined ? "(없음)" : typeof value === "string" ? value || "(빈 값)" : JSON.stringify(value, null, 2);
  return (
    <td aria-label={label} className={`border-t border-line px-3 py-2 align-top font-mono text-xs break-all whitespace-pre-wrap ${strong ? "font-bold text-ink" : "text-ink-2"}`}>
      {text.length > 160 ? (
        <details>
          <summary className="cursor-pointer">{text.slice(0, 60)}…</summary>
          <div className="max-h-[200px] overflow-auto">{text}</div>
        </details>
      ) : (
        text
      )}
    </td>
  );
}

/** 긴 경로는 끝 두 마디만 (전체는 title) */
const tail = (path: string) => {
  const parts = path.split(".");
  return parts.length > 2 ? `…${parts.slice(-2).join(".")}` : path;
};

const CARD = "flex flex-col gap-2 rounded-xl border border-line bg-surface p-4";

/**
 * 읽은 YAML 을 고친다. 왼쪽은 편집기, 오른쪽은 바뀌는 곳·검사·영향. 고치다 1초 멈추면 서버가 확인하고(dry-run),
 * 확인한 그 내용과 같을 때만 "수정하기" 를 누를 수 있다.
 * 가린 값은 서버가 같은 자리에서만 되돌린다. 고치던 내용은 이 컴포넌트에만 있다.
 */
export function YamlEdit({ target, base, text: initial, masked, onClose }: { target: ResourceRef; base: object; text: string; masked: number; onClose: () => void }) {
  const [text, setText] = useState(initial);
  const [state, setState] = useState<State>({ at: "edit" });
  const [jump, setJump] = useState<{ pos: number; n: number }>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useUnsaved(text !== initial && state.at !== "done");

  const { kind, namespace, name, uid } = target;
  // 요청량 추천: 이 워크로드 Pod 들의 사용량 (Pod 를 만드는 종류만)
  const usage = useAdviceUsage(ADVICE_KINDS.has(kind) ? uid : undefined);
  // 만들기 화면과 같은 추천. 이름은 고치는 리소스의 네임스페이스에서, 로그인한 사람이 볼 수 있는 것만 찾는다.
  const namespaces = useQuery(namespacesQuery(null));
  const hints: ManifestHints = {
    edit: true,
    namespace,
    namespaces: (namespaces.data?.items ?? []).map((n) => n.namespace).filter((n) => n !== "" && n !== CLUSTER_NAMESPACE_PARAM),
    names: catalogNames,
    facts: manifestFacts,
    schema: manifestSchema,
  };
  const checked = useRef<string | null>(null);
  const check = async () => {
    request.current?.abort();
    const mine = new AbortController();
    request.current = mine;
    checked.current = text;
    setState({ at: "checking" });
    let next: State;
    try {
      const { parseDocument } = await import("yaml");
      const doc = parseDocument(text);
      const object: unknown = doc.errors.length > 0 ? null : doc.toJS();
      if (doc.errors[0]) {
        const line = doc.errors[0].linePos?.[0].line;
        next = { at: "edit", message: `YAML 형식이 올바르지 않습니다${line ? ` (${line}번째 줄)` : ""}.` };
      } else if (typeof object !== "object" || object === null || Array.isArray(object)) {
        next = { at: "edit", message: "YAML에 리소스 하나가 있어야 합니다." };
      } else if (new Blob([JSON.stringify({ base, object })]).size > MAX_BYTES - 4096) {
        next = { at: "edit", message: "YAML이 너무 커서 여기서 고칠 수 없습니다." };
      } else {
        next = { at: "ready", object, result: await api.editResource({ kind, namespace, name, uid, base, object, preview: true }, mine.signal) };
      }
    } catch (e) {
      next = { at: "edit", message: e instanceof ApiError ? e.message : "확인하지 못했습니다." };
    }
    if (!mine.signal.aborted) setState(next);
  };
  // 고치다 1초 멈추면 스스로 확인한다. 이미 확인한(하는) 내용이면 다시 묻지 않는다.
  const checkRef = useRef(check);
  useEffect(() => {
    checkRef.current = check;
  });
  useEffect(() => {
    if (text === initial || checked.current === text) return;
    const t = setTimeout(() => void checkRef.current(), 1000);
    return () => clearTimeout(t);
  }, [text, initial]);
  const run = async (object: object) => {
    setState({ at: "running" });
    try {
      // 확인한 바로 그 내용을 보낸다. 실행은 중간에 취소하지 않는다.
      const res = await api.editResource({ kind, namespace, name, uid, base, object });
      setState({ at: "done", rolls: res.rolls });
    } catch (e) {
      setState({ at: "edit", message: e instanceof ApiError ? e.message : "바뀌었는지 확인하지 못했습니다. YAML을 새로 읽어 보세요." });
    }
  };

  if (state.at === "done") {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <p role="status" className="font-semibold text-st-healthy">
          {state.rolls ? "수정했습니다. Pod에 반영되는지는 상태에서 확인하세요." : "수정했습니다."}
        </p>
        <button type="button" onClick={onClose} className={BUTTON}>
          닫기
        </button>
      </div>
    );
  }
  const busy = state.at === "running";
  const result = state.at === "ready" ? state.result : null;
  // Argo CD 가 관리하면 저장소를 고치는 수정안이 기본이다. 바로 고치면 자동 복구가 되돌릴 수 있다
  const gitops = result?.argocd === true && result.changes.length > 0;
  const fixBody = result && gitops ? editFixBody(target, result) : null;
  const warns = result ? [result.rolls ? "Pod 템플릿이 바뀝니다. 업데이트 방식에 따라 Pod가 새로 만들어질 수 있습니다." : null, NETWORK.has(kind) ? "연결되던 통신이 끊기거나 막던 통신이 열릴 수 있습니다." : null, result.argocd ? "Argo CD가 관리합니다. 자동 복구(selfHeal)가 켜져 있으면 Git의 내용으로 되돌아갈 수 있습니다." : null].filter((w): w is string => w !== null) : [];
  return (
    <section aria-label="YAML 수정" className="grid min-h-0 flex-1 items-start gap-4 text-sm text-ink lg:grid-cols-[minmax(0,1fr)_minmax(300px,380px)]">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="overflow-hidden rounded-xl border border-line">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-raised px-3 py-2 text-xs text-ink-2">
            <span className="inline-flex items-center gap-1.5 font-bold text-accent">
              <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-accent" />
              편집 중
            </span>
            <span>
              spec, 라벨, 어노테이션만 고칠 수 있습니다.
              {masked > 0 ? " <가림>은 그대로 두면 지금 값을 유지합니다. 바꾸려면 새 값으로 모두 바꾸세요." : ""}
            </span>
          </p>
          <YamlEditor
            label={`${name} YAML 수정`}
            value={text}
            readOnly={busy}
            complete={(doc, pos) => suggestManifest(doc, pos, hints)}
            lint={(doc) => lintManifest(doc, manifestSchema)}
            jump={jump}
            onChange={(v) => {
              request.current?.abort();
              setText(v);
              setState({ at: "edit" });
            }}
            className="h-[520px] min-h-[280px] flex-auto rounded-none border-0"
          />
        </div>
        <AdvicePanel
          text={text}
          namespace={namespace}
          exists={catalogHas}
          usage={usage}
          readOnly={busy}
          onJump={(pos) => setJump((j) => ({ pos, n: (j?.n ?? 0) + 1 }))}
          onApply={(fix) => {
            setText(fix(text));
            setState({ at: "edit" });
          }}
        />
        {isNetworkPolicyText(text) ? <PolicyPreview text={text} /> : null}
      </div>
      <div className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-0">
        <section aria-label="바뀌는 곳" className={CARD}>
          <h4 className="text-base font-bold text-ink">{result ? `바뀌는 곳 ${result.changes.length + result.more}` : "바뀌는 곳"}</h4>
          {result ? (
            result.changes.length > 0 ? (
              <table className="w-full table-fixed border-separate border-spacing-0 overflow-hidden rounded-lg border border-line">
                <colgroup>
                  <col className="w-[40%]" />
                  <col />
                  <col />
                </colgroup>
                <thead className="bg-raised text-left text-xs text-ink-3">
                  <tr>
                    <th className="px-3 py-1.5 font-semibold">경로</th>
                    <th className="px-3 py-1.5 font-semibold">전</th>
                    <th className="px-3 py-1.5 font-semibold">후</th>
                  </tr>
                </thead>
                <tbody>
                  {result.changes.map((c) => (
                    <tr key={c.path}>
                      <td className="border-t border-line px-3 py-2 align-top font-mono text-xs break-all text-ink-2" title={c.path}>
                        {tail(c.path)}
                      </td>
                      <Value label="바꾸기 전" value={c.before} />
                      <Value label="바꾼 후" value={c.after} strong />
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="text-ink-3">바뀌는 곳이 없습니다.</p>
            )
          ) : (
            <p className="text-ink-3">{state.at === "checking" ? "확인하는 중입니다. 아직 바꾸지 않았습니다." : text === initial ? "고치면 여기에 바뀌는 곳이 나옵니다." : "고치기를 멈추면 확인합니다."}</p>
          )}
          {result && result.more > 0 ? <p className={WARN}>바뀌는 곳이 많아 {result.more}곳은 표시하지 않았습니다.</p> : null}
        </section>
        <section aria-label="검사" className={CARD}>
          <h4 className="text-base font-bold text-ink">검사</h4>
          {state.at === "edit" && state.message ? (
            <p role="alert" className="flex items-start gap-2 font-semibold break-words text-st-error">
              <ErrorIcon width={15} height={15} className="mt-0.5 shrink-0" />
              {state.message}
            </p>
          ) : result ? (
            <ul className="flex flex-col gap-1.5">
              <li className="flex items-start gap-2 text-ink-2">
                <CheckIcon width={15} height={15} className="mt-0.5 shrink-0 text-st-healthy" />
                권한과 정책 통과
              </li>
              {warns.map((w) => (
                <li key={w} className={`flex items-start gap-2 ${WARN}`}>
                  <WarnIcon width={15} height={15} className="mt-0.5 shrink-0" />
                  {w}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-ink-3">권한과 정책, Argo CD 관리 여부를 서버에서 확인합니다.</p>
          )}
        </section>
        {result?.impact ? <ImpactList impact={result.impact} creating={false} /> : null}
        {gitops ? (
          <p className="text-xs text-ink-3">
            Argo CD 가 관리하는 리소스라 저장소를 고쳐야 남습니다. 수정안으로 만들면 챗봇이 저장소의 파일에 같은 변경을 넣은 PR 을 만듭니다.
            {fixBody ? "" : " 바뀌는 곳이 모두 보이지 않거나 이 종류는 수정안으로 만들 수 없어 바로 수정만 됩니다."}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {busy ? <span className="text-ink-2">수정하는 중입니다.</span> : null}
          {!busy ? (
            <button type="button" onClick={onClose} className={BUTTON}>
              취소
            </button>
          ) : null}
          {state.at === "ready" && gitops && fixBody ? (
            <>
              <button type="button" onClick={() => void run(state.object)} className={BUTTON}>
                바로 수정
              </button>
              <RequestFix body={fixBody} label="수정안으로 만들기" why="저장소의 파일에 이 변경을 넣는 PR 을 챗봇이 만듭니다. 병합 전에는 아무것도 바뀌지 않습니다." />
            </>
          ) : state.at === "ready" ? (
            <button type="button" onClick={() => void run(state.object)} className={PRIMARY}>
              수정하기
            </button>
          ) : !busy ? (
            <button type="button" onClick={() => void check()} disabled={state.at === "checking"} className={`${PRIMARY} disabled:opacity-60`}>
              확인하기
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
