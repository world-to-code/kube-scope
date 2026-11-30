import type { GraphEdge, GraphNode, Kind } from "../../api/types";
import { kindRank } from "../../lib/kinds";
import { isProblem } from "../../lib/status";
import { NODE_H, NODE_W, type Positions } from "./layout";

/** Pod 를 담는 상자. uid 가 있으면 그 Node, 없으면 그 밖의 묶음이다. */
export interface Lane {
  id: string;
  kind: "node" | "unassigned" | "aside";
  node: GraphNode | null;
  count: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LaneLayout {
  positions: Positions;
  lanes: Lane[];
  /** 워크로드에서 Pod 로 가는 선이 세로로 꺾이는 자리 (첫 상자의 왼쪽) */
  gutterX: number;
}

const ROW = NODE_H + 18;
const GROUP_GAP = 22;
const COL = NODE_W + 40;
const GUTTER = 76;
export const LANE_PAD = 14;
export const LANE_HEADER = 60;
const LANE_GAP = 24;
/** Service 아래에 달린 Endpoints/EndpointSlice 를 들여 쓰는 폭 */
export const TREE_INDENT = 28;

const FIRST_COLUMN = new Set<Kind>(["Deployment", "StatefulSet", "DaemonSet", "CronJob", "Ingress", "Application", "ConfigMap", "PersistentVolumeClaim"]);
const isSlice = (k: Kind) => k === "Endpoints" || k === "EndpointSlice";

interface Cell {
  uid: string;
  row: number;
  x: number;
}
interface Block {
  cells: Cell[];
  pods: Array<{ uid: string; row: number }>;
  rows: number;
}

/**
 * Node 를 세로로 긴 상자로 두고 Pod 를 그 안에 놓는 배치. 워크로드·네트워크는 상자 왼쪽,
 * Pod 가 없는 묶음(PVC-PV 등)은 맨 오른쪽에 모은다.
 *
 * Pod 마다 한 행을 혼자 쓴다. 그래서 워크로드에서 나온 선이 어느 상자로 가든
 * 다른 Pod 뒤를 지나지 않아, 누구의 선인지 헷갈리지 않는다.
 */
export function laneLayout(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): LaneLayout {
  const byUid = new Map(nodes.map((n) => [n.uid, n]));
  const kindOf = (uid: string) => byUid.get(uid)?.kind;
  const compare = (a: GraphNode, b: GraphNode) =>
    Number(isProblem(b.status)) - Number(isProblem(a.status)) || kindRank(a.kind) - kindRank(b.kind) || a.name.localeCompare(b.name) || a.uid.localeCompare(b.uid);

  const hostOf = new Map<string, string>();
  const ownedBy = new Map<string, GraphNode[]>();
  const owned = new Set<string>();

  // 이어진 것끼리 묶는다. Node 는 담는 상자라 묶는 데 쓰지 않는다.
  const parent = new Map<string, string>();
  const find = (uid: string): string => {
    let root = uid;
    while (parent.get(root) !== root) root = parent.get(root) as string;
    for (let cur = uid; cur !== root; ) {
      const next = parent.get(cur) as string;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  for (const n of nodes) if (n.kind !== "Node") parent.set(n.uid, n.uid);
  for (const e of edges) {
    if (e.type === "runsOn") {
      if (kindOf(e.target) === "Node" && byUid.has(e.source)) hostOf.set(e.source, e.target);
      continue;
    }
    if (!parent.has(e.source) || !parent.has(e.target)) continue;
    parent.set(find(e.source), find(e.target));
    const child = byUid.get(e.target);
    if (e.type === "owns" && child && !owned.has(child.uid)) {
      owned.add(child.uid);
      const list = ownedBy.get(e.source);
      if (list) list.push(child);
      else ownedBy.set(e.source, [child]);
    }
  }
  for (const list of ownedBy.values()) list.sort(compare);

  const groups = new Map<string, GraphNode[]>();
  for (const n of nodes) {
    if (n.kind === "Node") continue;
    const root = find(n.uid);
    const g = groups.get(root);
    if (g) g.push(n);
    else groups.set(root, [n]);
  }
  const ordered = [...groups.values()].map((g) => g.sort(compare));
  const bad = (g: GraphNode[]) => Number(g.some((n) => isProblem(n.status)));
  // 문제 있는 묶음이 위로. 그다음은 네임스페이스, 대표 리소스 순서.
  ordered.sort((a, b) => {
    const x = a[0] as GraphNode;
    const y = b[0] as GraphNode;
    return bad(b) - bad(a) || x.namespace.localeCompare(y.namespace) || kindRank(x.kind) - kindRank(y.kind) || x.name.localeCompare(y.name) || x.uid.localeCompare(y.uid);
  });

  const layoutGroup = (group: readonly GraphNode[]): Block => {
    const cells: Cell[] = [];
    const pods: Block["pods"] = [];
    const placed = new Set<string>();
    let row = 0;
    let free = 0; // 두 열이 모두 비기 시작하는 행

    /** 리소스와 그 아래를 놓고, 다음에 쓸 행을 돌려준다. */
    const place = (n: GraphNode, depth: number, at: number): number => {
      if (placed.has(n.uid)) return at;
      placed.add(n.uid);
      if (n.kind === "Pod") {
        pods.push({ uid: n.uid, row: at });
        return at + 1;
      }
      cells.push({ uid: n.uid, row: at, x: Math.min(depth, 1) * COL });
      free = Math.max(free, at + 1);
      let next = at;
      // 열은 둘뿐이라, 둘째 열의 리소스가 Pod 아닌 것을 또 거느리면 아래 행에 놓는다.
      for (const c of ownedBy.get(n.uid) ?? []) next = place(c, depth + 1, depth >= 1 && c.kind !== "Pod" ? Math.max(next, at + 1) : next);
      return Math.max(at + 1, next);
    };

    const roots = group.filter((n) => !owned.has(n.uid) && n.kind !== "Service" && !isSlice(n.kind));
    for (const n of roots) if (n.kind !== "Pod" && n.kind !== "PersistentVolume") row = place(n, FIRST_COLUMN.has(n.kind) ? 0 : 1, row);
    for (const n of roots) if (n.kind === "Pod") row = place(n, 2, row);
    // PV 는 자기를 쓰는 PVC 의 오른쪽
    const taken = new Set(cells.filter((c) => c.x > 0).map((c) => c.row));
    for (const n of roots) {
      if (n.kind !== "PersistentVolume" || placed.has(n.uid)) continue;
      placed.add(n.uid);
      const claim = edges.find((e) => e.type === "binds" && e.target === n.uid);
      const beside = cells.find((c) => c.uid === claim?.source)?.row;
      const at = beside !== undefined && !taken.has(beside) ? beside : free;
      taken.add(at);
      cells.push({ uid: n.uid, row: at, x: COL });
      free = Math.max(free, at + 1);
    }
    // Service 는 워크로드 아래 빈 행에, 그 Endpoints/EndpointSlice 는 바로 밑에 들여서
    const services = group.filter((n) => n.kind === "Service" && !placed.has(n.uid));
    for (const s of services) {
      placed.add(s.uid);
      cells.push({ uid: s.uid, row: free, x: COL });
      free += 1;
      for (const c of ownedBy.get(s.uid) ?? []) {
        if (placed.has(c.uid)) continue;
        placed.add(c.uid);
        cells.push({ uid: c.uid, row: free, x: COL + TREE_INDENT });
        free += 1;
      }
    }
    // 여기까지 자리가 없던 것 (소유자가 서로 물린 잘못된 데이터 등) 도 빠뜨리지 않는다.
    for (const n of group) {
      if (placed.has(n.uid)) continue;
      placed.add(n.uid);
      if (n.kind === "Pod") {
        pods.push({ uid: n.uid, row });
        row += 1;
      } else {
        cells.push({ uid: n.uid, row: free, x: COL });
        free += 1;
      }
    }
    return { cells, pods, rows: Math.max(row, free) };
  };

  const positions = new Map<string, { x: number; y: number }>();
  const podRows: Array<{ uid: string; y: number }> = [];
  const aside: Block[] = [];
  const top = LANE_HEADER + LANE_PAD;
  let y = top;
  let hasLeft = false;
  for (const g of ordered) {
    const block = layoutGroup(g);
    if (block.pods.length === 0) {
      aside.push(block);
      continue;
    }
    for (const c of block.cells) positions.set(c.uid, { x: c.x, y: y + c.row * ROW });
    if (block.cells.length > 0) hasLeft = true;
    for (const p of block.pods) podRows.push({ uid: p.uid, y: y + p.row * ROW });
    y += block.rows * ROW + GROUP_GAP;
  }

  const lanes: Lane[] = [];
  const laneWidth = NODE_W + 2 * LANE_PAD;
  const laneStart = hasLeft ? COL + NODE_W + TREE_INDENT + GUTTER : 0;
  let x = laneStart;
  const bottom = Math.max(y - GROUP_GAP, top + NODE_H) + LANE_PAD;
  const unassigned = podRows.some((p) => !hostOf.has(p.uid));
  const hosts: Array<GraphNode | null> = nodes.filter((n) => n.kind === "Node").sort((a, b) => a.name.localeCompare(b.name));
  if (unassigned) hosts.unshift(null);
  for (const host of hosts) {
    const mine = podRows.filter((p) => (hostOf.get(p.uid) ?? null) === (host?.uid ?? null));
    for (const p of mine) positions.set(p.uid, { x: x + LANE_PAD, y: p.y });
    // 상자 머리글 자리를 Node 의 자리로 삼는다 (고르거나 찾아갈 때 여기로 온다).
    if (host) positions.set(host.uid, { x: x + LANE_PAD, y: 0 });
    lanes.push({ id: host?.uid ?? "lane:unassigned", kind: host ? "node" : "unassigned", node: host, count: mine.length, x, y: 0, width: laneWidth, height: bottom });
    x += laneWidth + LANE_GAP;
  }

  if (aside.length > 0) {
    // 상자 높이를 채울 때까지 아래로 쌓고, 넘치면 옆 단으로 간다.
    const limit = Math.max(bottom, 12 * ROW);
    const startX = x;
    let colX = startX + LANE_PAD;
    let colY = top;
    let width = 0;
    let maxY = top;
    let count = 0;
    for (const block of aside) {
      const minX = Math.min(...block.cells.map((c) => c.x));
      const h = block.rows * ROW;
      if (colY > top && colY + h > limit) {
        colX += width + 40;
        colY = top;
        width = 0;
      }
      for (const c of block.cells) {
        positions.set(c.uid, { x: colX + c.x - minX, y: colY + c.row * ROW });
        width = Math.max(width, c.x - minX + NODE_W);
        count += 1;
      }
      colY += h + GROUP_GAP;
      maxY = Math.max(maxY, colY - GROUP_GAP);
    }
    lanes.push({ id: "lane:aside", kind: "aside", node: null, count, x: startX, y: 0, width: colX + width + LANE_PAD - startX, height: maxY + LANE_PAD });
  }

  return { positions, lanes, gutterX: laneStart - GUTTER };
}

/** 가로 → 세로 → 가로로 꺾이는 선. 꺾이는 곳은 조금 둥글게. */
export function elbowPath(sx: number, sy: number, tx: number, ty: number, midX: number): string {
  const dy = ty - sy;
  if (Math.abs(dy) < 1) return `M${sx} ${sy}H${tx}`;
  const r = Math.min(8, Math.abs(dy) / 2, Math.abs(midX - sx), Math.abs(tx - midX));
  const v = Math.sign(dy) * r;
  const a = Math.sign(midX - sx) * r;
  const b = Math.sign(tx - midX) * r;
  return `M${sx} ${sy}H${midX - a}Q${midX} ${sy} ${midX} ${sy + v}V${ty - v}Q${midX} ${ty} ${midX + b} ${ty}H${tx}`;
}
