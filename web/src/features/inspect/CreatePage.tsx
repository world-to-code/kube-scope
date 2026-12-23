import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ApiError, api } from "../../api/client";
import { namespacesQuery } from "../../api/queries";
import type { CreateResult } from "../../api/types";
import { Combobox } from "../../components/Combobox";
import { EmptyState } from "../../components/States";
import { YamlEditor } from "../../components/YamlEditor";
import { ImpactList } from "./ImpactList";
import { CREATE_KINDS } from "../../lib/changeKinds";
import { createExample, type CreateKind } from "../../lib/createExamples";
import { CLUSTER_NAMESPACE_PARAM } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { PROTECTED } from "../../lib/policy";
import { useUnsaved } from "../../lib/unsaved";
import { useLiveValues } from "../../lib/useLiveValues";
import { suggestManifest, type ManifestHints } from "../../lib/manifestComplete";
import { catalogHas, catalogNames, manifestFacts, manifestSchema } from "../../lib/manifestNames";
import { lintManifest } from "../../lib/manifestLint";
import { isNetworkPolicyText } from "../../lib/reach";
import { PolicyPreview } from "../security/ReachImpact";
import { AdvicePanel } from "./AdvicePanel";

type State = { at: "edit"; message?: string } | { at: "checking" } | { at: "ready"; object: object; result: CreateResult } | { at: "running" } | { at: "done"; result: CreateResult };

const MAX_BYTES = 512 * 1024; // 서버와 같다
const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised";
const PRIMARY = "inline-flex h-9 items-center rounded-md bg-primary px-3.5 text-sm font-bold text-primary-ink hover:opacity-90";
const PODS: ReadonlySet<string> = new Set(["Pod", "Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob"]);
const EFFECT: Record<string, string> = {
  Service: "type이 NodePort나 LoadBalancer면 클러스터 밖에서 접속할 수 있게 될 수 있습니다.",
  NetworkPolicy: "podSelector에 맞는 Pod의 통신이 막힐 수 있습니다.",
  PodDisruptionBudget: "너무 엄격하면 노드를 비울 수 없습니다.",
};

const usable = (namespace: string) => namespace !== "" && namespace !== CLUSTER_NAMESPACE_PARAM && !PROTECTED.includes(namespace);

/** YAML 로 리소스 하나를 만든다. 서버가 먼저 확인하고(dry-run), 한 번 더 눌러야 만든다. 있는 것은 바꾸지 않는다. */
export default function CreatePage() {
  const [url] = useUrlState();
  const live = useLiveValues();
  const namespaces = useQuery(namespacesQuery(null));
  const [search] = useSearchParams();
  const [kind, setKind] = useState<CreateKind>(() => CREATE_KINDS.find((k) => k === search.get("kind")) ?? "Deployment");
  const initial = url.namespace && usable(url.namespace) ? url.namespace : "";
  const [namespace, setNamespace] = useState(initial);
  const [text, setText] = useState(() => createExample(kind, initial));
  const [state, setState] = useState<State>({ at: "edit" });
  const [jump, setJump] = useState<{ pos: number; n: number }>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  useUnsaved(text !== createExample(kind, namespace) && state.at !== "done");

  // 쓰는 자리의 키와 값을 추천한다. 이름은 쓸 때 찾는다 (기록된 것이라 권한으로 걸러진다).
  const hints: ManifestHints = {
    namespaces: (namespaces.data?.items ?? []).map((n) => n.namespace).filter(usable),
    names: catalogNames,
    facts: manifestFacts,
    schema: manifestSchema,
  };

  if (!live) return <EmptyState title="리소스를 만들 수 없습니다" hint="로그인하고 실시간 조회를 켠 설치에서만 만들 수 있습니다." />;

  const example = createExample(kind, namespace);
  const untouched = text === example;
  const editing = state.at === "edit";
  /** 손대지 않은 예시만 바꾼다. 쓰던 글은 버리지 않는다. */
  const pick = (nextKind: CreateKind, nextNamespace: string) => {
    if (untouched) setText(createExample(nextKind, nextNamespace));
    setKind(nextKind);
    setNamespace(nextNamespace);
    setState({ at: "edit" });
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
        next = { at: "edit", message: `YAML 형식이 올바르지 않습니다${line ? ` (${line}번째 줄)` : ""}. 한 번에 하나만 만들 수 있습니다.` };
      } else if (typeof object !== "object" || object === null || Array.isArray(object)) {
        next = { at: "edit", message: "YAML에 리소스 하나가 있어야 합니다." };
      } else if (new Blob([JSON.stringify(object)]).size > MAX_BYTES - 1024) {
        next = { at: "edit", message: "YAML이 512KiB를 넘습니다." };
      } else {
        next = { at: "ready", object, result: await api.createResource({ object, preview: true }, mine.signal) };
      }
    } catch (e) {
      next = { at: "edit", message: e instanceof ApiError ? e.message : "확인하지 못했습니다." };
    }
    if (!mine.signal.aborted) setState(next);
  };
  const run = async (object: object) => {
    setState({ at: "running" });
    try {
      setState({ at: "done", result: await api.createResource({ object }) }); // 실행은 중간에 취소하지 않는다
    } catch (e) {
      setState({ at: "edit", message: e instanceof ApiError ? e.message : "만들어졌는지 확인하지 못했습니다. 다시 하기 전에 목록을 보세요." });
    }
  };

  const options = (namespaces.data?.items ?? []).map((n) => n.namespace).filter(usable).map((n) => ({ value: n, label: n }));
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto bg-surface px-4 py-4 text-sm text-ink sm:px-6">
      {editing ? (
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 font-semibold text-ink-2">
            예시 종류
            <select value={kind} onChange={(e) => pick(e.target.value as CreateKind, namespace)} className="h-9 rounded-md border border-line-strong bg-surface px-2 text-ink">
              {CREATE_KINDS.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          <div className="flex w-60 max-w-full flex-col gap-1 font-semibold text-ink-2">
            예시 네임스페이스
            <Combobox label="예시 네임스페이스" value={namespace} options={options} onChange={(n) => pick(kind, n)} placeholder="네임스페이스 찾기" />
          </div>
          {untouched ? null : (
            <button type="button" onClick={() => setText(example)} className={BUTTON}>
              고른 예시로 바꾸기
            </button>
          )}
          <p className="basis-full text-ink-3">{untouched ? "이름과 이미지를 바꿔서 쓰세요." : "YAML을 고쳤습니다. 종류나 네임스페이스를 골라도 고친 내용은 그대로입니다."}</p>
        </div>
      ) : null}
      {state.at === "ready" ? (
        <div className="flex flex-col gap-2">
          <p className="break-all">
            {state.result.kind}{" "}
            <b>
              {state.result.namespace}/{state.result.name}
            </b>
            을(를) 만듭니다.
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-5 font-semibold text-st-degraded">
            {PODS.has(state.result.kind) ? <li>적은 이미지를 이 네임스페이스에서 실행합니다. 믿을 수 있는 이미지인지 확인하세요.</li> : null}
            {EFFECT[state.result.kind] ? <li>{EFFECT[state.result.kind]}</li> : null}
          </ul>
          {state.result.impact ? <ImpactList impact={state.result.impact} creating /> : null}
        </div>
      ) : null}
      {state.at === "done" ? (
        <div className="flex flex-col items-start gap-3">
          <p role="status" className="font-semibold break-all text-st-healthy">
            {state.result.kind} {state.result.namespace}/{state.result.name}을(를) 만들었습니다. 목록에는 잠시 뒤에 나타납니다.
          </p>
          <div className="flex flex-wrap gap-2">
            <Link to={{ pathname: "/explore", search: carrySearch({ ...url, at: null, namespace: state.result.namespace }) }} className={BUTTON}>
              네임스페이스 보기
            </Link>
            <button type="button" onClick={() => setState({ at: "edit" })} className={BUTTON}>
              하나 더 만들기
            </button>
          </div>
        </div>
      ) : (
        <>
          <YamlEditor
            label="만들 YAML"
            value={text}
            readOnly={!editing}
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
            namespace={namespace || undefined}
            exists={catalogHas}
            readOnly={!editing}
            onJump={(pos) => setJump((j) => ({ pos, n: (j?.n ?? 0) + 1 }))}
            onApply={(fix) => {
              setText(fix(text));
              setState({ at: "edit" });
            }}
          />
          {editing && isNetworkPolicyText(text) ? <PolicyPreview text={text} /> : null}
        </>
      )}
      {editing && state.message ? (
        <p role="alert" className="font-semibold break-words text-st-error">
          {state.message}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {editing ? (
          <button type="button" onClick={() => void check()} className={PRIMARY}>
            확인하기
          </button>
        ) : state.at === "ready" ? (
          <>
            <button type="button" onClick={() => void run(state.object)} className={PRIMARY}>
              만들기
            </button>
            <button type="button" onClick={() => setState({ at: "edit" })} className={BUTTON}>
              더 고치기
            </button>
          </>
        ) : state.at === "done" ? null : (
          <span className="text-ink-2">{state.at === "checking" ? "권한과 정책을 확인하는 중입니다. 아직 만들지 않았습니다." : "만드는 중입니다."}</span>
        )}
      </div>
    </div>
  );
}
