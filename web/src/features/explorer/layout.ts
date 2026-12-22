import type { GraphEdge, GraphNode, Kind } from "../../api/types";
import { lensRecord, ROLE } from "../../lib/lens";
import { kindRank } from "../../lib/kinds";
import { isProblem } from "../../lib/status";

export const NODE_W = 264;
export const NODE_H = 68;

export interface LayoutRequest {
  id: number;
  nodes: Array<{ id: string; kind: Kind; name: string }>;
  edges: Array<{ source: string; target: string }>;
}

export interface LayoutResponse {
  id: number;
  positions: Array<[string, number, number]>;
  error?: string;
}

export type Positions = ReadonlyMap<string, { x: number; y: number }>;

/**
 * 배치에 쓰는 간선. Pod → Node(runsOn) 는 뺀다: 모든 Pod 이 몇 안 되는 Node 로 모여서,
 * 넣으면 클러스터 전체가 한 덩어리의 길쭉한 기둥이 된다. 빼면 워크로드마다 따로 묶여 바둑판처럼 놓인다.
 */
export function layoutEdges(edges: readonly GraphEdge[]): GraphEdge[] {
  return edges.filter((e) => e.type !== "runsOn");
}

/**
 * 레이아웃 입력. 순서를 고정해 같은 그래프면 항상 같은 그림이 나오게 하고,
 * 문제 있는 리소스를 앞에 둬서 그 묶음이 왼쪽 위에 오게 한다.
 */
export function toLayoutInput(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): Omit<LayoutRequest, "id"> {
  const sorted = [...nodes].sort(
    (a, b) =>
      Number(isProblem(b.status)) - Number(isProblem(a.status)) ||
      kindRank(a.kind) - kindRank(b.kind) ||
      a.namespace.localeCompare(b.namespace) ||
      a.name.localeCompare(b.name),
  );
  return {
    nodes: sorted.map((n) => ({ id: n.uid, kind: n.kind, name: n.name })),
    edges: edges.map((e) => ({ source: e.source, target: e.target })),
  };
}

// 소유 사슬의 깊이에 맞춘 열. 워커를 쓸 수 없을 때의 대체 배치에 쓴다.
const TIER: Record<Kind, number> = {
  Ingress: 0,
  Deployment: 0,
  StatefulSet: 0,
  DaemonSet: 0,
  CronJob: 0,
  ReplicaSet: 1,
  Job: 1,
  Service: 1,
  Endpoints: 1,
  EndpointSlice: 1,
  ConfigMap: 1,
  Pod: 2,
  PersistentVolumeClaim: 2,
  Node: 3,
  PersistentVolume: 3,
  Application: 0,
  HorizontalPodAutoscaler: 0,
  Gateway: 0,
  HTTPRoute: 0,
  Namespace: 3,
  ServiceAccount: 2,
  PodDisruptionBudget: 2,
  ResourceQuota: 3,
  LimitRange: 3,
  PriorityClass: 3,
  StorageClass: 3,
  VolumeAttachment: 3,
  IngressClass: 3,
  GatewayClass: 3,
  GRPCRoute: 0,
  Cluster: 0,
  InferenceService: 0,
  Certificate: 0,
  Workflow: 0,
  ...lensRecord((l) => ROLE[l.role].tier),
};

/** ELK 없이 종류별 열에 쌓는 단순 배치. */
export function fallbackLayout(nodes: LayoutRequest["nodes"]): Array<[string, number, number]> {
  const rows = [0, 0, 0, 0];
  return nodes.map((n) => {
    const tier = TIER[n.kind] ?? 1;
    const row = rows[tier] ?? 0;
    rows[tier] = row + 1;
    return [n.id, tier * (NODE_W + 96), row * (NODE_H + 16)];
  });
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

/**
 * 주어진 노드들이 화면에 다 들어오는 시야. 배율은 [minZoom, maxZoom] 안에서 고른다.
 * minZoom 으로도 다 안 들어오는 방향은 가운데가 아니라 시작(왼쪽/위)에 맞춘다 — 문제 있는 묶음이 거기에 있다.
 */
export function fitViewport(
  positions: Iterable<{ x: number; y: number }>,
  pane: { width: number; height: number },
  opts: { padding: number; minZoom: number; maxZoom: number },
): Viewport | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of positions) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + NODE_W);
    maxY = Math.max(maxY, p.y + NODE_H);
  }
  if (!Number.isFinite(minX) || pane.width <= 0 || pane.height <= 0) return null;
  const w = maxX - minX;
  const h = maxY - minY;
  const usableW = pane.width - opts.padding * 2;
  const usableH = pane.height - opts.padding * 2;
  const zoom = Math.min(opts.maxZoom, Math.max(opts.minZoom, Math.min(usableW / w, usableH / h)));
  const fitsX = w * zoom <= usableW + 0.5;
  const fitsY = h * zoom <= usableH + 0.5;
  return {
    zoom,
    x: fitsX ? pane.width / 2 - (minX + w / 2) * zoom : opts.padding - minX * zoom,
    y: fitsY ? pane.height / 2 - (minY + h / 2) * zoom : opts.padding - minY * zoom,
  };
}

/** 노드 하나가 시야 안에 온전히 들어와 있는가. */
export function isNodeVisible(pos: { x: number; y: number }, vp: Viewport, pane: { width: number; height: number }): boolean {
  const sx = pos.x * vp.zoom + vp.x;
  const sy = pos.y * vp.zoom + vp.y;
  return sx >= 0 && sy >= 0 && sx + NODE_W * vp.zoom <= pane.width && sy + NODE_H * vp.zoom <= pane.height;
}

/** 소유 사슬을 한 화면에 넣으려고 줄일 수 있는 배율의 하한. 이보다 작아지면 글자를 읽기 어렵다. */
export const FOCUS_MIN_ZOOM = 0.8;
/** 소유 사슬을 넣기 위해서만 허용하는 더 작은 배율과 여백. */
export const FOCUS_CHAIN_MIN_ZOOM = 0.62;
export const FOCUS_TIGHT_PADDING = 12;

/**
 * 고른 리소스를 볼 때의 시야. 소유 사슬(왼쪽에 놓인 소유자들)이 같이 들어오면 묶음 전체를 가운데에 둔다.
 * 지금 배율로 안 들어오면 FOCUS_MIN_ZOOM 까지는 줄여서 넣고, 그래도 안 되면 배율은 그대로 두고
 * 고른 리소스를 오른쪽에 붙여 소유자 쪽이 최대한 보이게 한다.
 */
export function focusViewport(
  target: { x: number; y: number },
  chain: ReadonlyArray<{ x: number; y: number }>,
  pane: { width: number; height: number },
  zoom: number,
  padding = 32,
): Viewport {
  let minX = target.x;
  let maxX = target.x + NODE_W;
  for (const p of chain) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x + NODE_W);
  }
  const center = (z: number): Viewport => ({ zoom: z, x: pane.width / 2 - ((minX + maxX) / 2) * z, y: pane.height / 2 - (target.y + NODE_H / 2) * z });
  const needed = (pane.width - padding * 2) / (maxX - minX);
  if (needed >= Math.min(zoom, FOCUS_MIN_ZOOM)) return center(Math.min(zoom, needed));
  // 좁은 시야(상세 패널이 열린 1440px 등): 사슬을 넣는 데에 한해 여백을 줄이고 더 작게도 허용한다.
  // 소유자가 화면 밖에 있는 것보다 조금 작게라도 보이는 편이 낫다.
  const tight = (pane.width - FOCUS_TIGHT_PADDING * 2) / (maxX - minX);
  if (chain.length > 0 && tight >= FOCUS_CHAIN_MIN_ZOOM) return center(Math.min(zoom, tight));
  return { zoom, x: pane.width - padding - (target.x + NODE_W) * zoom, y: pane.height / 2 - (target.y + NODE_H / 2) * zoom };
}
