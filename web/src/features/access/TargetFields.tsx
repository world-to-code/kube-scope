import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { catalogKindsQuery, catalogMatchQuery, metaQuery } from "../../api/queries";
import type { AccessScope, CatalogKind, CatalogObjectsParams } from "../../api/types";
import { Combobox, type Option } from "../../components/Combobox";
import { ANY, without } from "../../lib/access";
import { CLUSTER_NAMESPACE_PARAM } from "../../lib/kinds";
import { ASSIGN_NS, looksGenerated, UNSET, WORKLOADS } from "../../lib/policy";
import { BUTTON, FIELD } from "./parts";

type How = "all" | "name" | "owner";
const HOW: ReadonlyArray<{ how: How; label: string }> = [
  { how: "owner", label: "워크로드가 만든 것" },
  { how: "name", label: "이름으로" },
  { how: "all", label: "전부" },
];

/** 이름 찾기에 보낼 조건. 네임스페이스에 * 가 섞여 있으면 하나로 좁힐 수 없다. */
function searchIn(namespace: string, resource: string): CatalogObjectsParams {
  const slash = resource.indexOf("/");
  return {
    group: resource.slice(0, slash),
    resource: resource.slice(slash + 1),
    ...(namespace && namespace !== UNSET && namespace !== ASSIGN_NS && !namespace.includes(ANY) ? { namespace } : {}),
    limit: 50,
  };
}

/** 이 범위에 지금 있는 것. 내가 볼 수 있는 것만 나오므로 없다고 단정하지 않는다. */
export function Matches({ scope, kind }: { scope: AccessScope; kind: CatalogKind | undefined }) {
  const partial = (scope.namespace !== ANY && scope.namespace.includes(ANY)) || scope.namespace === ASSIGN_NS;
  const ready = kind !== undefined && !partial && scope.namespace !== UNSET && (Boolean(scope.name) || Boolean(scope.owner && !scope.owner.endsWith("/")));
  const found = useQuery(
    catalogMatchQuery(
      {
        group: scope.group,
        resource: scope.resource,
        ...(scope.namespace === ANY ? {} : { namespace: scope.namespace || CLUSTER_NAMESPACE_PARAM }),
        ...(scope.owner ? { owner: scope.owner } : { name: scope.name }),
        limit: 5,
      },
      ready && (scope.namespace !== "" || !kind.namespaced),
    ),
  );
  if (!found.data) return null;
  const names = found.data.items.map((o) => (scope.namespace === ANY && o.namespace ? `${o.namespace}/${o.name}` : o.name));
  return (
    <p className="text-sm break-all text-ink-2">
      {names.length === 0
        ? "지금 내가 볼 수 있는 것 가운데 여기에 맞는 것이 없습니다. 이름을 확인하세요."
        : `지금 맞는 것: ${names.join(", ")}${found.data.nextCursor ? " 외 더 있음" : ""}`}
    </p>
  );
}

/** 대상 하나. 종류, 네임스페이스, 그리고 이름이나 워크로드를 검색해서 고른다. */
export function TargetFields({ scope, keyed, label, assign = false, onChange }: {
  scope: AccessScope;
  keyed: boolean;
  label: string;
  /** 역할을 만들 때: 네임스페이스를 "할당할 때 정함" 으로 둘 수 있다 */
  assign?: boolean;
  onChange: (next: AccessScope) => void;
}) {
  const kinds = useQuery(catalogKindsQuery());
  const meta = useQuery(metaQuery(null));
  const [text, setText] = useState("");
  // 아직 아무것도 고르지 않았을 때만 쓴다. 고른 뒤에는 값에서 정해진다.
  const [empty, setEmpty] = useState<How>("name");
  const how: How = scope.owner ? "owner" : scope.name === ANY ? "all" : scope.name ? "name" : empty;

  const listed = (kinds.data?.items ?? []).filter((k) => k.access !== "excluded"); // 수집하지 않는 종류는 줄 것이 없다
  const resource = scope.resource === ANY && scope.group === ANY ? ANY : scope.resource ? `${scope.group}/${scope.resource}` : "";
  const kind = listed.find((k) => `${k.group}/${k.resource}` === resource);
  const clusterOnly = kind !== undefined && !kind.namespaced;
  const unset = scope.namespace === UNSET;
  const namespace = unset ? "" : scope.namespace === "" ? CLUSTER_NAMESPACE_PARAM : scope.namespace;

  const parts = (scope.owner ?? "").split("/");
  const workload = parts.length === 3 ? `${parts[0]}/${parts[1]}` : "apps/deployments";
  const workloadName = parts[2] ?? "";
  const searching = how === "owner" ? workload : resource;
  const found = useQuery(
    catalogMatchQuery({ ...searchIn(clusterOnly ? "" : scope.namespace, searching), ...(text ? { q: text } : {}) }, how !== "all" && searching !== "" && searching !== ANY),
  );
  const objects = found.data?.items ?? [];
  // 여러 네임스페이스에 같은 이름이 있으면 값이 겹치므로 네임스페이스까지 넣어 구별한다.
  const options: Option[] = objects.map((o) => ({ value: `${o.namespace}/${o.name}`, label: o.name, note: o.namespace }));
  const choose = (v: string): { name: string; namespace: string } => {
    const hit = objects.find((o) => `${o.namespace}/${o.name}` === v);
    return hit ? { name: hit.name, namespace: unset ? hit.namespace : scope.namespace } : { name: v, namespace: scope.namespace };
  };

  const setHow = (next: How) => {
    setEmpty(next);
    setText("");
    const rest = without(scope, "owner");
    onChange(next === "owner" ? { ...rest, name: "", owner: `${workload}/` } : { ...rest, name: next === "all" ? ANY : "" });
  };
  const setResource = (v: string) => {
    const slash = v.indexOf("/");
    const picked = listed.find((k) => `${k.group}/${k.resource}` === v);
    const rest = without(scope, "owner", "key");
    const base = { ...rest, group: v === ANY ? ANY : v.slice(0, slash), resource: v === ANY ? ANY : v.slice(slash + 1) };
    if (picked && !picked.namespaced) onChange({ ...base, namespace: "", name: scope.name });
    else if (clusterOnly) onChange({ ...base, namespace: UNSET, name: scope.name });
    // Pod 는 이름이 계속 바뀌므로 워크로드로 고르는 것이 기본이다.
    else if (v === "/pods" && !scope.name) onChange({ ...base, name: "", owner: scope.owner ?? "apps/deployments/" });
    else onChange({ ...base, name: scope.name, ...(scope.owner ? { owner: scope.owner } : {}) });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1 text-sm font-semibold text-ink-2">
          리소스 종류
          <Combobox
            label={`${label} 리소스 종류`}
            placeholder="Pod, Deployment 등을 검색"
            value={resource}
            loading={kinds.isPending}
            options={[
              { value: ANY, label: "모든 종류", note: "나중에 생기는 것도" },
              ...listed.map((k) => ({ value: `${k.group}/${k.resource}`, label: k.kind, note: k.group || "기본" })),
            ]}
            onChange={setResource}
          />
        </div>
        {clusterOnly ? (
          <p className="self-end pb-2 text-sm text-ink-2">네임스페이스가 없는 종류입니다.</p>
        ) : (
          <div className="flex min-w-0 flex-col gap-1 text-sm font-semibold text-ink-2">
            네임스페이스
            <Combobox
              label={`${label} 네임스페이스`}
              placeholder="검색하거나 team-* 처럼 입력"
              free
              value={namespace}
              options={[
                ...(assign ? [{ value: ASSIGN_NS, label: "할당할 때 정함", note: "역할을 줄 때 고른 네임스페이스" }] : []),
                { value: ANY, label: "모든 네임스페이스", note: "나중에 생기는 것도" },
                ...(resource === ANY || namespace === CLUSTER_NAMESPACE_PARAM ? [{ value: CLUSTER_NAMESPACE_PARAM, label: "클러스터 범위 리소스", note: "Node, PV 등" }] : []),
                ...(meta.data?.namespaces ?? []).filter(Boolean).map((ns) => ({ value: ns, label: ns })),
              ]}
              onChange={(v) => onChange({ ...scope, namespace: v === CLUSTER_NAMESPACE_PARAM ? "" : v || UNSET })}
            />
          </div>
        )}
      </div>

      <div role="radiogroup" aria-label={`${label} 고르는 방법`} className="inline-flex w-fit flex-wrap rounded-md border border-line-strong p-0.5">
        {HOW.filter((h) => h.how !== "owner" || (!clusterOnly && !keyed)).map((h) => (
          <button
            key={h.how}
            type="button"
            role="radio"
            aria-checked={how === h.how}
            onClick={() => setHow(h.how)}
            className={`h-8 rounded px-3 text-sm font-semibold ${how === h.how ? "bg-raised text-ink ring-1 ring-line-strong" : "text-ink-2 hover:bg-raised"}`}
          >
            {h.label}
          </button>
        ))}
      </div>

      {how === "owner" ? (
        <div className="flex flex-col gap-1">
          <div className="grid gap-3 sm:grid-cols-2">
            <select aria-label={`${label} 워크로드 종류`} value={workload} onChange={(e) => onChange({ ...scope, name: "", owner: `${e.target.value}/` })} className={FIELD}>
              {WORKLOADS.some((w) => w.value === workload) ? null : <option value={workload}>{workload}</option>}
              {WORKLOADS.map((w) => (
                <option key={w.value} value={w.value}>
                  {w.label}
                </option>
              ))}
            </select>
            <Combobox
              label={`${label} 워크로드`}
              placeholder="이름의 일부로 검색"
              free
              value={workloadName}
              options={options}
              loading={found.isFetching}
              onSearch={setText}
              onChange={(v) => {
                const { name, namespace: ns } = choose(v);
                onChange({ ...scope, name: "", namespace: ns, owner: `${workload}/${name}` });
              }}
            />
          </div>
          <p className="text-xs text-ink-3">재시작하거나 새 버전을 배포해서 이름이 바뀌어도 이어집니다. 이름이 비슷한 다른 앱은 들어가지 않습니다. 워크로드 자신은 따로 추가하세요.</p>
        </div>
      ) : null}
      {how === "name" ? (
        <div className="flex flex-col gap-1">
          <Combobox
            label={`${label} 이름`}
            placeholder="이름의 일부로 검색하거나 web-* 처럼 입력"
            free
            value={scope.name}
            options={options}
            loading={found.isFetching}
            onSearch={setText}
            onChange={(v) => onChange({ ...scope, ...choose(v) })}
          />
          <p className="text-xs text-ink-3">*는 아무 글자나 뜻합니다. web-* 는 web-admin 처럼 web- 로 시작하는 모든 이름을 포함합니다.</p>
        </div>
      ) : null}
      {looksGenerated(scope) ? (
        <div role="note" className="flex flex-wrap items-center gap-2 rounded-md bg-st-degraded-soft px-3 py-2 text-sm text-ink">
          <p className="min-w-[200px] flex-1">이 Pod가 다시 만들어지면 이름이 바뀌어 권한이 끊깁니다.</p>
          <button type="button" onClick={() => setHow("owner")} className={BUTTON}>
            워크로드로 고르기
          </button>
        </div>
      ) : null}
      {keyed ? (
        <label className="flex min-w-0 flex-col gap-1 text-sm font-semibold text-ink-2">
          ConfigMap 키
          <input value={scope.key ?? ""} maxLength={253} placeholder="app.yaml, app.* 또는 *" onChange={(e) => onChange({ ...scope, key: e.target.value.trim() })} className={`${FIELD} font-normal`} />
        </label>
      ) : null}
      <Matches scope={scope} kind={kind} />
    </div>
  );
}
