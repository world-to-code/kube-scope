import type { GraphEdge, GraphNode } from "../api/types";
import { isProblem } from "./status";

export interface GraphFilterOptions {
  /** 자식 Pod 이 없는 ReplicaSet 을 숨긴다 (롤아웃이 남긴 빈 RS). 문제 상태인 RS 는 남긴다. */
  hideEmptyReplicaSets: boolean;
  /** 어떤 관계도 없는 리소스(ConfigMap 등)를 숨긴다. 문제 상태인 것은 남긴다. */
  hideIsolated: boolean;
}

export interface FilteredGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  hiddenReplicaSets: number;
  hiddenIsolated: number;
}

export function filterGraph(nodes: readonly GraphNode[], edges: readonly GraphEdge[], opts: GraphFilterOptions): FilteredGraph {
  const byUid = new Map<string, GraphNode>();
  for (const n of nodes) byUid.set(n.uid, n);

  const hidden = new Set<string>();
  let hiddenReplicaSets = 0;

  if (opts.hideEmptyReplicaSets) {
    const hasPod = new Set<string>();
    for (const e of edges) {
      if (e.type === "owns" && byUid.get(e.target)?.kind === "Pod") hasPod.add(e.source);
    }
    for (const n of nodes) {
      if (n.kind === "ReplicaSet" && !hasPod.has(n.uid) && !isProblem(n.status)) {
        hidden.add(n.uid);
        hiddenReplicaSets += 1;
      }
    }
  }

  // 양 끝이 모두 남아 있는 간선만 유효하다 (응답에 없는 노드를 가리키는 간선도 여기서 걸러진다).
  let keptEdges = edges.filter(
    (e) => byUid.has(e.source) && byUid.has(e.target) && !hidden.has(e.source) && !hidden.has(e.target),
  );

  let hiddenIsolated = 0;
  if (opts.hideIsolated) {
    const connected = new Set<string>();
    for (const e of keptEdges) {
      connected.add(e.source);
      connected.add(e.target);
    }
    for (const n of nodes) {
      if (!hidden.has(n.uid) && !connected.has(n.uid) && !isProblem(n.status)) {
        hidden.add(n.uid);
        hiddenIsolated += 1;
      }
    }
    keptEdges = keptEdges.filter((e) => !hidden.has(e.source) && !hidden.has(e.target));
  }

  return {
    nodes: hidden.size === 0 ? [...nodes] : nodes.filter((n) => !hidden.has(n.uid)),
    edges: keptEdges,
    hiddenReplicaSets,
    hiddenIsolated,
  };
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
