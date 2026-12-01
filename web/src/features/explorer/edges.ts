// 관계 그래프와 재연의 관계 그림이 같이 쓰는 선: 모양, 꺾이는 자리, 붙는 자리.
import { Position, type Edge, type Node } from "@xyflow/react";
import type { EdgeType, GraphEdge, Kind } from "../../api/types";
import { edgeId } from "../../lib/graph";
import { NODE_H, NODE_W } from "./layout";
import { TREE_INDENT, corridor, elbowPath, polyPath, type LaneLayout } from "./lanes";

export interface ElbowData extends Record<string, unknown> {
  type: EdgeType;
  /** 세로로 꺾이는 x. 없으면 두 리소스의 가운데 */
  midX?: number;
  /** Service 밑에 달린 Endpoints 처럼 아래로 내려갔다가 들어가는 선 */
  tree?: boolean;
  /** 다른 네임스페이스 상자로 갈 때 거쳐 가는 점들 */
  via?: ReturnType<typeof corridor>;
}

export function edgePath(sx: number, sy: number, tx: number, ty: number, data: ElbowData | undefined): string {
  if (data?.via) return polyPath([[sx, sy], ...data.via, [tx, ty]]);
  return data?.tree ? `M${sx} ${sy}V${ty}H${tx}` : elbowPath(sx, sy, tx, ty, data?.midX ?? (sx + tx) / 2);
}

export const TREE_HANDLE = "tree";
export const LEFT_HANDLE = "left";
/** 위아래로 놓인 Gateway 와 HTTPRoute 를 잇는 선이 꺾이는 자리 (왼쪽 여백) */
const SIDE_GAP = 14;
export const TREE_X = TREE_INDENT / 2;
export const HANDLES: Node["handles"] = [
  { type: "target", position: Position.Left, x: 0, y: NODE_H / 2, width: 1, height: 1 },
  { type: "source", position: Position.Right, x: NODE_W, y: NODE_H / 2, width: 1, height: 1 },
  { id: TREE_HANDLE, type: "source", position: Position.Bottom, x: TREE_X, y: NODE_H, width: 1, height: 1 },
  { id: LEFT_HANDLE, type: "source", position: Position.Left, x: 0, y: NODE_H / 2, width: 1, height: 1 },
];

export const EDGE_STYLE: Record<EdgeType, { stroke: string; strokeWidth: number; strokeDasharray?: string; opacity?: number }> = {
  owns: { stroke: "var(--ink-3)", strokeWidth: 1.5 },
  selects: { stroke: "var(--ink-3)", strokeWidth: 1.5, strokeDasharray: "6 5" },
  runsOn: { stroke: "var(--ink-3)", strokeWidth: 1.5, strokeDasharray: "2 5" },
  binds: { stroke: "var(--ink-3)", strokeWidth: 1.5, strokeDasharray: "12 4 2 4" },
  uses: { stroke: "var(--ink-3)", strokeWidth: 1.5, strokeDasharray: "1 4" },
  scales: { stroke: "var(--ink-3)", strokeWidth: 1.5, strokeDasharray: "8 3" },
  routes: { stroke: "var(--ink-3)", strokeWidth: 2.5 },
  protects: { stroke: "var(--ink-3)", strokeWidth: 1.5, strokeDasharray: "10 3 2 3 2 3" },
  refers: { stroke: "var(--ink-3)", strokeWidth: 1 },
};
/** Node 상자 배치의 선. Pod 로 가는 선은 모두 상자 왼쪽 통로에서 꺾인다. */
export function buildLaneEdges(edges: readonly GraphEdge[], layout: LaneLayout, kinds: ReadonlyMap<string, Kind>): Edge[] {
  const out: Edge[] = [];
  // Pod 상자 오른쪽에 놓인 것 (Pod 가 쓰는 것, PodDisruptionBudget)
  const beside = new Set(edges.flatMap((e) => (e.type === "uses" ? [e.target] : e.type === "protects" ? [e.source] : [])));
  for (const e of edges) {
    const source = kinds.get(e.source);
    const target = kinds.get(e.target);
    // 왼쪽의 소유자(CNPG Cluster 등)에서 오른쪽으로 그으면 상자 안의 Pod 위를 지난다. 소유자는 상세에 나온다.
    if (e.type === "owns" && beside.has(e.target)) continue;
    // Node 와 Pod 의 관계는 상자 안에 있는 것으로 보여 준다.
    if (!source || !target || source === "Node" || target === "Node") continue;
    // HPA 는 워크로드 밑에, PDB 는 Pod 오른쪽에 있으므로 거꾸로 그린다 (화살표가 없는 선이라 방향은 보이지 않는다).
    const [upper, lower] = e.type === "scales" || e.type === "protects" ? [e.target, e.source] : [e.source, e.target];
    const from = layout.positions.get(upper);
    const to = layout.positions.get(lower);
    if (!from || !to) continue;
    // 바로 밑에 들여서 놓은 것 (Service 의 EndpointSlice, PVC 의 PV, 워크로드의 HPA)
    const tree = to.y > from.y && to.x === from.x + TREE_INDENT;
    const data: ElbowData = { type: e.type };
    const via = e.type === "routes" ? corridor(layout.frames, from, to) : null;
    // 같은 상자에서 위아래로 놓인 것은 왼쪽으로 나가 왼쪽으로 들어간다. 오른쪽으로 나가면 자기 위를 지난다.
    const left = via !== null || (e.type === "routes" && to.x <= from.x + NODE_W);
    if (tree) data.tree = true;
    else if (via) data.via = via;
    else if (left) data.midX = Math.min(from.x, to.x) - SIDE_GAP;
    else if (e.type === "protects") data.midX = (layout.exits.get(e.target) ?? 0) + 38;
    else if (target === "Pod") data.midX = (layout.gutters.get(e.target) ?? 0) + (e.type === "selects" ? 50 : 25);
    else if (e.type === "uses") data.midX = (layout.exits.get(e.source) ?? 0) + (target === "ConfigMap" ? 50 : 25);
    out.push({ id: edgeId(e), type: "elbow", source: upper, target: lower, ...(tree ? { sourceHandle: TREE_HANDLE } : left ? { sourceHandle: LEFT_HANDLE } : {}), style: EDGE_STYLE[e.type], focusable: false, selectable: false, data });
  }
  return out;
}
