import { useQuery } from "@tanstack/react-query";
import { catalogKindsQuery, graphQuery } from "../api/queries";
import type { AccessGrant, AccessPermission, CatalogKind } from "../api/types";
import { ANY } from "./access";
import { buildQuick, ownedKinds, relatedTo, type QuickResult, type QuickTarget, type Related } from "./quickGrant";

/** 앱 하나를 고를 때 쓸 수 있는 워크로드. */
export const APP_WORKLOADS = ["apps/deployments", "apps/statefulsets", "apps/daemonsets", "batch/cronjobs", "batch/jobs"] as const;

export interface QuickState {
  namespaces: string[];
  /** kinds: 종류로 고른다. app: 앱 하나와 연결된 것을 고른다 */
  how: "kinds" | "app";
  /** "그룹/리소스" 또는 "*" */
  kinds: string[];
  /** 종류로 고를 때의 이름. 비우면 모든 이름 */
  name: string;
  workload: string;
  app: string;
  /** 앱이 만든 ReplicaSet, Pod 도 */
  owned: boolean;
  /** 이어진 것 가운데 뺀 것 ("그룹/리소스/이름") */
  skip: string[];
  actions: string[];
  expires: string;
  delegable: boolean;
}

export const emptyQuick = (): QuickState => ({
  namespaces: [],
  how: "kinds",
  kinds: [],
  name: "",
  workload: "apps/deployments",
  app: "",
  owned: true,
  skip: [],
  actions: [],
  expires: "",
  delegable: false,
});

export const relatedKey = (r: Related) => `${r.resource}/${r.name}`;

export interface QuickDerived {
  /** 고를 수 있는 종류 (네임스페이스가 있고 수집하는 것) */
  listed: CatalogKind[];
  kindLabel: (v: string) => string;
  /** 앱을 고를 수 있는 하나의 네임스페이스 */
  single: string | null;
  related: Related[];
  relatedLoading: boolean;
  targets: QuickTarget[];
  result: QuickResult;
}

const split = (v: string) => ({ group: v.slice(0, v.indexOf("/")), resource: v.slice(v.indexOf("/") + 1) });

/** 한 번에 고르기에서 고른 것을 대상과 정책으로 푼다. 관계 그래프는 앱을 고를 때만 받는다. */
export function useQuickGrant(state: QuickState, catalog: readonly AccessPermission[], existing: readonly AccessGrant[]): QuickDerived {
  const kinds = useQuery(catalogKindsQuery());
  const listed = (kinds.data?.items ?? []).filter((k) => k.access !== "excluded" && k.namespaced);
  const find = (v: string) => listed.find((k) => `${k.group}/${k.resource}` === v);
  const kindLabel = (v: string) => (v === ANY ? "모든 종류" : (find(v)?.kind ?? v));
  const only = state.namespaces.length === 1 ? state.namespaces[0] : undefined;
  const single = only && !only.includes(ANY) ? only : null;
  const appKind = find(state.workload)?.kind ?? "";
  const wantGraph = state.how === "app" && single !== null && state.app !== "" && appKind !== "";
  const graph = useQuery({ ...graphQuery(single, null, false), enabled: wantGraph, refetchInterval: false });
  const toResource = (kind: string) => {
    const k = listed.find((v) => v.kind === kind);
    return k ? `${k.group}/${k.resource}` : undefined;
  };
  const related = wantGraph && graph.data ? relatedTo(graph.data, appKind, state.app, toResource) : [];

  let targets: QuickTarget[] = [];
  let namespaces: readonly string[] = state.namespaces;
  if (state.how === "kinds") {
    targets = state.kinds.map((v) =>
      v === ANY ? { group: ANY, resource: ANY, name: state.name.trim() || ANY, label: "모든 종류" } : { ...split(v), name: state.name.trim() || ANY, label: kindLabel(v) },
    );
  } else {
    namespaces = single ? [single] : [];
    if (state.app) {
      targets.push({ ...split(state.workload), name: state.app, label: `${appKind} ${state.app}` });
      if (state.owned) {
        for (const v of ownedKinds(state.workload)) targets.push({ ...split(v), owner: `${state.workload}/${state.app}`, label: `${state.app}이(가) 만든 ${kindLabel(v)}` });
      }
      for (const r of related) {
        if (!state.skip.includes(relatedKey(r))) targets.push({ ...split(r.resource), name: r.name, label: `${r.kind} ${r.name}` });
      }
    }
  }
  const result = buildQuick({ namespaces, targets, actions: state.actions, delegable: state.delegable, ...(state.expires ? { expires: state.expires } : {}) }, catalog, existing);
  return { listed, kindLabel, single, related, relatedLoading: wantGraph && graph.isFetching, targets, result };
}
