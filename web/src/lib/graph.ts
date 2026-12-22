import type { GraphEdge, GraphNode, Kind, Status } from "../api/types";
import { lensKindsOf } from "./lens";
import { isProblem, statusRank } from "./status";

/** 전체 그림에서는 숨기고, 리소스 하나를 자세히 볼 때 나오는 종류. */
export const DETAIL_KINDS: ReadonlySet<Kind> = new Set<Kind>(["Endpoints", "EndpointSlice", "ConfigMap", "ServiceAccount", "PersistentVolumeClaim", "PersistentVolume", "PodDisruptionBudget"]);
/** 그래프에 이을 관계가 없는 종류. 관계는 상세의 관련 리소스에만 나온다. */
export const UNLINKED_KINDS: ReadonlySet<Kind> = new Set<Kind>(["ResourceQuota", "LimitRange", "PriorityClass", "StorageClass", "VolumeAttachment", "IngressClass", "GatewayClass"]);
/** 끝난 Workflow 는 Pod 없이 쌓이므로 넣지 않는다 (Pod 가 있으면 이어져서 보인다). 이 중 하나라도 이어져 있으면 "연결된" 묶음으로 본다. 네임스페이스를 고르면 Gateway 쪽에는 Pod 가 없어, 들어오는 경로도 여기에 넣는다. */
const MAIN_KINDS: ReadonlySet<Kind> = new Set<Kind>(["Pod", "Deployment", "ReplicaSet", "StatefulSet", "DaemonSet", "Job", "CronJob", "Gateway", "HTTPRoute", "GRPCRoute", "Cluster", "InferenceService", ...lensKindsOf(["route", "deploy", "serverless", "data"])]);

export interface GraphFilterOptions {
  /** 자식 Pod 이 없는 ReplicaSet 을 숨긴다 (롤아웃이 남긴 빈 RS). 문제 상태인 RS 는 남긴다. */
  hideEmptyReplicaSets: boolean;
  /** 워크로드나 Pod 와 이어지지 않은 리소스(안 쓰는 ConfigMap, PVC-PV 등)를 숨긴다. 문제 상태인 것은 남긴다. */
  hideIsolated: boolean;
  /** 이어져 있어도 세부 종류(DETAIL_KINDS)면 숨긴다. 문제 상태인 것은 남긴다. */
  hideDetails?: boolean;
  /** 집중해서 보는 리소스. 무엇을 숨기든 이것은 남긴다. */
  keep?: string | null;
}

export interface FilteredGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  hiddenReplicaSets: number;
  hiddenIsolated: number;
  hiddenDetails: number;
  /** 네임스페이스마다 숨긴, 연결 없는 리소스 수 */
  isolatedByNamespace: ReadonlyMap<string, number>;
}

export function filterGraph(nodes: readonly GraphNode[], edges: readonly GraphEdge[], opts: GraphFilterOptions): FilteredGraph {
  const byUid = new Map<string, GraphNode>();
  for (const n of nodes) byUid.set(n.uid, n);
  const pinned = (n: GraphNode) => isProblem(n.status) || n.uid === opts.keep;

  const hidden = new Set<string>();
  let hiddenReplicaSets = 0;
  let hiddenDetails = 0;

  // Service 와 이름이 같은 Endpoints 는 EndpointSlice 와 내용이 같은 옛 형식이라 그래프에서는 늘 뺀다 (목록과 표에는 있다).
  const services = new Set(nodes.filter((n) => n.kind === "Service").map((n) => `${n.namespace}/${n.name}`));
  for (const n of nodes) {
    if (n.kind === "Endpoints" && services.has(`${n.namespace}/${n.name}`) && !pinned(n)) {
      hidden.add(n.uid);
      hiddenDetails += 1;
    }
  }

  // Namespace 는 그 안의 것을 담는 상자로 그린다. 표에는 있다. 지워지는 중이어도 상자가 따로 생기지 않게 늘 뺀다.
  for (const n of nodes) if (n.kind === "Namespace" && n.uid !== opts.keep) hidden.add(n.uid);

  if (opts.hideEmptyReplicaSets) {
    const hasPod = new Set<string>();
    for (const e of edges) {
      if (e.type === "owns" && byUid.get(e.target)?.kind === "Pod") hasPod.add(e.source);
    }
    for (const n of nodes) {
      if (n.kind === "ReplicaSet" && !hasPod.has(n.uid) && !pinned(n)) {
        hidden.add(n.uid);
        hiddenReplicaSets += 1;
      }
    }
  }

  // 양 끝이 모두 남아 있는 간선만 유효하다 (응답에 없는 노드를 가리키는 간선도 여기서 걸러진다).
  const visibleEdges = () => edges.filter((e) => byUid.has(e.source) && byUid.has(e.target) && !hidden.has(e.source) && !hidden.has(e.target));

  let hiddenIsolated = 0;
  const isolatedByNamespace = new Map<string, number>();
  if (opts.hideIsolated) {
    // 워크로드와 Pod 에서 관계를 따라가며 닿는 것이 "연결된" 것이다. Node 는 모두가 모이는 곳이라 건너가지 않는다.
    const next = new Map<string, string[]>();
    const link = (from: string, to: string) => {
      const list = next.get(from);
      if (list) list.push(to);
      else next.set(from, [to]);
    };
    for (const e of visibleEdges()) {
      if (byUid.get(e.source)?.kind === "Node" || byUid.get(e.target)?.kind === "Node") continue;
      link(e.source, e.target);
      link(e.target, e.source);
    }
    const reached = new Set<string>();
    const stack = nodes.filter((n) => MAIN_KINDS.has(n.kind) && !hidden.has(n.uid)).map((n) => n.uid);
    while (stack.length > 0) {
      const uid = stack.pop() as string;
      if (reached.has(uid)) continue;
      reached.add(uid);
      stack.push(...(next.get(uid) ?? []));
    }
    for (const n of nodes) {
      if (n.kind === "Node" || hidden.has(n.uid) || reached.has(n.uid) || pinned(n)) continue;
      hidden.add(n.uid);
      hiddenIsolated += 1;
      isolatedByNamespace.set(n.namespace, (isolatedByNamespace.get(n.namespace) ?? 0) + 1);
    }
  }

  if (opts.hideDetails) {
    // 연결 없는 것까지 보기로 했으면 그 안의 세부 종류는 남긴다. 숨기면 볼 길이 없다.
    const linked = new Set(visibleEdges().flatMap((e) => [e.source, e.target]));
    for (const n of nodes) {
      if (!DETAIL_KINDS.has(n.kind) || hidden.has(n.uid) || pinned(n) || (!opts.hideIsolated && !linked.has(n.uid))) continue;
      hidden.add(n.uid);
      hiddenDetails += 1;
    }
  }

  return {
    nodes: hidden.size === 0 ? [...nodes] : nodes.filter((n) => !hidden.has(n.uid)),
    edges: visibleEdges(),
    hiddenReplicaSets,
    hiddenIsolated,
    hiddenDetails,
    isolatedByNamespace,
  };
}

/**
 * 리소스 하나와 이어진 것만 고른다.
 * 아래로 거느린 것과 그 Pod, Pod 의 소유 사슬, Pod 를 고르는 Service 와 그 EndpointSlice,
 * Pod 가 쓰는 PVC·ConfigMap 과 PV, Pod 가 있는 Node 까지다. 같은 ConfigMap 을 쓰는 다른 워크로드로는 번지지 않는다.
 * (ConfigMap·PVC·Service·Node 를 고르면 그것을 쓰거나 그것에 속한 Pod 에서 시작한다.)
 */
export function focusGraph(nodes: readonly GraphNode[], edges: readonly GraphEdge[], uid: string): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const byUid = new Map(nodes.map((n) => [n.uid, n]));
  const start = byUid.get(uid);
  if (!start) return { nodes: [], edges: [] };
  const out = new Map<string, GraphEdge[]>();
  const into = new Map<string, GraphEdge[]>();
  const push = (m: Map<string, GraphEdge[]>, k: string, e: GraphEdge) => {
    const list = m.get(k);
    if (list) list.push(e);
    else m.set(k, [e]);
  };
  for (const e of edges) {
    if (!byUid.has(e.source) || !byUid.has(e.target)) continue;
    push(out, e.source, e);
    push(into, e.target, e);
  }
  const kept = new Set<string>([uid]);
  const targets = (id: string, type: GraphEdge["type"]) => (out.get(id) ?? []).filter((e) => e.type === type).map((e) => e.target);
  const sources = (id: string, type: GraphEdge["type"]) => (into.get(id) ?? []).filter((e) => e.type === type).map((e) => e.source);
  const addDown = (id: string) => {
    const stack = [id];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const cur = stack.pop() as string;
      if (seen.has(cur)) continue;
      seen.add(cur);
      kept.add(cur);
      stack.push(...targets(cur, "owns"));
    }
  };
  const addUp = (id: string) => {
    const stack = [...sources(id, "owns")];
    while (stack.length > 0) {
      const cur = stack.pop() as string;
      if (kept.has(cur) || byUid.get(cur)?.kind === "Node") continue;
      kept.add(cur);
      stack.push(...sources(cur, "owns"));
    }
  };

  addDown(uid);
  addUp(uid);
  // EndpointSlice → 그 Service, PV → 그 PVC 로 한 걸음 옮긴 뒤 Pod 를 찾는다.
  // HPA 는 늘리고 줄이는 워크로드에서, Gateway·HTTPRoute·Ingress 는 보내는 Service 에서 이어 간다.
  for (const t of targets(uid, "scales")) {
    addDown(t);
    addUp(t);
  }
  const routed = targets(uid, "routes");
  for (const t of routed) kept.add(t);
  // Gateway 는 Service 까지만. 경로마다 Pod 까지 펼치면 클러스터 대부분이 딸려 온다.
  if (start.kind === "Gateway") for (const r of routed) for (const svc of targets(r, "routes")) kept.add(svc);
  const hubs = new Set<string>([uid, ...(start.kind === "Gateway" ? [] : routed), ...sources(uid, "owns").filter((id) => DETAIL_KINDS.has(start.kind) && byUid.get(id)?.kind === "Service"), ...sources(uid, "binds")]);
  for (const h of hubs) {
    kept.add(h);
    for (const t of targets(h, "owns")) kept.add(t);
    for (const p of [...targets(h, "selects"), ...targets(h, "protects"), ...sources(h, "uses"), ...sources(h, "runsOn")]) kept.add(p);
  }
  const pods = [...kept].filter((id) => byUid.get(id)?.kind === "Pod");
  for (const p of pods) {
    addUp(p);
    for (const svc of sources(p, "selects")) kept.add(svc);
    for (const used of targets(p, "uses")) kept.add(used);
    for (const pdb of sources(p, "protects")) kept.add(pdb);
    for (const host of targets(p, "runsOn")) kept.add(host);
  }
  for (const id of [...kept]) {
    const kind = byUid.get(id)?.kind;
    if (kind === "Service") {
      for (const slice of targets(id, "owns")) kept.add(slice);
      for (const route of sources(id, "routes")) {
        kept.add(route);
        for (const gw of sources(route, "routes")) kept.add(gw);
      }
    }
    if (kind === "HTTPRoute" || kind === "GRPCRoute") for (const gw of sources(id, "routes")) kept.add(gw);
    for (const hpa of sources(id, "scales")) kept.add(hpa);
    if (kind === "PersistentVolumeClaim") for (const pv of targets(id, "binds")) kept.add(pv);
  }
  return { nodes: nodes.filter((n) => kept.has(n.uid)), edges: edges.filter((e) => kept.has(e.source) && kept.has(e.target)) };
}

export function edgeId(e: GraphEdge): string {
  return `${e.type}:${e.source}>${e.target}`;
}

/**
 * 그래프의 "모양" 을 나타내는 키. 노드/간선 집합이 같으면 (상태가 바뀌어도) 같은 값이라,
 * 이 키가 바뀔 때만 레이아웃을 다시 계산한다.
 */
export function structureKey(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): string {
  const n = nodes.map((x) => x.uid).sort();
  const e = edges.map(edgeId).sort();
  return `${n.join(",")}|${e.join(",")}`;
}

/**
 * 문제 리소스의 소유 사슬. 스스로는 멀쩡하지만 아래에 문제가 있는 소유자를,
 * 그 아래에서 가장 나쁜 상태와 함께 돌려준다 (그래프에서 사슬을 따라가며 강조하는 데 쓴다).
 */
export function problemChains(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): Map<string, Status> {
  const byUid = new Map(nodes.map((n) => [n.uid, n]));
  const ownerOf = new Map<string, string[]>();
  for (const e of edges) {
    if (e.type !== "owns") continue;
    const list = ownerOf.get(e.target);
    if (list) list.push(e.source);
    else ownerOf.set(e.target, [e.source]);
  }
  const out = new Map<string, Status>();
  for (const n of nodes) {
    if (!isProblem(n.status)) continue;
    const stack = [...(ownerOf.get(n.uid) ?? [])];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const uid = stack.pop() as string;
      if (seen.has(uid)) continue;
      seen.add(uid);
      const owner = byUid.get(uid);
      if (!owner) continue;
      if (!isProblem(owner.status)) {
        const prev = out.get(uid);
        if (prev === undefined || statusRank(n.status) < statusRank(prev)) out.set(uid, n.status);
      }
      stack.push(...(ownerOf.get(uid) ?? []));
    }
  }
  return out;
}

/** "문제 N건" 을 차례로 돌 때의 순서: 나쁜 것부터, 같은 상태면 가장 구체적인 Pod 부터. */
export function problemOrder(nodes: readonly GraphNode[]): GraphNode[] {
  return nodes
    .filter((n) => isProblem(n.status))
    .sort(
      (a, b) =>
        statusRank(a.status) - statusRank(b.status) ||
        Number(b.kind === "Pod") - Number(a.kind === "Pod") ||
        a.namespace.localeCompare(b.namespace) ||
        a.name.localeCompare(b.name),
    );
}

/** 네임스페이스 상자의 할당량을 이 사용률(%)부터 경고 색으로 (에이전트가 나빠짐으로 보는 값과 같다) */
export const QUOTA_WARN = 90;

export interface NamespaceQuota {
  uid: string;
  name: string;
  item: string;
  percent: number;
}

/** 네임스페이스마다 가장 많이 찬 할당량. 그래프에서 숨긴 ResourceQuota 도 센다. */
export function namespaceQuotas(nodes: readonly GraphNode[]): ReadonlyMap<string, NamespaceQuota> {
  const out = new Map<string, NamespaceQuota>();
  for (const n of nodes) {
    if (n.kind !== "ResourceQuota" || !n.quota) continue;
    const cur = out.get(n.namespace);
    if (!cur || n.quota.percent > cur.percent) out.set(n.namespace, { uid: n.uid, name: n.name, item: n.quota.item, percent: n.quota.percent });
  }
  return out;
}
