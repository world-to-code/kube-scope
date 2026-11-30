import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Background,
  BaseEdge,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { graphQuery } from "../../api/queries";
import type { EdgeType, GraphEdge, GraphNode, Kind, Status } from "../../api/types";
import { ChevronLeftIcon, ChevronRightIcon, FitIcon, WarnIcon } from "../../components/icons";
import { EmptyState, ErrorState, SkeletonBlock, Toggle } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { KindGlyph } from "../../components/KindGlyph";
import { STATUS_TEXT } from "../../components/statusClasses";
import { edgeId, filterGraph, problemChains, problemOrder, structureKey } from "../../lib/graph";
import { KIND_ORDER, KIND_SHORT } from "../../lib/kinds";
import { kindShape } from "../../lib/kindShape";
import { useUrlState } from "../../lib/params";
import { STATUS_LABEL, isProblem } from "../../lib/status";
import { fitViewport, focusViewport, isNodeVisible, layoutEdges, type Positions } from "./layout";
import { NODE_H, NODE_W } from "./layout";
import { useElementSize } from "../../lib/hooks";
import { useStoredFlag } from "../../lib/storage";
import { LANE_HEADER, TREE_INDENT, elbowPath, laneLayout, type Lane, type LaneLayout } from "./lanes";
import { useMoments } from "../../lib/useMoments";
import { useGraphLayout } from "./useGraphLayout";

interface KData extends Record<string, unknown> {
  kind: Kind;
  name: string;
  namespace: string;
  status: Status;
  reason: string;
  /** 스스로는 멀쩡하지만 아래에 문제가 있으면, 그 아래에서 가장 나쁜 상태 */
  chain: Status | null;
  /** 보는 시점 무렵(또는 고른 구간)의 경고 이벤트 건수. 경고는 상태를 바꾸지 않을 수 있어 따로 표시한다 */
  warnings: number;
}
type KNode = Node<KData, "k8s">;

const CHAIN_TEXT = "아래에 문제 있음";

function WarnBadge({ n }: { n: number }) {
  if (n === 0) return null;
  return (
    <span title={`이 무렵 경고 이벤트 ${n}건`} className="tnum absolute -top-2.5 -right-2 z-10 inline-flex h-6 items-center gap-1 rounded-full border-2 border-st-degraded bg-surface px-1.5 text-xs font-bold text-st-degraded">
      <WarnIcon width={12} height={12} />
      {n}
    </span>
  );
}

function NodeShape({ data, selected }: { data: KData; selected: boolean }) {
  const shape = kindShape(data.kind, NODE_W, NODE_H);
  const bad = isProblem(data.status);
  const tone = bad || data.status === "terminating" ? data.status : data.chain;
  const stroke = tone ? STATUS_VAR[tone] : "var(--ink-3)";
  return (
    <svg width={NODE_W} height={NODE_H} viewBox={`0 0 ${NODE_W} ${NODE_H}`} aria-hidden className="absolute inset-0 overflow-visible" strokeLinejoin="round">
      {bad ? <path d={shape.body} fill="none" stroke={stroke} strokeWidth={14} opacity={0.22} className={data.status === "error" ? "shape-pulse" : ""} /> : null}
      {selected ? (
        <>
          <path d={shape.body} fill="none" stroke="var(--accent)" strokeWidth={11} />
          <path d={shape.body} fill="none" stroke="var(--bg)" strokeWidth={5} />
        </>
      ) : null}
      <g fill="var(--surface)" stroke={stroke} strokeWidth={bad ? 2.5 : tone ? 2 : 1.2} strokeDasharray={data.status === "terminating" ? "5 4" : undefined}>
        {shape.back.map((d) => (
          <path key={d} d={d} />
        ))}
        <path d={shape.body} fill={bad ? `var(--st-${data.status}-soft)` : undefined} />
        {shape.lines.map((d) => (
          <path key={d} d={d} fill="none" />
        ))}
      </g>
    </svg>
  );
}

const K8sNode = memo(function K8sNode({ data, selected }: NodeProps<KNode>) {
  const bad = isProblem(data.status);
  const chain = data.chain;
  const title = `${data.kind} ${data.namespace ? `${data.namespace}/` : ""}${data.name}, ${STATUS_LABEL[data.status]}${data.reason ? ` (${data.reason})` : ""}`;
  const padX = kindShape(data.kind, NODE_W, NODE_H).padX;
  return (
    <div title={chain && !bad ? `${title}. ${CHAIN_TEXT}` : title} className="relative h-full w-full">
      <NodeShape data={data} selected={selected === true} />
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <Handle type="source" position={Position.Right} isConnectable={false} />
      <Handle id={TREE_HANDLE} type="source" position={Position.Bottom} isConnectable={false} style={{ left: TREE_X }} />
      <WarnBadge n={data.warnings} />
      {/* 겹친 카드(Deployment, ReplicaSet)는 앞장이 조금 아래에 있어 글자도 맞춰 내린다. */}
      <div className={`relative flex h-full w-full items-center gap-2 ${data.kind === "Deployment" ? "pt-2.5" : data.kind === "ReplicaSet" ? "pt-1" : ""}`} style={{ paddingLeft: padX + 2, paddingRight: padX + 2 }}>
        <StatusIcon status={data.status} size={bad ? 22 : chain ? 16 : 14} className={bad || chain || data.status !== "healthy" ? "" : "opacity-70"} />
        <span className="flex min-w-0 flex-1 flex-col justify-center">
          <span className="flex items-baseline gap-1.5 text-xs leading-4 font-semibold text-ink-3">
            <span className="shrink-0">{KIND_SHORT[data.kind] ?? data.kind}</span>
            {bad ? (
              <span className={`truncate font-bold ${STATUS_TEXT[data.status]}`}>{data.reason || STATUS_LABEL[data.status]}</span>
            ) : chain ? (
              <span className={`truncate ${STATUS_TEXT[chain]}`}>{CHAIN_TEXT}</span>
            ) : data.status === "terminating" ? (
              <span className={`truncate ${STATUS_TEXT[data.status]}`}>{STATUS_LABEL[data.status]}</span>
            ) : null}
          </span>
          <span className={`line-clamp-2 text-sm leading-4 break-all ${bad || chain ? "font-bold" : "font-medium"} text-ink`}>{data.name}</span>
        </span>
      </div>
    </div>
  );
});

interface LaneData extends Record<string, unknown> {
  lane: Lane;
  status: Status | null;
  reason: string;
  warnings: number;
}
type LaneNode = Node<LaneData, "lane">;
type AnyNode = KNode | LaneNode;

const LANE_TITLE: Record<Exclude<Lane["kind"], "node">, string> = {
  unassigned: "Node 배정 전이거나 알 수 없음",
  aside: "Pod 와 이어지지 않은 리소스",
};
const laneTitle = (lane: Lane) => (lane.kind === "node" ? (lane.node?.name ?? "") : LANE_TITLE[lane.kind]);

/** Node 상자. 안쪽은 클릭이 지나가서 그래프를 끌 수 있고, 머리글을 누르면 그 Node 를 고른다. */
const LaneBox = memo(function LaneBox({ data, selected }: NodeProps<LaneNode>) {
  const { lane, status } = data;
  const bad = status !== null && isProblem(status);
  const border = selected ? "border-accent" : lane.kind === "node" ? "border-ink-3" : "border-line-strong border-dashed";
  return (
    <div className={`relative flex h-full w-full flex-col rounded-xl border-2 ${lane.kind === "node" ? "bg-sunken" : ""} ${border}`} style={bad && !selected ? { borderColor: STATUS_VAR[status] } : undefined}>
      <WarnBadge n={data.warnings} />
      <div
        title={lane.kind === "node" ? `Node ${laneTitle(lane)}${status ? `, ${STATUS_LABEL[status]}` : ""}${data.reason ? ` (${data.reason})` : ""}` : undefined}
        className={`flex shrink-0 items-center gap-2 rounded-t-[10px] border-b px-4 ${lane.kind === "node" ? "pointer-events-auto border-line-strong bg-raised" : "border-line"} ${selected ? "bg-accent-soft" : ""}`}
        style={{ height: LANE_HEADER - 4 }}
      >
        {status ? <StatusIcon status={status} size={20} /> : null}
        <span className="flex min-w-0 flex-1 flex-col">
          {lane.kind === "node" ? <span className="text-xs leading-4 font-semibold text-ink-3">Node{bad && data.reason ? `, ${data.reason}` : ""}</span> : null}
          <span className={`truncate text-base leading-5 font-bold ${lane.kind === "node" ? "text-ink" : "text-ink-2"}`}>{laneTitle(lane)}</span>
        </span>
        <span className="tnum shrink-0 text-sm font-semibold text-ink-2">{lane.kind === "aside" ? `${lane.count}개` : `Pod ${lane.count}개`}</span>
      </div>
    </div>
  );
});

/** 상자 머리글이 화면 위로 밀려나면 어느 Node 인지 위쪽에 계속 보여 준다. */
function LaneHeaders({ lanes }: { lanes: readonly Lane[] }) {
  const { x, y, zoom } = useViewport();
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-[5] h-8 overflow-hidden" aria-hidden>
      {lanes.map((lane) => {
        const top = lane.y * zoom + y;
        const hidden = top + (LANE_HEADER - 4) * zoom > 0 || top + lane.height * zoom < 40;
        if (hidden) return null;
        return (
          <div key={lane.id} className="absolute top-0 truncate rounded-b-md border border-t-0 border-line-strong bg-raised px-3 text-sm leading-[30px] font-bold text-ink" style={{ left: lane.x * zoom + x, width: lane.width * zoom }}>
            {laneTitle(lane)}
          </div>
        );
      })}
    </div>
  );
}

interface ElbowData extends Record<string, unknown> {
  type: EdgeType;
  /** 세로로 꺾이는 x. 없으면 두 리소스의 가운데 */
  midX?: number;
  /** Service 밑에 달린 Endpoints 처럼 아래로 내려갔다가 들어가는 선 */
  tree?: boolean;
}

function ElbowEdge({ id, sourceX, sourceY, targetX, targetY, style, data }: EdgeProps<Edge<ElbowData>>) {
  const path = data?.tree ? `M${sourceX} ${sourceY}V${targetY}H${targetX}` : elbowPath(sourceX, sourceY, targetX, targetY, data?.midX ?? (sourceX + targetX) / 2);
  return <BaseEdge id={id} path={path} style={style} />;
}

const NODE_TYPES = { k8s: K8sNode, lane: LaneBox };
const EDGE_TYPES = { elbow: ElbowEdge };
const TREE_HANDLE = "tree";
const TREE_X = TREE_INDENT / 2;
const HANDLES: KNode["handles"] = [
  { type: "target", position: Position.Left, x: 0, y: NODE_H / 2, width: 1, height: 1 },
  { type: "source", position: Position.Right, x: NODE_W, y: NODE_H / 2, width: 1, height: 1 },
  { id: TREE_HANDLE, type: "source", position: Position.Bottom, x: TREE_X, y: NODE_H, width: 1, height: 1 },
];

const EDGE_STYLE: Record<EdgeType, { stroke: string; strokeWidth: number; strokeDasharray?: string; opacity?: number }> = {
  owns: { stroke: "var(--ink-3)", strokeWidth: 1.5 },
  selects: { stroke: "var(--ink-3)", strokeWidth: 1.5, strokeDasharray: "6 5" },
  runsOn: { stroke: "var(--ink-3)", strokeWidth: 1.5, strokeDasharray: "2 5" },
  binds: { stroke: "var(--ink-3)", strokeWidth: 1.5, strokeDasharray: "12 4 2 4" },
};
const EDGE_LABEL: Record<EdgeType, string> = {
  owns: "소유",
  selects: "Service 가 Pod 선택",
  runsOn: "Pod 이 Node 에서 실행 (Node 상자를 껐을 때, 고른 리소스만)",
  binds: "PVC 와 PV 연결",
};
const EDGE_TYPES_ORDER: readonly EdgeType[] = ["owns", "selects", "runsOn", "binds"];

/**
 * 갱신마다 노드 객체를 새로 만들면 React Flow 가 전부 다시 그린다.
 * uid 별로 이전 객체를 기억해 두고, 위치·상태·선택이 그대로면 같은 객체를 돌려준다.
 * 전부 그대로면 배열 자체도 이전 것을 돌려준다.
 */
/* eslint-disable react-hooks/refs -- 이전 결과와 비교하려는 캐시다. 같은 입력이면 같은 출력이라 렌더 결과에는 영향이 없다. */
function useStableNodes(nodes: readonly GraphNode[], positions: Positions, selectedUid: string | null, chains: ReadonlyMap<string, Status>, warnings: ReadonlyMap<string, number>): KNode[] {
  const cache = useRef<{ byId: Map<string, KNode>; list: KNode[] }>({ byId: new Map(), list: [] });
  return useMemo(() => {
    const prev = cache.current;
    const byId = new Map<string, KNode>();
    const list: KNode[] = [];
    let changed = false;
    for (const n of nodes) {
      const pos = positions.get(n.uid);
      if (!pos) continue; // 새 배치를 기다리는 노드
      const selected = n.uid === selectedUid;
      const chain = chains.get(n.uid) ?? null;
      const warned = warnings.get(n.uid) ?? 0;
      const old = prev.byId.get(n.uid);
      let node: KNode;
      if (
        old &&
        old.position.x === pos.x &&
        old.position.y === pos.y &&
        old.selected === selected &&
        old.data.status === n.status &&
        old.data.reason === n.reason &&
        old.data.chain === chain &&
        old.data.warnings === warned &&
        old.data.name === n.name
      ) {
        node = old;
      } else {
        changed = true;
        node = {
          id: n.uid,
          type: "k8s",
          position: { x: pos.x, y: pos.y },
          width: NODE_W,
          height: NODE_H,
          handles: HANDLES,
          sourcePosition: Position.Right,
          targetPosition: Position.Left,
          selected,
          zIndex: isProblem(n.status) ? 2 : 0,
          data: { kind: n.kind, name: n.name, namespace: n.namespace, status: n.status, reason: n.reason, chain, warnings: warned },
        };
      }
      byId.set(n.uid, node);
      list.push(node);
    }
    if (!changed && list.length === prev.list.length && list.every((n, i) => n === prev.list[i])) return prev.list;
    cache.current = { byId, list };
    return list;
  }, [nodes, positions, selectedUid, chains, warnings]);
}
/* eslint-enable react-hooks/refs */

/** Node 상자 배치의 선. Pod 로 가는 선은 모두 상자 왼쪽 통로에서 꺾인다. */
function buildLaneEdges(edges: readonly GraphEdge[], layout: LaneLayout, kinds: ReadonlyMap<string, Kind>): Edge[] {
  const out: Edge[] = [];
  for (const e of edges) {
    const source = kinds.get(e.source);
    const target = kinds.get(e.target);
    // Node 와 Pod 의 관계는 상자 안에 있는 것으로 보여 준다.
    if (!source || !target || source === "Node" || target === "Node") continue;
    const tree = source === "Service" && (target === "EndpointSlice" || target === "Endpoints");
    const data: ElbowData = { type: e.type };
    if (tree) data.tree = true;
    else if (target === "Pod") data.midX = layout.gutterX + (e.type === "selects" ? 50 : 25);
    out.push({ id: edgeId(e), type: "elbow", source: e.source, target: e.target, ...(tree ? { sourceHandle: TREE_HANDLE } : {}), style: EDGE_STYLE[e.type], focusable: false, selectable: false, data });
  }
  return out;
}

function buildEdges(edges: readonly GraphEdge[], positions: Positions): Edge[] {
  const out: Edge[] = [];
  for (const e of edges) {
    if (!positions.has(e.source) || !positions.has(e.target)) continue;
    out.push({ id: edgeId(e), source: e.source, target: e.target, style: EDGE_STYLE[e.type], focusable: false, selectable: false, data: { type: e.type } });
  }
  return out;
}

function highlight(e: Edge): Edge {
  return { ...e, zIndex: 5, style: { ...e.style, stroke: "var(--accent)", strokeWidth: 2.2, opacity: 1 } };
}

function Legend() {
  return (
    <details className="absolute top-2 left-2 z-10 rounded-md border border-line bg-surface text-xs text-ink-2 shadow-pop">
      <summary className="cursor-pointer px-2.5 py-1.5 text-sm font-semibold text-ink select-none">범례</summary>
      <div className="flex max-h-[60vh] flex-col gap-1.5 overflow-y-auto border-t border-line px-3 py-2">
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 border-b border-line pb-2">
        {KIND_ORDER.map((k) => (
          <span key={k} className="inline-flex items-center gap-2 whitespace-nowrap">
            <KindGlyph kind={k} />
            {k}
          </span>
        ))}
      </div>
      {EDGE_TYPES_ORDER.map((t) => (
        <span key={t} className="inline-flex items-center gap-2 whitespace-nowrap">
          <svg width="30" height="8" aria-hidden>
            <line x1="1" x2="29" y1="4" y2="4" {...EDGE_STYLE[t]} stroke="var(--ink-2)" strokeWidth={1.8} />
          </svg>
          {EDGE_LABEL[t]}
        </span>
      ))}
      <span className="inline-flex items-center gap-2 whitespace-nowrap">
        <svg width="30" height="8" aria-hidden>
          <line x1="1" x2="29" y1="4" y2="4" stroke="var(--st-error)" strokeWidth={3} />
        </svg>
        문제까지 이어지는 소유 관계
      </span>
      <span className="inline-flex items-center gap-2 whitespace-nowrap">
        <span className="inline-flex w-[30px] justify-center text-st-degraded">
          <WarnIcon width={13} height={13} />
        </span>
        숫자: 보는 시점 무렵의 경고 이벤트 수
      </span>
      </div>
    </details>
  );
}

const STATUS_VAR: Record<Status, string> = {
  error: "var(--st-error)",
  degraded: "var(--st-degraded)",
  pending: "var(--st-pending)",
  terminating: "var(--st-terminating)",
  healthy: "var(--st-healthy)",
  unknown: "var(--st-unknown)",
};

const MINIMAP_COLOR: Record<Status, string> = {
  error: "var(--st-error)",
  degraded: "var(--st-degraded)",
  pending: "var(--st-pending)",
  terminating: "var(--st-terminating)",
  healthy: "var(--line-strong)",
  unknown: "var(--line)",
};
const minimapColor = (n: AnyNode) => (n.type === "lane" ? "var(--sunken)" : MINIMAP_COLOR[n.data.status]);
const NO_NODES: readonly GraphNode[] = [];
const PRO_OPTIONS = { hideAttribution: false };
const AUTO_FIT = { padding: 28, minZoom: 0.95, maxZoom: 1.1 };
// Node 상자까지 한눈에 들어오는 편이 낫다.
const LANE_FIT = { padding: 24, minZoom: 0.7, maxZoom: 1.1 };
const FULL_FIT = { padding: 28, minZoom: 0.04, maxZoom: 1 };

function GraphInner() {
  const [url, update] = useUrlState();
  const query = useQuery(graphQuery(url.namespace, url.at, url.problemsOnly));
  const flow = useReactFlow<AnyNode, Edge>();

  const rawNodes = query.data?.nodes;
  const rawEdges = query.data?.edges;
  const filtered = useMemo(
    () => filterGraph(rawNodes ?? [], rawEdges ?? [], { hideEmptyReplicaSets: !url.showEmptyRs, hideIsolated: !url.showIsolated }),
    [rawNodes, rawEdges, url.showEmptyRs, url.showIsolated],
  );
  // 배치와 "구조 키" 에는 runsOn 을 넣지 않는다 (layoutEdges 설명 참고). Pod 이 스케줄돼도 다시 배치하지 않는다.
  const structural = useMemo(() => layoutEdges(filtered.edges), [filtered.edges]);
  const key = useMemo(() => structureKey(filtered.nodes, structural), [filtered.nodes, structural]);
  const [byNode, setByNode] = useStoredFlag("kubescope.graph.byNode", true);
  const elk = useGraphLayout(key, byNode ? NO_NODES : filtered.nodes, structural);
  // 상자 배치는 Pod 가 어느 Node 에 있는지에도 달려 있어 runsOn 까지 키에 넣는다. 가벼워서 바로 계산한다.
  const laneKey = useMemo(() => (byNode ? structureKey(filtered.nodes, filtered.edges) : ""), [byNode, filtered]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 구조 키가 같으면 (상태만 바뀌면) 다시 배치하지 않는다
  const lanes = useMemo(() => (byNode ? laneLayout(filtered.nodes, filtered.edges) : null), [laneKey, byNode]);
  const layout = lanes ? { key: laneKey, positions: lanes.positions, pending: false } : elk;

  const chains = useMemo(() => problemChains(filtered.nodes, filtered.edges), [filtered.nodes, filtered.edges]);
  const problems = useMemo(() => problemOrder(filtered.nodes), [filtered.nodes]);
  const around = useMoments();
  // Node 는 상자로 그리므로 따로 그리지 않는다.
  const drawn = useMemo(() => (byNode ? filtered.nodes.filter((n) => n.kind !== "Node") : filtered.nodes), [byNode, filtered.nodes]);
  const resourceNodes = useStableNodes(drawn, layout.positions, url.uid, chains, around.warnings);
  const nodes = useMemo<AnyNode[]>(() => {
    if (!lanes) return resourceNodes;
    const live = new Map(filtered.nodes.map((n) => [n.uid, n]));
    const boxes = lanes.lanes.map((lane): LaneNode => {
      const node = live.get(lane.id);
      return {
        id: lane.id,
        type: "lane",
        position: { x: lane.x, y: lane.y },
        width: lane.width,
        height: lane.height,
        zIndex: -1,
        selected: lane.id === url.uid,
        focusable: lane.kind === "node",
        selectable: lane.kind === "node",
        style: { pointerEvents: "none" },
        data: { lane, status: node?.status ?? null, reason: node?.reason ?? "", warnings: around.warnings.get(lane.id) ?? 0 },
      };
    });
    return [...boxes, ...resourceNodes];
  }, [lanes, resourceNodes, filtered.nodes, url.uid, around.warnings]);
  const warnTotal = useMemo(() => [...around.warnings.values()].reduce((a, b) => a + b, 0), [around.warnings]);

  // 간선은 배치(=구조)가 바뀔 때만 다시 만든다. 선택된 노드에 닿은 간선만 굵게 바꾼다.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 구조 키가 같으면 간선 집합도 같다
  const baseEdges = useMemo(() => (lanes ? buildLaneEdges(structural, lanes, new Map(filtered.nodes.map((n) => [n.uid, n.kind]))) : buildEdges(structural, layout.positions)), [layout.key, layout.positions, lanes]);
  const allEdges = filtered.edges;
  const statusOf = useMemo(() => new Map(filtered.nodes.map((n) => [n.uid, n.status])), [filtered.nodes]);
  const edges = useMemo(() => {
    const uid = url.uid;
    const out = baseEdges.map((e) => {
      if (uid && (e.source === uid || e.target === uid)) return highlight(e);
      // 문제 리소스까지 내려가는 소유 관계는 그 상태색으로 굵게 그린다.
      if (e.data?.type !== "owns") return e;
      const target = statusOf.get(e.target);
      const tone = target !== undefined && isProblem(target) ? target : chains.get(e.target);
      return tone ? { ...e, zIndex: 3, style: { ...e.style, stroke: STATUS_VAR[tone], strokeWidth: 3 } } : e;
    });
    if (!uid || lanes) return out;
    // Pod → Node 는 고른 리소스의 것만 그린다 (전부 그리면 Node 로 선이 수백 개 몰린다).
    const runsOn = allEdges.filter((e) => e.type === "runsOn" && (e.source === uid || e.target === uid));
    for (const e of buildEdges(runsOn, layout.positions)) out.push(highlight(e));
    return out;
  }, [baseEdges, allEdges, layout.positions, lanes, url.uid, statusOf, chains]);

  // --- 화면 맞춤: 범위(네임스페이스/필터)가 바뀐 뒤 첫 배치에서만 자동으로 맞춘다. 갱신 때는 사용자의 시야를 건드리지 않는다.
  const scopeToken = `${url.namespace ?? ""}|${url.problemsOnly}|${url.showEmptyRs}|${url.showIsolated}|${byNode}`;
  const fitted = useRef<string | null>(null);
  const clickedInGraph = useRef<string | null>(null);
  const hasNodes = nodes.length > 0;
  const selectedUid = url.uid;

  const paneRef = useRef<HTMLDivElement>(null);
  // 고른 리소스의 소유자들이 놓인 자리 (시야를 잡을 때 같이 보이게 한다).
  const chainPositions = useCallback(
    (uid: string) => {
      const out: Array<{ x: number; y: number }> = [];
      let cur = uid;
      for (let depth = 0; depth < 6; depth += 1) {
        const up = allEdges.find((e) => e.type === "owns" && e.target === cur);
        if (!up) break;
        const pos = layout.positions.get(up.source);
        if (pos) out.push(pos);
        cur = up.source;
      }
      return out;
    },
    [allEdges, layout.positions],
  );
  // React Flow 의 fitView 는 노드 변경 콜백에 기대므로(여기서는 노드를 직접 관리한다) 시야를 직접 계산한다.
  const fitTo = useCallback(
    (opts: { padding: number; minZoom: number; maxZoom: number }, duration?: number) => {
      const pane = paneRef.current;
      if (!pane) return null;
      const size = { width: pane.clientWidth, height: pane.clientHeight };
      // 상자의 네 귀퉁이까지 화면에 들어오게 한다.
      const corners = (lanes?.lanes ?? []).flatMap((l) => [{ x: l.x, y: l.y }, { x: l.x + l.width - NODE_W, y: l.y + l.height - NODE_H }]);
      const vp = fitViewport([...layout.positions.values(), ...corners], size, opts);
      if (vp) void flow.setViewport(vp, { duration });
      return vp ? { vp, size } : null;
    },
    [flow, layout.positions, lanes],
  );

  useEffect(() => {
    if (!hasNodes || layout.pending || fitted.current === scopeToken) return;
    const id = requestAnimationFrame(() => {
      fitted.current = scopeToken;
      const fit = fitTo(byNode ? LANE_FIT : AUTO_FIT);
      // 큰 그래프는 글자가 읽히는 배율까지만 줄인다. 그래서 고른 리소스가 화면 밖이면 그쪽으로 옮긴다.
      const target = selectedUid ? layout.positions.get(selectedUid) : undefined;
      if (fit && target && selectedUid && !isNodeVisible(target, fit.vp, fit.size)) {
        void flow.setViewport(focusViewport(target, chainPositions(selectedUid), fit.size, fit.vp.zoom));
      }
    });
    return () => cancelAnimationFrame(id);
  }, [hasNodes, layout.pending, layout.positions, scopeToken, selectedUid, flow, fitTo, chainPositions, byNode]);

  // 목록·피드에서 고른 리소스로 시야를 옮긴다 (그래프 안에서 누른 것은 이미 보이므로 그대로 둔다).
  const centeredFor = useRef<string | null>(selectedUid);
  useEffect(() => {
    if (centeredFor.current === selectedUid) return;
    centeredFor.current = selectedUid;
    if (!selectedUid || clickedInGraph.current === selectedUid) return;
    const target = layout.positions.get(selectedUid);
    const pane = paneRef.current;
    if (target && pane) {
      const size = { width: pane.clientWidth, height: pane.clientHeight };
      void flow.setViewport(focusViewport(target, chainPositions(selectedUid), size, Math.max(flow.getZoom(), 1)), { duration: 250 });
    }
  }, [selectedUid, layout.positions, flow, chainPositions]);

  // 상세 패널이 열려 그래프가 좁아지면 방금 누른 리소스가 가려질 수 있다. 그때만 시야를 옮긴다.
  const paneWidth = useElementSize(paneRef)?.width;
  useEffect(() => {
    const pane = paneRef.current;
    const target = selectedUid ? layout.positions.get(selectedUid) : undefined;
    if (!pane || !target || clickedInGraph.current !== selectedUid) return;
    const size = { width: pane.clientWidth, height: pane.clientHeight };
    const vp = flow.getViewport();
    if (!isNodeVisible(target, vp, size)) void flow.setViewport({ ...vp, x: Math.min(vp.x, size.width - 24 - (target.x + NODE_W) * vp.zoom) }, { duration: 200 });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 폭이 바뀔 때만 본다
  }, [paneWidth]);

  const onNodeClick = useCallback(
    (_: unknown, node: AnyNode) => {
      if (node.type === "lane" && node.data.lane.kind !== "node") return;
      clickedInGraph.current = node.id;
      update({ uid: node.id }, { replace: false });
    },
    [update],
  );

  const fitAll = useCallback(() => void fitTo(FULL_FIT, 250), [fitTo]);

  // "문제 N건": 누를 때마다 다음(또는 이전) 문제 리소스를 고르고 그쪽으로 시야를 옮긴다.
  const problemIndex = problems.findIndex((n) => n.uid === selectedUid);
  const cycleProblem = useCallback(
    (dir: 1 | -1) => {
      if (problems.length === 0) return;
      const next = problemIndex < 0 ? (dir > 0 ? 0 : problems.length - 1) : (problemIndex + dir + problems.length) % problems.length;
      const target = problems[next];
      if (!target) return;
      clickedInGraph.current = null;
      update({ uid: target.uid }, { replace: selectedUid !== null && problemIndex >= 0 });
    },
    [problems, problemIndex, selectedUid, update],
  );

  const hiddenTotal = filtered.hiddenReplicaSets + filtered.hiddenIsolated;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-5 gap-y-1.5 border-b border-line bg-surface px-5 py-2">
        {query.data ? (
          problems.length > 0 ? (
            <div className="flex items-center overflow-hidden rounded-md border-2 border-st-error text-st-error" role="group" aria-label="문제 리소스 차례로 보기">
              <button type="button" onClick={() => cycleProblem(-1)} aria-label="이전 문제 리소스" title="이전 문제 리소스" className="inline-flex h-8 w-8 items-center justify-center hover:bg-st-error-soft">
                <ChevronLeftIcon width={15} height={15} />
              </button>
              <button type="button" onClick={() => cycleProblem(1)} title="누를 때마다 다음 문제 리소스로 이동합니다" className="tnum inline-flex h-8 items-center gap-2 border-x-2 border-st-error bg-st-error-soft px-3 text-sm font-bold">
                문제 {problems.length.toLocaleString("ko-KR")}건
                {problemIndex >= 0 ? (
                  <span className="font-semibold">
                    {problemIndex + 1}번째 보는 중
                  </span>
                ) : (
                  <span className="font-semibold">차례로 보기</span>
                )}
              </button>
              <button type="button" onClick={() => cycleProblem(1)} aria-label="다음 문제 리소스" title="다음 문제 리소스" className="inline-flex h-8 w-8 items-center justify-center hover:bg-st-error-soft">
                <ChevronRightIcon width={15} height={15} />
              </button>
            </div>
          ) : (
            <span className="inline-flex h-8 items-center gap-2 rounded-md bg-st-healthy-soft px-3 text-sm font-bold text-st-healthy">
              <StatusIcon status="healthy" size={16} decorative />
              {url.at === null ? "문제 없음" : "이 시각에 문제 상태인 리소스 없음"}
            </span>
          )
        ) : null}
        {warnTotal > 0 ? (
          <span className="inline-flex h-8 items-center gap-2 rounded-md bg-st-degraded-soft px-3 text-sm font-bold text-st-degraded" title="경고 이벤트는 리소스의 상태를 바꾸지 않을 수 있습니다. 그래프에서는 숫자 표시로, 아래 목록에서는 내용으로 볼 수 있습니다.">
            <WarnIcon width={15} height={15} />
            {url.clip ? "이 구간" : "이 무렵"} 경고 {warnTotal.toLocaleString("ko-KR")}건
          </span>
        ) : null}
        <Toggle checked={url.problemsOnly} onChange={(v) => update({ problemsOnly: v })} title="오류·저하·대기 상태인 리소스와 그 소유자만 봅니다">
          문제 있는 것만
        </Toggle>
        <Toggle checked={byNode} onChange={setByNode} title="Node 를 큰 상자로 그리고 그 안에 Pod 를 놓습니다. 끄면 관계만으로 배치합니다">
          Node 상자
        </Toggle>
        <Toggle checked={!url.showEmptyRs} onChange={(v) => update({ showEmptyRs: !v })} title="Pod 이 없는 ReplicaSet (지난 롤아웃의 흔적) 을 숨깁니다">
          빈 ReplicaSet 숨기기
        </Toggle>
        <Toggle checked={!url.showIsolated} onChange={(v) => update({ showIsolated: !v })} title="다른 리소스와 관계가 없는 것 (ConfigMap 등) 을 숨깁니다. 문제 상태인 것은 항상 보입니다">
          관계 없는 리소스 숨기기
        </Toggle>
        <span className="tnum ml-auto flex items-center gap-3 text-xs text-ink-3">
          {query.data ? (
            <span>
              리소스 {filtered.nodes.length.toLocaleString("ko-KR")}개, 관계 {filtered.edges.length.toLocaleString("ko-KR")}개
              {hiddenTotal > 0 ? `, 숨김 ${hiddenTotal.toLocaleString("ko-KR")}개` : ""}
            </span>
          ) : null}
          {layout.pending && hasNodes ? <span role="status">배치 다시 계산 중…</span> : null}
          {query.isError && query.data ? <span className="font-semibold text-st-error">갱신 실패, 이전 결과 표시 중</span> : null}
          <button type="button" onClick={fitAll} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong px-2.5 text-sm font-semibold text-ink hover:bg-raised">
            <FitIcon width={14} height={14} />
            전체 보기
          </button>
        </span>
      </div>
      {query.data?.truncated ? (
        <p className="shrink-0 border-b border-line bg-st-degraded-soft px-5 py-2 text-sm font-medium text-st-degraded">
          리소스가 2,000개를 넘어 일부만 그렸습니다. 네임스페이스를 고르거나 '문제 있는 것만' 을 켜서 범위를 좁히세요.
        </p>
      ) : null}
      <div ref={paneRef} className="relative min-h-0 flex-1 bg-bg">
        {query.isPending ? (
          <div className="p-4">
            <SkeletonBlock className="h-40 w-full" />
          </div>
        ) : query.isError && !query.data ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : filtered.nodes.length === 0 ? (
          url.problemsOnly ? (
            <EmptyState
              title="문제 있는 리소스가 없습니다"
              hint="이 시점에는 오류·저하·대기 상태인 리소스가 없습니다."
              action={
                <button type="button" onClick={() => update({ problemsOnly: false })} className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised">
                  전체 리소스 보기
                </button>
              }
            />
          ) : (
            <EmptyState
              title="그릴 관계가 없습니다"
              hint={hiddenTotal > 0 ? `숨긴 리소스가 ${hiddenTotal}개 있습니다. 위의 숨기기 스위치를 꺼 보세요.` : "이 시점에 수집된 리소스가 없습니다."}
            />
          )
        ) : !hasNodes ? (
          <div className="flex h-full items-center justify-center text-base text-ink-2" role="status">
            그래프 배치를 계산하는 중…
          </div>
        ) : (
          <ReactFlow<AnyNode, Edge>
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodeClick={onNodeClick}
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable
            edgesFocusable={false}
            elementsSelectable
            // 고른 것을 맨 앞으로 올리면 Node 상자가 안의 Pod 를 덮는다.
            elevateNodesOnSelect={false}
            onlyRenderVisibleElements
            minZoom={0.04}
            maxZoom={1.75}
            proOptions={PRO_OPTIONS}
            attributionPosition="top-right"
            aria-label="리소스 관계 그래프"
          >
            <Background variant={BackgroundVariant.Dots} gap={26} size={1.2} color="var(--line)" />
            <Controls showInteractive={false} showFitView={false} position="bottom-right" aria-label="확대/축소" />
            {nodes.length > 60 ? <MiniMap<AnyNode> pannable zoomable position="bottom-left" nodeColor={minimapColor} nodeStrokeWidth={0} maskColor="color-mix(in srgb, var(--bg) 70%, transparent)" bgColor="var(--surface)" style={{ width: 200, height: 128 }} ariaLabel="미니맵" /> : null}
          </ReactFlow>
        )}
        {lanes && hasNodes ? <LaneHeaders lanes={lanes.lanes} /> : null}
        <Legend />
      </div>
    </div>
  );
}

export default function GraphView() {
  return (
    <ReactFlowProvider>
      <GraphInner />
    </ReactFlowProvider>
  );
}
