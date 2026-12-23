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

type State = { at: "edit"; message?: string } | { at: "checking" } | { at: "ready"; object: object; result: EditResult } | { at: "running" } | { at: "done"; rolls: boolean };

const MAX_BYTES = 1024 * 1024; // 서버와 같다. 원본과 고친 것을 함께 보낸다
const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised";
const PRIMARY = "inline-flex h-9 items-center rounded-md bg-primary px-3.5 text-sm font-bold text-primary-ink hover:opacity-90";
const NETWORK: ReadonlySet<string> = new Set(["Service", "NetworkPolicy"]);
const WARN = "font-semibold text-st-degraded";
const ADVICE_KINDS: ReadonlySet<string> = new Set(["Pod", "Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "CronJob"]);

function Value({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="min-w-0">
      <p className="mb-1 text-xs font-bold text-ink-2">{label}</p>
      <pre tabIndex={0} aria-label={label} className="max-h-[200px] overflow-auto rounded-md border border-line bg-sunken p-2 font-mono text-xs break-all whitespace-pre-wrap text-ink">
        {value === undefined ? "(없음)" : typeof value === "string" ? value || "(빈 값)" : JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

/**
 * 읽은 YAML 을 고친다. 서버가 먼저 확인하고(dry-run), 바뀌는 필드를 본 뒤 한 번 더 눌러야 바꾼다.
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
  const check = async () => {
    const mine = new AbortController();
    request.current = mine;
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
  return (
    <section aria-label="YAML 수정" className="flex min-h-0 flex-1 flex-col gap-3 text-sm text-ink">
      {state.at === "ready" ? (
        <>
          <p className="break-all">
            {kind}{" "}
            <b>
              {namespace}/{name}
            </b>
            에서 <b className="tnum">{state.result.changes.length + state.result.more}</b>곳을 바꿉니다.
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-ink-2">
            {state.result.rolls ? <li className={WARN}>Pod 템플릿이 바뀝니다. 업데이트 방식에 따라 Pod가 새로 만들어질 수 있습니다.</li> : null}
            {NETWORK.has(kind) ? <li className={WARN}>연결되던 통신이 끊기거나 막던 통신이 열릴 수 있습니다.</li> : null}
            {state.result.argocd ? <li>Argo CD가 관리합니다. 자동 복구(selfHeal)가 켜져 있으면 Git의 내용으로 되돌아갈 수 있습니다.</li> : null}
          </ul>
          {state.result.impact ? <ImpactList impact={state.result.impact} creating={false} /> : null}
          <ul aria-label="바뀌는 곳" className="flex flex-col divide-y divide-line rounded-md border border-line bg-surface">
            {state.result.changes.map((c) => (
              <li key={c.path} className="flex flex-col gap-2 p-3">
                <code className="font-mono text-xs font-bold break-all text-ink">{c.path}</code>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Value label="바꾸기 전" value={c.before} />
                  <Value label="바꾼 후" value={c.after} />
                </div>
              </li>
            ))}
          </ul>
          {state.result.more > 0 ? <p className={WARN}>바뀌는 곳이 많아 {state.result.more}곳은 표시하지 않았습니다.</p> : null}
        </>
      ) : (
        <>
          <p className="text-ink-2">
            spec, 라벨, 어노테이션만 고칠 수 있습니다.
            {masked > 0 ? " <가림>은 그대로 두면 지금 값을 유지합니다. 바꾸려면 새 값으로 모두 바꾸세요." : ""}
          </p>
          <YamlEditor
            label={`${name} YAML 수정`}
            value={text}
            readOnly={state.at !== "edit"}
            complete={(doc, pos) => suggestManifest(doc, pos, hints)}
            lint={(doc) => lintManifest(doc, manifestSchema)}
            jump={jump}
            onChange={(v) => {
              setText(v);
              setState({ at: "edit" });
            }}
            className="h-[420px] min-h-[280px] flex-auto"
          />
          <AdvicePanel
            text={text}
            namespace={namespace}
            exists={catalogHas}
            usage={usage}
            readOnly={state.at !== "edit"}
            onJump={(pos) => setJump((j) => ({ pos, n: (j?.n ?? 0) + 1 }))}
            onApply={(fix) => {
              setText(fix(text));
              setState({ at: "edit" });
            }}
          />
          {state.at === "edit" && isNetworkPolicyText(text) ? <PolicyPreview text={text} /> : null}
        </>
      )}
      {state.at === "edit" && state.message ? (
        <p role="alert" className="font-semibold break-words text-st-error">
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
            <button type="button" onClick={() => void run(state.object)} className={PRIMARY}>
              수정하기
            </button>
            <button type="button" onClick={() => setState({ at: "edit" })} className={BUTTON}>
              더 고치기
            </button>
          </>
        ) : (
          <span className="text-ink-2">{state.at === "checking" ? "권한과 정책을 확인하는 중입니다. 아직 바꾸지 않았습니다." : "수정하는 중입니다."}</span>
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
