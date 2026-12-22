import type { GraphEdge, GraphNode, Kind } from "../../api/types";
import { isLensKind, lensKindsOf } from "../../lib/lens";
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
  /** 네임스페이스 상자. 네임스페이스가 하나뿐이면 비어 있다 */
  frames: Frame[];
  /** Pod 마다, 그 Pod 로 들어오는 선이 세로로 꺾이는 자리 (첫 Node 상자의 왼쪽) */
  gutters: ReadonlyMap<string, number>;
  /** Pod 마다, 그 Pod 가 쓰는 PVC·ConfigMap 으로 나가는 선이 꺾이는 자리 (마지막 Node 상자의 오른쪽) */
  exits: ReadonlyMap<string, number>;
}

export interface Frame {
  id: string;
  namespace: string;
  count: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Section {
  positions: Map<string, { x: number; y: number }>;
  lanes: Lane[];
  gutterX: number;
  exitX: number;
  width: number;
  height: number;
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

const FIRST_COLUMN = new Set<Kind>(["Deployment", "StatefulSet", "DaemonSet", "CronJob", "Ingress", "Gateway", "HTTPRoute", "GRPCRoute", "Cluster", "InferenceService", "Workflow", "Certificate", "HorizontalPodAutoscaler", "Application", "ConfigMap", "PersistentVolumeClaim", ...lensKindsOf(["route", "deploy", "scale", "serverless", "data"])]);
export const FRAME_HEADER = 76;
const FRAME_PAD = 24;
const FRAME_GAP = 56;
/** 네임스페이스 상자들을 늘어놓았을 때 맞추려는 가로:세로 비율 */
const TARGET_ASPECT = 1.6;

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
 * 한 네임스페이스의 배치. Node 를 세로로 긴 상자로 두고 Pod 를 그 안에 놓는다. 워크로드·네트워크는 상자 왼쪽,
 * Pod 가 쓰는 PVC·ConfigMap 은 상자 오른쪽, Pod 가 없는 묶음은 맨 오른쪽에 모은다.
 *
 * Pod 마다 한 행을 혼자 쓴다. 그래서 워크로드에서 나온 선이 어느 상자로 가든
 * 다른 Pod 뒤를 지나지 않아, 누구의 선인지 헷갈리지 않는다.
 */
function layoutSection(prefix: string, nodes: readonly GraphNode[], edges: readonly GraphEdge[]): Section {
  const byUid = new Map(nodes.map((n) => [n.uid, n]));
  const kindOf = (uid: string) => byUid.get(uid)?.kind;
  const compare = (a: GraphNode, b: GraphNode) =>
    Number(isProblem(b.status)) - Number(isProblem(a.status)) || kindRank(a.kind) - kindRank(b.kind) || a.name.localeCompare(b.name) || a.uid.localeCompare(b.uid);

  // Pod 가 쓰는 것(과 그 PVC 의 PV)은 따로 오른쪽 열에 놓는다. 묶는 데 쓰면 ConfigMap 하나를 같이 쓰는 워크로드가 전부 한 묶음이 된다.
  const usersOf = new Map<string, string[]>();
  for (const e of edges) {
    // PodDisruptionBudget 도 같은 자리에 놓는다. 선택자가 비면 네임스페이스의 모든 Pod 를 고르므로 묶는 데 쓰면 안 된다.
    const [pod, item] = e.type === "uses" ? [e.source, e.target] : e.type === "protects" ? [e.target, e.source] : ["", ""];
    if (kindOf(pod) !== "Pod" || !byUid.has(item)) continue;
    const list = usersOf.get(item);
    if (list) list.push(pod);
    else usersOf.set(item, [pod]);
  }
  const volumeOf = new Map<string, string>();
  const usedVolumes = new Set<string>();
  for (const e of edges) {
    if (e.type !== "binds" || !usersOf.has(e.source) || !byUid.has(e.target) || usedVolumes.has(e.target)) continue;
    volumeOf.set(e.source, e.target);
    usedVolumes.add(e.target);
  }
  const isUsed = (uid: string) => usersOf.has(uid) || usedVolumes.has(uid);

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
  for (const n of nodes) if (n.kind !== "Node" && !isUsed(n.uid)) parent.set(n.uid, n.uid);
  for (const e of edges) {
    if (e.type === "runsOn") {
      if (kindOf(e.target) === "Node" && byUid.has(e.source)) hostOf.set(e.source, e.target);
      continue;
    }
    if (!parent.has(e.source) || !parent.has(e.target)) continue;
    parent.set(find(e.source), find(e.target));
    const child = byUid.get(e.target);
    // 경로 사슬(Gateway → VirtualService, Gateway → HTTPRoute)도 소유처럼 오른쪽 열에 잇는다. Service 로 가는 마지막 선은 그대로 둔다.
    const chain = e.type === "routes" && child && child.kind !== "Service" && child.kind !== "Pod" && kindOf(e.source) !== "Service";
    if ((e.type === "owns" || chain) && child && !owned.has(child.uid)) {
      owned.add(child.uid);
      const list = ownedBy.get(e.source);
      if (list) list.push(child);
      else ownedBy.set(e.source, [child]);
    }
  }
  for (const list of ownedBy.values()) list.sort(compare);

  // Service 만 가리키는 생태계 리소스(DestinationRule, ServiceMonitor 등)는 그 Service 밑에 들여 놓는다. 여럿이면 첫 Service 밑.
  const attachedTo = new Map<string, GraphNode[]>();
  const attached = new Set<string>();
  for (const n of nodes) {
    if (!isLensKind(n.kind)) continue;
    const out = edges.filter((e) => e.source === n.uid && byUid.has(e.target));
    if (out.length === 0 || !out.every((e) => (e.type === "refers" || e.type === "selects") && kindOf(e.target) === "Service")) continue;
    const svc = out.map((e) => e.target).sort()[0] as string;
    attached.add(n.uid);
    attachedTo.set(svc, [...(attachedTo.get(svc) ?? []), n]);
  }
  for (const list of attachedTo.values()) list.sort(compare);

  const groups = new Map<string, GraphNode[]>();
  for (const n of nodes) {
    if (!parent.has(n.uid)) continue;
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

  // HPA 는 그것이 늘리고 줄이는 워크로드 바로 밑에 들여서 놓는다.
  const scalersOf = new Map<string, string[]>();
  const scalers = new Set<string>();
  for (const e of edges) {
    if (e.type !== "scales" || !byUid.has(e.source) || !byUid.has(e.target) || scalers.has(e.source)) continue;
    scalers.add(e.source);
    scalersOf.set(e.target, [...(scalersOf.get(e.target) ?? []), e.source]);
  }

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
      // 셋째 단계부터는 둘째 열에서 소유자 밑에 들여 쓴다 (InferenceService → Deployment → ReplicaSet).
      cells.push({ uid: n.uid, row: at, x: Math.min(depth, 1) * COL + (depth > 1 ? TREE_INDENT : 0) });
      free = Math.max(free, at + 1);
      let next = at;
      // 열은 둘뿐이라, 둘째 열의 리소스가 Pod 아닌 것을 또 거느리면 아래 행에 놓는다.
      for (const c of ownedBy.get(n.uid) ?? []) next = place(c, depth + 1, depth >= 1 && c.kind !== "Pod" ? Math.max(next, at + 1) : next);
      let below = depth > 0 ? Math.max(at + 1, next) : at + 1; // 둘째 열에서는 바로 밑이 그 아래 리소스의 자리다
      for (const hpa of scalersOf.get(n.uid) ?? []) {
        if (placed.has(hpa)) continue;
        placed.add(hpa);
        cells.push({ uid: hpa, row: below, x: Math.min(depth, 1) * COL + TREE_INDENT });
        below += 1;
      }
      free = Math.max(free, below);
      return Math.max(below, next);
    };

    const roots = group.filter((n) => !owned.has(n.uid) && !scalers.has(n.uid) && !attached.has(n.uid) && n.kind !== "Service" && !isSlice(n.kind));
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
      for (const c of [...(ownedBy.get(s.uid) ?? []), ...(attachedTo.get(s.uid) ?? [])]) {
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
    lanes.push({ id: `${prefix}${host?.uid ?? "lane:unassigned"}`, kind: host ? "node" : "unassigned", node: host, count: mine.length, x, y: 0, width: laneWidth, height: bottom });
    x += laneWidth + LANE_GAP;
  }

  // Pod 가 쓰는 것은 그것을 쓰는 첫 Pod 의 높이에. 자리가 찼으면 아래로 밀린다.
  const exitX = x - LANE_GAP;
  let usedBottom = 0;
  if (usersOf.size > 0) {
    const rowY = (uid: string) => Math.min(...(usersOf.get(uid) ?? []).map((p) => positions.get(p)?.y ?? top));
    const used = [...usersOf.keys()].map((uid) => byUid.get(uid) as GraphNode);
    used.sort((a, b) => rowY(a.uid) - rowY(b.uid) || kindRank(a.kind) - kindRank(b.kind) || a.name.localeCompare(b.name));
    const left = exitX + GUTTER;
    let free = top;
    let right = left + NODE_W;
    for (const u of used) {
      const at = Math.max(free, rowY(u.uid));
      positions.set(u.uid, { x: left, y: at });
      const volume = volumeOf.get(u.uid);
      if (volume) {
        positions.set(volume, { x: left + TREE_INDENT, y: at + ROW });
        right = left + TREE_INDENT + NODE_W;
      }
      free = at + (volume ? 2 : 1) * ROW;
    }
    usedBottom = free;
    x = right + LANE_GAP;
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
    lanes.push({ id: `${prefix}lane:aside`, kind: "aside", node: null, count, x: startX, y: 0, width: colX + width + LANE_PAD - startX, height: maxY + LANE_PAD });
  }

  let width = 0;
  let height = 0;
  for (const p of positions.values()) {
    width = Math.max(width, p.x + NODE_W);
    height = Math.max(height, p.y + NODE_H);
  }
  for (const l of lanes) {
    width = Math.max(width, l.x + l.width);
    height = Math.max(height, l.y + l.height);
  }
  return { positions, lanes, gutterX: laneStart - GUTTER, exitX, width, height: Math.max(height, usedBottom) };
}

/**
 * 네임스페이스마다 상자를 하나씩 두고, 그 안을 layoutSection 으로 채운다.
 * Node 는 Pod 가 있는 네임스페이스마다 상자로 나타난다. 네임스페이스가 하나뿐이면 바깥 상자는 그리지 않는다.
 */
export function laneLayout(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): LaneLayout {
  const byUid = new Map(nodes.map((n) => [n.uid, n]));
  // PV 는 클러스터 범위지만 그것을 쓰는 PVC 와 같이 있어야 뜻이 통한다.
  const homeOf = new Map<string, string>();
  for (const e of edges) {
    const claim = byUid.get(e.source);
    if (e.type === "binds" && claim && !homeOf.has(e.target)) homeOf.set(e.target, claim.namespace);
  }
  const spaces = new Map<string, GraphNode[]>();
  const hosts = new Map<string, Set<string>>();
  const busy = new Set<string>();
  const spaceOf = (n: GraphNode) => n.namespace || (homeOf.get(n.uid) ?? "");
  for (const n of nodes) {
    if (n.kind === "Node") continue;
    const list = spaces.get(spaceOf(n));
    if (list) list.push(n);
    else spaces.set(spaceOf(n), [n]);
  }
  for (const e of edges) {
    const pod = byUid.get(e.source);
    if (e.type !== "runsOn" || !pod || byUid.get(e.target)?.kind !== "Node") continue;
    busy.add(e.target);
    const set = hosts.get(spaceOf(pod));
    if (set) set.add(e.target);
    else hosts.set(spaceOf(pod), new Set([e.target]));
  }

  const positions = new Map<string, { x: number; y: number }>();
  const lanes: Lane[] = [];
  const frames: Frame[] = [];
  const gutters = new Map<string, number>();
  const exits = new Map<string, number>();
  const put = (section: Section, dx: number, dy: number) => {
    for (const [uid, p] of section.positions) {
      const kind = byUid.get(uid)?.kind;
      // 여러 네임스페이스에 나오는 Node 는 첫 상자를 그 Node 의 자리로 삼는다.
      if (kind === "Node" && positions.has(uid)) continue;
      positions.set(uid, { x: p.x + dx, y: p.y + dy });
      if (kind === "Pod") {
        gutters.set(uid, section.gutterX + dx);
        exits.set(uid, section.exitX + dx);
      }
    }
    for (const l of section.lanes) lanes.push({ ...l, x: l.x + dx, y: l.y + dy });
  };

  if (spaces.size <= 1) {
    if (nodes.length > 0) put(layoutSection("", nodes, edges), 0, 0);
    return { positions, lanes, frames, gutters, exits };
  }

  const idle = nodes.filter((n) => n.kind === "Node" && !busy.has(n.uid));
  if (idle.length > 0 && !spaces.has("")) spaces.set("", []);
  const sections = [...spaces.entries()].map(([namespace, members]) => {
    const here = hosts.get(namespace);
    const boxes = nodes.filter((n) => n.kind === "Node" && (here?.has(n.uid) === true || (namespace === "" && !busy.has(n.uid))));
    const all = [...members, ...boxes];
    const uids = new Set(all.map((n) => n.uid));
    const section = layoutSection(`${namespace}/`, all, edges.filter((e) => uids.has(e.source) && uids.has(e.target)));
    return { namespace, count: members.length, bad: members.some((n) => isProblem(n.status)), section };
  });
  // 문제 있는 네임스페이스가 먼저, 클러스터 범위는 맨 뒤.
  sections.sort((a, b) => Number(b.bad) - Number(a.bad) || Number(a.namespace === "") - Number(b.namespace === "") || a.namespace.localeCompare(b.namespace));

  const spots = packColumns(sections.map((s) => ({ width: s.section.width + 2 * FRAME_PAD, height: s.section.height + FRAME_HEADER + FRAME_PAD })));
  sections.forEach((s, i) => {
    const spot = spots[i];
    if (!spot) return;
    frames.push({ id: `ns:${s.namespace}`, namespace: s.namespace, count: s.count, x: spot.x, y: spot.y, width: spot.width, height: spot.height });
    put(s.section, spot.x + FRAME_PAD, spot.y + FRAME_HEADER);
  });
  return { positions, lanes, frames, gutters, exits };
}

/** 크기가 제각각인 상자를 몇 개의 열에 쌓는다. 열의 수는 전체 모양이 화면 비율에 가장 가까워지게 고른다. */
export function packColumns(sizes: ReadonlyArray<{ width: number; height: number }>): Array<{ x: number; y: number; width: number; height: number }> {
  let best: { score: number; spots: Array<{ x: number; y: number; width: number; height: number }> } | null = null;
  for (let columns = 1; columns <= Math.min(8, sizes.length); columns += 1) {
    const heights = Array<number>(columns).fill(0);
    const widths = Array<number>(columns).fill(0);
    const placed = sizes.map((s) => {
      const col = heights.indexOf(Math.min(...heights));
      const y = heights[col] ?? 0;
      heights[col] = y + s.height + FRAME_GAP;
      widths[col] = Math.max(widths[col] ?? 0, s.width);
      return { col, y, ...s };
    });
    const left = widths.map((_, i) => widths.slice(0, i).reduce((sum, w) => sum + w + FRAME_GAP, 0));
    const totalW = widths.reduce((sum, w) => sum + w + FRAME_GAP, 0);
    const score = Math.abs(Math.log(totalW / Math.max(...heights) / TARGET_ASPECT));
    if (!best || score < best.score) best = { score, spots: placed.map((p) => ({ x: left[p.col] ?? 0, y: p.y, width: p.width, height: p.height })) };
  }
  return best?.spots ?? [];
}

type Point = readonly [number, number];

/**
 * 한 네임스페이스 상자에서 다른 상자로 가는 길의 꺾이는 점들. 같은 상자 안이면 null.
 * 상자는 왼쪽을 맞춘 열로 쌓이므로 열 사이와 맨 위는 늘 비어 있다. 그 통로로만 다녀서,
 * 상관없는 상자를 가로질러 그 안의 리소스와 이어진 것처럼 보이는 일이 없게 한다.
 */
export function corridor(frames: readonly Frame[], from: { x: number; y: number }, to: { x: number; y: number }): Point[] | null {
  const around = (p: { x: number; y: number }) => frames.find((f) => p.x >= f.x && p.x < f.x + f.width && p.y >= f.y && p.y < f.y + f.height);
  const a = around(from);
  const b = around(to);
  if (!a || !b || a === b) return null;
  const x1 = a.x - FRAME_GAP / 2;
  const x2 = b.x - FRAME_GAP / 2;
  const y1 = from.y + NODE_H / 2;
  const y2 = to.y + NODE_H / 2;
  if (x1 === x2) return [[x1, y1], [x1, y2]];
  const top = Math.min(...frames.map((f) => f.y)) - FRAME_GAP / 2;
  return [[x1, y1], [x1, top], [x2, top], [x2, y2]];
}

/** 점들을 차례로 잇는 선. */
export function polyPath(points: readonly Point[]): string {
  return points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x} ${y}`).join("");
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
