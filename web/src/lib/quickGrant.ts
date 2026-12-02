import type { AccessGrant, AccessPermission, AccessScope, AccessStatement, GraphResponse } from "../api/types";
import { ANY, fitsResource, sameScope } from "./access";

/** 한 번에 줄 수 있는 권한의 수. 서버(policyMax)와 같다. */
export const QUICK_MAX = 300;

/** 한 번에 고르기의 대상 하나 (네임스페이스는 따로 고른다). name 과 owner 가운데 하나를 쓴다. */
export interface QuickTarget {
  group: string;
  resource: string;
  name?: string;
  /** "그룹/리소스/이름": 이 워크로드가 만든 것 */
  owner?: string;
  /** 화면에 보이는 이름 */
  label: string;
}

export interface QuickInput {
  namespaces: readonly string[];
  targets: readonly QuickTarget[];
  actions: readonly string[];
  expires?: string;
  delegable: boolean;
}

export interface QuickResult {
  statements: AccessStatement[];
  /** 줄 권한의 수 (이미 받은 것은 빼고) */
  count: number;
  /** 동작이 그 종류에 맞지 않아 뺀 조합의 수 */
  skipped: number;
  /** 이미 받은 권한이라 뺀 수 */
  held: number;
}

/** 종류 묶음. 클러스터에 없는 종류는 화면이 뺀다. */
export const KIND_BUNDLES: ReadonlyArray<{ id: string; label: string; hint: string; kinds: readonly string[] }> = [
  {
    id: "app",
    label: "앱 운영에 쓰는 것",
    hint: "워크로드, Pod, Service, Ingress, HPA, PDB, ConfigMap, PVC",
    kinds: [
      "apps/deployments", "apps/statefulsets", "apps/daemonsets", "apps/replicasets", "/pods", "batch/jobs", "batch/cronjobs",
      "/services", "networking.k8s.io/ingresses", "autoscaling/horizontalpodautoscalers", "policy/poddisruptionbudgets", "/configmaps", "/persistentvolumeclaims",
    ],
  },
  { id: "workloads", label: "워크로드", hint: "Deployment, StatefulSet, DaemonSet, ReplicaSet, Pod, Job, CronJob", kinds: ["apps/deployments", "apps/statefulsets", "apps/daemonsets", "apps/replicasets", "/pods", "batch/jobs", "batch/cronjobs"] },
  { id: "network", label: "네트워크", hint: "Service, Ingress, NetworkPolicy, EndpointSlice", kinds: ["/services", "networking.k8s.io/ingresses", "networking.k8s.io/networkpolicies", "discovery.k8s.io/endpointslices"] },
  { id: "config", label: "설정과 저장소", hint: "ConfigMap, PVC", kinds: ["/configmaps", "/persistentvolumeclaims"] },
];

/** 동작 묶음. 앞의 것을 모두 포함한다. 줄 수 없는 동작은 화면이 뺀다. */
export const ACTION_BUNDLES: ReadonlyArray<{ id: string; label: string; hint: string; actions: readonly string[] }> = [
  { id: "view", label: "보기만", hint: "목록, 상태, 이벤트, 변경 이력", actions: ["resource.view", "resource.events", "resource.history"] },
  {
    id: "debug",
    label: "문제 확인",
    hint: "보기 + YAML, 로그, 사용량, ConfigMap 키 이름",
    actions: ["resource.view", "resource.events", "resource.history", "resource.yaml.view", "pod.logs", "pod.metrics", "configmap.keys.view"],
  },
  {
    id: "operate",
    label: "운영",
    hint: "문제 확인 + 재시작, 크기 조정",
    actions: ["resource.view", "resource.events", "resource.history", "resource.yaml.view", "pod.logs", "pod.metrics", "configmap.keys.view", "workload.restart", "workload.scale"],
  },
  {
    id: "develop",
    label: "개발",
    hint: "운영 + YAML 수정, 만들기, 터미널, ConfigMap 값 보기·수정",
    actions: [
      "resource.view", "resource.events", "resource.history", "resource.yaml.view", "pod.logs", "pod.metrics", "configmap.keys.view", "workload.restart", "workload.scale",
      "resource.patch", "resource.create", "pod.exec", "configmap.values.view", "configmap.values.edit",
    ],
  },
];

const splitKind = (v: string) => {
  const slash = v.indexOf("/");
  return { group: v.slice(0, slash), resource: v.slice(slash + 1) };
};

/** 대상 하나에 동작 하나를 줄 때의 범위들. 맞지 않으면 빈 목록. "모든 종류" 는 그 동작이 쓰는 종류로 나눈다. */
function scopesFor(p: AccessPermission, t: QuickTarget, namespace: string): AccessScope[] {
  const base = (group: string, resource: string): AccessScope => ({
    namespace,
    group,
    resource,
    ...(t.owner ? { owner: t.owner, name: "" } : { name: t.name || ANY }),
    ...(p.keyed ? { key: ANY } : {}),
  });
  if (p.keyed && t.owner) return []; // 키를 나누는 동작은 워크로드로 좁힐 수 없다
  if (t.resource === ANY) {
    if (p.resources.length === 0) return [base(ANY, ANY)];
    return p.resources.map((r) => {
      const { group, resource } = splitKind(r);
      return base(group, resource);
    });
  }
  return fitsResource(p, `${t.group}/${t.resource}`) ? [base(t.group, t.resource)] : [];
}

const scopeKey = (s: AccessScope) => JSON.stringify([s.namespace, s.group, s.resource, s.name, s.owner ?? "", s.key ?? ""]);

/**
 * 고른 네임스페이스 × 대상 × 동작을 정책으로 만든다. 같은 동작들을 받는 범위끼리 한 묶음이 된다.
 * 맞지 않는 조합과 이미 받은 권한은 빼고 센다.
 */
export function buildQuick(input: QuickInput, catalog: readonly AccessPermission[], existing: readonly AccessGrant[] = []): QuickResult {
  const byScope = new Map<string, { scope: AccessScope; actions: Set<string> }>();
  let skipped = 0;
  let held = 0;
  for (const id of input.actions) {
    const p = catalog.find((v) => v.id === id);
    if (!p) continue;
    for (const t of input.targets) {
      for (const namespace of input.namespaces) {
        const scopes = scopesFor(p, t, namespace);
        if (scopes.length === 0) skipped++;
        for (const scope of scopes) {
          if (existing.some((g) => g.permission === id && sameScope(g.scope, scope))) {
            held++;
            continue;
          }
          const key = scopeKey(scope);
          const entry = byScope.get(key) ?? { scope, actions: new Set<string>() };
          entry.actions.add(id);
          byScope.set(key, entry);
        }
      }
    }
  }
  // 같은 동작들을 받는 범위를 한 묶음으로. 키를 나누는 동작은 범위의 모양이 같으므로 함께 있어도 된다.
  const groups = new Map<string, { actions: string[]; resources: AccessScope[] }>();
  let count = 0;
  for (const { scope, actions } of byScope.values()) {
    const list = [...actions].sort();
    const key = list.join(",");
    const g = groups.get(key) ?? { actions: list, resources: [] };
    g.resources.push(scope);
    groups.set(key, g);
    count += list.length;
  }
  const statements = [...groups.values()].map((g) => ({
    actions: g.actions,
    resources: g.resources,
    delegable: input.delegable,
    ...(input.expires ? { expires: input.expires } : {}),
  }));
  return { statements, count, skipped, held };
}

/** 워크로드가 만드는 것의 종류. 만든 것이 다시 만든 것(Pod)도 들어간다. */
export function ownedKinds(workload: string): string[] {
  switch (workload) {
    case "apps/deployments":
      return ["apps/replicasets", "/pods"];
    case "batch/cronjobs":
      return ["batch/jobs", "/pods"];
    default:
      return ["/pods"];
  }
}

export interface Related {
  kind: string;
  /** "그룹/리소스" */
  resource: string;
  name: string;
  /** 어떻게 이어졌나 */
  via: string;
}

const EDGE_TEXT: Record<string, string> = {
  selects: "Pod를 고름",
  uses: "Pod가 씀",
  scales: "크기를 정함",
  routes: "통신을 보냄",
  protects: "지킴",
  refers: "가리킴",
  binds: "연결됨",
  runsOn: "",
  owns: "",
};

/**
 * 관계 그래프에서 워크로드와 이어진 것을 찾는다: 워크로드와 그것이 만든 것(소유 관계로 이어진 것)에 닿는 Service, ConfigMap, HPA 등.
 * Service 로 통신을 보내는 Ingress 처럼 한 단계 더 건너 이어진 것도 넣는다. 만든 것(ReplicaSet, Pod)과 Node 는 넣지 않는다.
 */
export function relatedTo(graph: GraphResponse, kind: string, name: string, kindToResource: (kind: string) => string | undefined): Related[] {
  const root = graph.nodes.find((n) => n.kind === kind && n.name === name);
  if (!root) return [];
  const byId = new Map(graph.nodes.map((n) => [n.uid, n]));
  const family = new Set([root.uid]);
  // 소유 관계로 내려간다 (Deployment → ReplicaSet → Pod).
  for (let changed = true; changed; ) {
    changed = false;
    for (const e of graph.edges) {
      if (e.type === "owns" && family.has(e.source) && !family.has(e.target)) {
        family.add(e.target);
        changed = true;
      }
    }
  }
  const found = new Map<string, Related>();
  const add = (uid: string, via: string) => {
    const n = byId.get(uid);
    if (!n || family.has(uid) || n.kind === "Node" || found.has(uid)) return;
    const resource = kindToResource(n.kind);
    if (!resource) return;
    found.set(uid, { kind: n.kind, resource, name: n.name, via });
  };
  for (const e of graph.edges) {
    if (e.type === "owns" || e.type === "runsOn") continue;
    if (family.has(e.source)) add(e.target, EDGE_TEXT[e.type] ?? e.type);
    if (family.has(e.target)) add(e.source, EDGE_TEXT[e.type] ?? e.type);
  }
  // 한 단계 더: 찾은 Service 로 통신을 보내는 것 (Ingress, HTTPRoute 등).
  const services = [...found.entries()].filter(([, r]) => r.kind === "Service").map(([uid]) => uid);
  for (const e of graph.edges) {
    if (e.type === "routes" && services.includes(e.target)) add(e.source, "Service로 통신을 보냄");
  }
  return [...found.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}
