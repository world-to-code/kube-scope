import { useEffect, useEffectEvent, useRef, useState } from "react";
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
import { CreateAsFix } from "./CreateAsFix";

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

  // 쓰다가 1초 멈추면 서버에 확인(dry-run)한다. 손대지 않은 예시는 묻지 않는다.
  const touched = text !== createExample(kind, namespace);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // 쓰는 자리의 키와 값을 추천한다. 이름은 쓸 때 찾는다 (기록된 것이라 권한으로 걸러진다).
  const hints: ManifestHints = {
    namespaces: (namespaces.data?.items ?? []).map((n) => n.namespace).filter(usable),
    names: catalogNames,
    facts: manifestFacts,
    schema: manifestSchema,
  };

  const check = async () => {
    clearTimeout(timer.current); // 눌러서 확인하면 기다리던 자동 확인은 하지 않는다
    request.current?.abort();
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
  const autoCheck = useEffectEvent(() => void check());
  useEffect(() => {
    if (!touched) return;
    timer.current = setTimeout(autoCheck, 1000);
    return () => clearTimeout(timer.current);
  }, [text, touched]);

  if (!live) return <EmptyState title="리소스를 만들 수 없습니다" hint="로그인하고 실시간 조회를 켠 설치에서만 만들 수 있습니다." />;

  const example = createExample(kind, namespace);
  const untouched = text === example;
  // 확인하는 동안과 확인한 뒤에도 고칠 수 있다. 고치면 다시 확인한다
  const editing = state.at === "edit" || state.at === "checking" || state.at === "ready";
  /** 손대지 않은 예시만 바꾼다. 쓰던 글은 버리지 않는다. */
  const pick = (nextKind: CreateKind, nextNamespace: string) => {
    if (untouched) setText(createExample(nextKind, nextNamespace));
    setKind(nextKind);
    setNamespace(nextNamespace);
    setState({ at: "edit" });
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
  if (state.at === "done")
    return (
      <div className="flex h-full min-h-0 flex-col items-start gap-3 overflow-y-auto bg-surface px-4 py-4 text-sm text-ink sm:px-6">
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
    );
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto bg-surface px-4 py-4 text-sm text-ink sm:px-6">
      {/* 머리: 왼쪽 안내, 오른쪽 예시 고르기 */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-ink">YAML 로 리소스를 만듭니다</h2>
          <p className="text-ink-3">{untouched ? "이름과 이미지를 바꿔서 쓰세요. 쓰다가 멈추면 권한과 정책을 바로 확인합니다." : "고친 내용은 예시를 바꿔도 그대로입니다."}</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 font-semibold text-ink-2">
            예시 종류
            <select value={kind} disabled={!editing} onChange={(e) => pick(e.target.value as CreateKind, namespace)} className="h-9 rounded-md border border-line-strong bg-surface px-2 text-ink">
              {CREATE_KINDS.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          <div className="flex w-52 max-w-full flex-col gap-1 font-semibold text-ink-2">
            예시 네임스페이스
            <Combobox label="예시 네임스페이스" value={namespace} options={options} onChange={(n) => pick(kind, n)} placeholder="네임스페이스 찾기" />
          </div>
          {untouched || !editing ? null : (
            <button type="button" onClick={() => setText(example)} className={BUTTON}>
              고른 예시로 바꾸기
            </button>
          )}
        </div>
      </div>
      {/* 왼쪽 편집기, 오른쪽 추천 · 검사 · 영향 (쳐 가면서 바뀐다) */}
      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(320px,1fr)]">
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
          className="h-[480px] min-h-[280px] lg:h-full"
        />
        <div className="flex min-w-0 flex-col gap-3">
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
          <section aria-label="검사" className="flex flex-col gap-2 rounded-lg border border-line p-3">
            <h3 className="text-sm font-bold text-ink">검사</h3>
            {state.at === "checking" ? (
              <p className="text-ink-2">권한과 정책을 확인하는 중입니다. 아직 만들지 않았습니다.</p>
            ) : state.at === "running" ? (
              <p className="text-ink-2">만드는 중입니다.</p>
            ) : state.at === "ready" ? (
              <>
                <p className="break-all">
                  권한 있음 · {state.result.kind}{" "}
                  <b>
                    {state.result.namespace}/{state.result.name}
                  </b>
                  을(를) 만들 수 있습니다.
                </p>
                <ul className="flex list-disc flex-col gap-1 pl-5 font-semibold text-st-degraded">
                  {PODS.has(state.result.kind) ? <li>적은 이미지를 이 네임스페이스에서 실행합니다. 믿을 수 있는 이미지인지 확인하세요.</li> : null}
                  {EFFECT[state.result.kind] ? <li>{EFFECT[state.result.kind]}</li> : null}
                </ul>
              </>
            ) : state.message ? (
              <p role="alert" className="font-semibold break-words text-st-error">
                {state.message}
              </p>
            ) : (
              <p className="text-ink-3">{untouched ? "예시를 고치면 확인합니다." : "멈추면 확인합니다."}</p>
            )}
          </section>
          {state.at === "ready" && state.result.impact ? (
            <section aria-label="영향" className="rounded-lg border border-line p-3">
              <h3 className="mb-2 text-sm font-bold text-ink">영향</h3>
              <ImpactList impact={state.result.impact} creating />
            </section>
          ) : null}
          {state.at === "ready" ? <CreateAsFix result={state.result} text={text} /> : null}
          {editing && isNetworkPolicyText(text) ? <PolicyPreview text={text} /> : null}
          <div className="mt-auto flex flex-wrap items-center justify-end gap-2">
            {state.at === "edit" ? (
              <button type="button" onClick={() => void check()} className={BUTTON}>
                확인하기
              </button>
            ) : null}
            <button type="button" disabled={state.at !== "ready"} onClick={() => state.at === "ready" && void run(state.object)} className={`${PRIMARY} disabled:cursor-default disabled:opacity-40`}>
              만들기
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
