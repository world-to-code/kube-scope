import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Link } from "react-router";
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
  Panel,
  useStore,
  useViewport,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type ReactFlowState,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { graphQuery, resourceDetailQuery } from "../../api/queries";
import type { EdgeType, GraphEdge, GraphNode, Kind, Status } from "../../api/types";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, FitIcon, WarnIcon } from "../../components/icons";
import { EmptyState, ErrorState, SkeletonBlock, Toggle } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { KindGlyph } from "../../components/KindGlyph";
import { STATUS_TEXT } from "../../components/statusClasses";
import { OLD_REPLICA_SETS } from "../../lib/oldReplicaSets";
import { edgeId, filterGraph, focusGraph, namespaceQuotas, problemChains, problemOrder, QUOTA_WARN, structureKey, type NamespaceQuota } from "../../lib/graph";
import { KIND_ORDER, KIND_SHORT, CLUSTER_NAMESPACE_PARAM, graphNamespace, kindLabel, namespaceLabel, namespaceParam } from "../../lib/kinds";
import { kindShape } from "../../lib/kindShape";
import { ShapeLayers } from "../../components/ShapeLayers";
import { carrySearch, useUrlState } from "../../lib/params";
import { STATUS_LABEL, isProblem, worstStatus } from "../../lib/status";
import { NodeMenu } from "./NodeMenu";
import { fitViewport, focusViewport, isNodeVisible, layoutEdges, type Positions } from "./layout";
import { NODE_H, NODE_W } from "./layout";
import { useChangeCount, useElementSize } from "../../lib/hooks";
import { useStoredFlag } from "../../lib/storage";
import { EDGE_STYLE, HANDLES, LEFT_HANDLE, TREE_HANDLE, TREE_X, buildLaneEdges, edgePath, type ElbowData } from "./edges";
import { FRAME_HEADER, LANE_HEADER, laneLayout, type Frame, type Lane } from "./lanes";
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
  const changes = useChangeCount(data.status);
  return (
    <svg width={NODE_W} height={NODE_H} viewBox={`0 0 ${NODE_W} ${NODE_H}`} aria-hidden className="graph-shape absolute inset-0 overflow-visible" strokeLinejoin="round">
      {changes > 0 ? <path key={changes} d={shape.body} fill="none" stroke={STATUS_VAR[data.status]} className="scene-burst" /> : null}
      {bad ? <path d={shape.body} fill="none" stroke={stroke} strokeWidth={14} opacity={0.22} className={data.status === "error" ? "shape-pulse" : ""} /> : null}
      {selected ? (
        <>
          <path d={shape.body} fill="none" stroke="var(--accent)" strokeWidth={11} />
          <path d={shape.body} fill="none" stroke="var(--bg)" strokeWidth={5} />
        </>
      ) : null}
      <g fill="var(--surface)" stroke={stroke} color={stroke} strokeWidth={bad ? 2.5 : tone ? 2 : 1.2} strokeDasharray={data.status === "terminating" ? "5 4" : undefined}>
        <ShapeLayers shape={shape} bodyFill={bad ? `var(--st-${data.status}-soft)` : undefined} dashedBody={data.status !== "terminating"} />
      </g>
    </svg>
  );
}

const K8sNode = memo(function K8sNode({ data, selected }: NodeProps<KNode>) {
  const bad = isProblem(data.status);
  const chain = data.chain;
  const title = `${data.kind} ${data.namespace ? `${data.namespace}/` : ""}${data.name}, ${STATUS_LABEL[data.status]}${data.reason ? ` (${data.reason})` : ""}`;
  const { padL, padR } = kindShape(data.kind, NODE_W, NODE_H);
  return (
    <div title={chain && !bad ? `${title}. ${CHAIN_TEXT}` : title} className="relative h-full w-full">
      <NodeShape data={data} selected={selected === true} />
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <Handle type="source" position={Position.Right} isConnectable={false} />
      <Handle id={LEFT_HANDLE} type="source" position={Position.Left} isConnectable={false} />
      <Handle id={TREE_HANDLE} type="source" position={Position.Bottom} isConnectable={false} style={{ left: TREE_X }} />
      <WarnBadge n={data.warnings} />
      {/* 겹친 카드(Deployment, ReplicaSet)는 앞장이 조금 아래에 있어 글자도 맞춰 내린다. */}
      <div className={`relative flex h-full w-full items-center gap-2 ${data.kind === "Deployment" ? "pt-2.5" : data.kind === "ReplicaSet" ? "pt-1" : ""}`} style={{ paddingLeft: padL + 2, paddingRight: padR + 2 }}>
        <StatusIcon status={data.status} size={bad ? 22 : chain ? 16 : 14} className={bad || chain || data.status !== "healthy" ? "" : "opacity-70"} />
        <span className="flex min-w-0 flex-1 flex-col justify-center">
          <span className="flex items-baseline gap-1.5 text-xs leading-4 font-semibold text-ink-3">
            <span className="inline-flex shrink-0 items-center gap-1 self-center"><KindGlyph kind={data.kind} size={13} />{KIND_SHORT[data.kind] ?? data.kind}</span>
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
  /** 고른 Node 인가 */
  active: boolean;
  lane: Lane;
  status: Status | null;
  reason: string;
  warnings: number;
}
type LaneNode = Node<LaneData, "lane">;
type AnyNode = KNode | LaneNode | FrameNode;

const LANE_TITLE: Record<Exclude<Lane["kind"], "node">, string> = {
  unassigned: "Node 배정 전이거나 알 수 없음",
  aside: "Pod 와 이어지지 않은 리소스",
};
const laneTitle = (lane: Lane) => (lane.kind === "node" ? (lane.node?.name ?? "") : LANE_TITLE[lane.kind]);

/** Node 상자. 안쪽은 클릭이 지나가서 그래프를 끌 수 있고, 머리글을 누르면 그 Node 를 고른다. */
const LaneBox = memo(function LaneBox({ data }: NodeProps<LaneNode>) {
  const { lane, status, active } = data;
  const bad = status !== null && isProblem(status);
  const border = active ? "border-accent" : lane.kind === "node" ? "border-ink-3" : "border-line-strong border-dashed";
  return (
    <div className={`relative flex h-full w-full flex-col rounded-xl border-2 ${lane.kind === "node" ? "bg-sunken" : ""} ${border}`} style={bad && !active ? { borderColor: STATUS_VAR[status] } : undefined}>
      <WarnBadge n={data.warnings} />
      <div
        title={lane.kind === "node" ? `Node ${laneTitle(lane)}${status ? `, ${STATUS_LABEL[status]}` : ""}${data.reason ? ` (${data.reason})` : ""}` : undefined}
        className={`flex shrink-0 items-center gap-2 rounded-t-[10px] border-b px-4 ${lane.kind === "node" ? "pointer-events-auto border-line-strong bg-raised" : "border-line"} ${active ? "bg-accent-soft" : ""}`}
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

interface FrameData extends Record<string, unknown> {
  frame: Frame;
  /** 숨긴, 연결 없는 리소스 수 */
  isolated: number;
  worst: Status | null;
  problems: number;
  /** 가장 많이 찬 할당량 */
  quota: NamespaceQuota | null;
}
type FrameNode = Node<FrameData, "frame">;

const zoomOf = (s: ReactFlowState) => s.transform[2];

/** 네임스페이스 상자. 멀리서 봐도 이름이 읽히게, 줄인 만큼 글자를 키운다. */
// 전체 네임스페이스를 한눈에 보는 배율에서는 이름이 작다. 들어가는 방법을 알려 준다.
function FrameHint() {
  const zoom = useStore(zoomOf);
  if (zoom >= 0.6) return null;
  return (
    <Panel position="bottom-center" className="pointer-events-none whitespace-nowrap rounded-full border border-line bg-surface/95 px-3.5 py-1.5 text-sm text-ink-2 shadow-sm">
      네임스페이스 이름을 누르면 그곳만 크게 봅니다
    </Panel>
  );
}

const FrameBox = memo(function FrameBox({ data }: NodeProps<FrameNode>) {
  const zoom = useStore(zoomOf);
  const { frame, isolated, problems, worst, quota } = data;
  const title = Math.min(48, Math.max(22, 15 / zoom));
  const small = Math.min(30, Math.max(15, 11 / zoom));
  return (
    <div className="flex h-full w-full flex-col rounded-2xl border-2 border-line-strong bg-surface/40" style={worst ? { borderColor: STATUS_VAR[worst] } : undefined}>
      <div
        title={`${namespaceLabel(frame.namespace)}: 누르면 이 네임스페이스만 봅니다`}
        className="pointer-events-auto flex shrink-0 items-center gap-4 overflow-hidden rounded-t-[14px] px-6 whitespace-nowrap hover:bg-raised"
        style={{ height: FRAME_HEADER - 12 }}
      >
        {frame.namespace ? (
          <span className="shrink-0 font-semibold text-ink-3" style={{ fontSize: small }}>
            네임스페이스
          </span>
        ) : null}
        <span className="min-w-0 truncate font-bold text-ink" style={{ fontSize: title, lineHeight: 1.1 }}>
          {namespaceLabel(frame.namespace)}
        </span>
        {worst ? (
          <span className={`tnum shrink-0 font-bold ${STATUS_TEXT[worst]}`} style={{ fontSize: small }}>
            문제 {problems}
          </span>
        ) : null}
        {quota ? (
          <button
            type="button"
            data-quota={quota.uid}
            title={`할당량 ${quota.name}: ${quota.item} 를 ${quota.percent}% 썼습니다. 누르면 이 할당량을 봅니다`}
            className={`tnum nopan shrink-0 rounded-full border px-3 py-0.5 font-semibold hover:bg-sunken ${quota.percent >= QUOTA_WARN ? "border-st-degraded text-st-degraded" : "border-line-strong text-ink-2"}`}
            style={{ fontSize: small }}
          >
            할당량 {quota.percent}%
          </button>
        ) : null}
        {isolated > 0 ? (
          <button
            type="button"
            data-isolated
            title="워크로드나 Pod 와 이어지지 않은 리소스입니다. 누르면 이 네임스페이스에서 모두 봅니다"
            className="tnum nopan ml-auto shrink-0 rounded-full border border-dashed border-ink-3 px-3 py-0.5 font-semibold text-ink-2 hover:bg-sunken hover:text-ink"
            style={{ fontSize: small }}
          >
            연결 없음 {isolated}
          </button>
        ) : null}
      </div>
    </div>
  );
});

/** 머리글이 화면 위로 밀려나면 어느 네임스페이스의 어느 Node 인지 위쪽에 계속 보여 준다. */
function StickyHeaders({ lanes, frames }: { lanes: readonly Lane[]; frames: readonly Frame[] }) {
  const { x, y, zoom } = useViewport();
  const items = [
    ...frames.map((f) => ({ id: f.id, label: namespaceLabel(f.namespace), x: f.x, y: f.y, width: f.width, height: f.height, header: FRAME_HEADER, row: 0 })),
    ...lanes.map((l) => ({ id: l.id, label: laneTitle(l), x: l.x, y: l.y, width: l.width, height: l.height, header: LANE_HEADER - 4, row: frames.length > 0 ? 1 : 0 })),
  ];
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-[5] h-[60px] overflow-hidden" aria-hidden>
      {items.map((it) => {
        const top = it.y * zoom + y;
        const offset = it.row * 28;
        if (top + it.header * zoom > offset || top + it.height * zoom < offset + 40) return null;
        const left = Math.max(0, it.x * zoom + x);
        const width = (it.x + it.width) * zoom + x - left;
        if (width < 40) return null;
        return (
          <div
            key={it.id}
            className={`absolute truncate border border-line-strong px-3 text-sm leading-[26px] font-bold ${it.row === 0 && frames.length > 0 ? "bg-surface text-ink" : "bg-raised text-ink-2"}`}
            style={{ left, width, top: offset }}
          >
            {it.label}
          </div>
        );
      })}
    </div>
  );
}

function ElbowEdge({ id, sourceX, sourceY, targetX, targetY, style, data }: EdgeProps<Edge<ElbowData>>) {
  return <BaseEdge id={id} path={edgePath(sourceX, sourceY, targetX, targetY, data)} style={style} />;
}

const NODE_TYPES = { k8s: K8sNode, lane: LaneBox, frame: FrameBox };
const EDGE_TYPES = { elbow: ElbowEdge };
const EDGE_LABEL: Record<EdgeType, string> = {
  owns: "소유",
  selects: "Service 가 Pod 선택",
  runsOn: "Pod 이 Node 에서 실행 (Node 상자를 껐을 때, 고른 리소스만)",
  binds: "PVC 와 PV 연결",
  uses: "Pod 가 쓰는 PVC·ConfigMap·ServiceAccount",
  scales: "HPA 가 개수 조절",
  routes: "들어오는 경로 (다른 네임스페이스로 가는 선은 고르거나 집중해서 볼 때만)",
  protects: "PodDisruptionBudget 이 보호하는 Pod",
  refers: "공용 설정",
};
// refers(공용 설정)는 그래프에 오지 않아 범례에도 없다.
const EDGE_TYPES_ORDER: readonly EdgeType[] = ["owns", "routes", "selects", "scales", "uses", "protects", "binds", "runsOn"];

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

/** 도구 모음에서 여는 작은 창. 바깥을 누르거나 Escape 를 누르면 닫힌다. */
function Popover({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as globalThis.Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation(); // 집중 보기까지 같이 빠져나가지 않게
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button ref={button} type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong px-2.5 text-sm font-semibold text-ink hover:bg-raised">
        {label}
        <ChevronDownIcon width={13} height={13} />
      </button>
      {open ? <div className="rise-in absolute top-full left-0 z-20 mt-1 max-h-[60vh] overflow-y-auto rounded-md border border-line bg-surface p-3 text-xs text-ink-2 shadow-pop">{children}</div> : null}
    </div>
  );
}

function Legend() {
  return (
    <div className="flex flex-col gap-1.5">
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
      <p className="border-t border-line pt-2 font-semibold">더블클릭: 그 리소스와 연결된 것만 보기. 네임스페이스 이름 클릭: 그 네임스페이스만 보기</p>
    </div>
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
const minimapColor = (n: AnyNode) => (n.type === "k8s" ? MINIMAP_COLOR[n.data.status] : n.type === "frame" ? "var(--raised)" : "var(--sunken)");
/** 이 노드가 나타내는 리소스. 네임스페이스나 그 밖의 묶음이면 null */
const resourceUid = (n: AnyNode): string | null => (n.type === "k8s" ? n.id : n.type === "lane" ? (n.data.lane.node?.uid ?? null) : null);
const NO_NODES: readonly GraphNode[] = [];
const PRO_OPTIONS = { hideAttribution: false };
const AUTO_FIT = { padding: 28, minZoom: 0.95, maxZoom: 1.1 };
// Node 상자까지 한눈에 들어오는 편이 낫다.
const LANE_FIT = { padding: 24, minZoom: 0.7, maxZoom: 1.1 };
// 전체 네임스페이스: 이름이 읽히는 배율까지 줄여서 여러 상자를 한 번에 보여 준다.
const FRAME_FIT = { padding: 20, minZoom: 0.26, maxZoom: 1 };
// 연결된 것만 볼 때: 이어진 것이 다 들어오는 것이 먼저다.
const FOCUS_FIT = { padding: 24, minZoom: 0.4, maxZoom: 1.1 };
const FULL_FIT = { padding: 28, minZoom: 0.04, maxZoom: 1 };

function GraphInner({ lead, trail }: { lead?: ReactNode; trail?: ReactNode }) {
  const [url, update] = useUrlState();
  // 집중한 리소스의 종류 (상세 패널이 이미 읽은 것을 함께 쓴다). 네임스페이스를 고른 채 Gateway 에 집중하면 전체를 읽는다.
  const needKind = url.focus !== null && url.namespace !== null;
  const focusDetail = useQuery({
    ...resourceDetailQuery(url.focus ?? "", url.at),
    enabled: needKind,
    select: (d) => d.resource.kind,
  });
  const focusKind = focusDetail.data;
  // 종류를 알아야 어느 범위를 읽을지 정해진다. 모르는 채 먼저 읽으면 종류가 온 뒤 그래프를 한 번 더 받는다.
  const query = useQuery({
    ...graphQuery(graphNamespace(url.namespace, url.focus, focusKind), url.at, url.problemsOnly && url.focus === null),
    enabled: !(needKind && focusDetail.isPending),
  });
  const flow = useReactFlow<AnyNode, Edge>();

  const [showOld, setShowOld] = useStoredFlag(OLD_REPLICA_SETS, false);
  const rawNodes = query.data?.nodes;
  const rawEdges = query.data?.edges;
  const focus = url.focus;
  const focusNode = useMemo(() => (focus ? (rawNodes ?? []).find((n) => n.uid === focus) : undefined), [focus, rawNodes]);
  const quotas = useMemo(() => namespaceQuotas(rawNodes ?? []), [rawNodes]);
  const filtered = useMemo(() => {
    const all = rawNodes ?? [];
    const links = rawEdges ?? [];
    if (!focus) return filterGraph(all, links, { hideEmptyReplicaSets: !showOld, hideIsolated: !url.showIsolated, hideDetails: !url.showDetails });
    // 집중해서 볼 때는 세부 종류까지 모두. 지난 롤아웃의 빈 ReplicaSet 만 스위치를 따른다.
    const base = filterGraph(all, links, { hideEmptyReplicaSets: !showOld, hideIsolated: false, keep: focus });
    return { ...base, hiddenReplicaSets: 0, ...focusGraph(base.nodes, base.edges, focus) };
  }, [rawNodes, rawEdges, focus, showOld, url.showIsolated, url.showDetails]);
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
  const resourceNodes = useStableNodes(drawn, layout.positions, url.uid ?? focus, chains, around.warnings);
  const nodes = useMemo<AnyNode[]>(() => {
    if (!lanes) return resourceNodes;
    const live = new Map(filtered.nodes.map((n) => [n.uid, n]));
    const boxes = lanes.lanes.map((lane): LaneNode => {
      const node = lane.node ? live.get(lane.node.uid) : undefined;
      return {
        id: lane.id,
        type: "lane",
        position: { x: lane.x, y: lane.y },
        width: lane.width,
        height: lane.height,
        zIndex: -1,
        focusable: lane.kind === "node",
        selectable: lane.kind === "node",
        style: { pointerEvents: "none" },
        data: { lane, status: node?.status ?? null, reason: node?.reason ?? "", warnings: lane.node ? (around.warnings.get(lane.node.uid) ?? 0) : 0,
          // React Flow 의 selected 를 쓰면, 고른 채로 처음 그려질 때 elevateNodesOnSelect 와 상관없이 앞으로 올라와 Pod 를 덮는다.
          active: lane.node !== null && lane.node.uid === (url.uid ?? focus) },
      };
    });
    const bad = new Map<string, Status[]>();
    for (const n of filtered.nodes) {
      if (!isProblem(n.status)) continue;
      const list = bad.get(n.namespace);
      if (list) list.push(n.status);
      else bad.set(n.namespace, [n.status]);
    }
    const frames = lanes.frames.map((frame): FrameNode => {
      const statuses = bad.get(frame.namespace) ?? [];
      return {
        id: frame.id,
        type: "frame",
        position: { x: frame.x, y: frame.y },
        width: frame.width,
        height: frame.height,
        zIndex: -2,
        selectable: false,
        ariaLabel: `네임스페이스 ${namespaceLabel(frame.namespace)}`,
        style: { pointerEvents: "none" },
        data: { frame, quota: quotas.get(frame.namespace) ?? null, isolated: filtered.isolatedByNamespace.get(frame.namespace) ?? 0, problems: statuses.length, worst: statuses.length > 0 ? worstStatus(statuses) : null },
      };
    });
    return [...frames, ...boxes, ...resourceNodes];
  }, [lanes, resourceNodes, filtered, quotas, url.uid, focus, around.warnings]);
  const warnTotal = useMemo(() => [...around.warnings.values()].reduce((a, b) => a + b, 0), [around.warnings]);

  // 간선은 배치(=구조)가 바뀔 때만 다시 만든다. 선택된 노드에 닿은 간선만 굵게 바꾼다.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 구조 키가 같으면 간선 집합도 같다
  const baseEdges = useMemo(() => (lanes ? buildLaneEdges(structural, lanes, new Map(filtered.nodes.map((n) => [n.uid, n.kind]))) : buildEdges(structural, layout.positions)), [layout.key, layout.positions, lanes]);
  const allEdges = filtered.edges;
  const statusOf = useMemo(() => new Map(filtered.nodes.map((n) => [n.uid, n.status])), [filtered.nodes]);
  const spaceOf = useMemo(() => new Map(filtered.nodes.map((n) => [n.uid, n.namespace])), [filtered.nodes]);
  const edges = useMemo(() => {
    const uid = url.uid;
    // 네임스페이스를 넘는 경로(Gateway → HTTPRoute)를 다 그리면 긴 선이 다른 상자 위를 지난다. 고르거나 집중해서 볼 때만 그린다.
    const far = (e: Edge) => e.data?.type === "routes" && spaceOf.get(e.source) !== spaceOf.get(e.target);
    const shown = !lanes || focus ? baseEdges : baseEdges.filter((e) => !far(e) || e.source === uid || e.target === uid);
    const out = shown.map((e) => {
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
  }, [baseEdges, allEdges, layout.positions, lanes, url.uid, focus, statusOf, spaceOf, chains]);

  // --- 화면 맞춤: 범위(네임스페이스/필터)가 바뀐 뒤 첫 배치에서만 자동으로 맞춘다. 갱신 때는 사용자의 시야를 건드리지 않는다.
  const scopeToken = `${url.namespace ?? ""}|${url.problemsOnly}|${showOld}|${url.showIsolated}|${url.showDetails}|${focus ?? ""}|${byNode}`;
  const fitted = useRef<string | null>(null);
  const clickedInGraph = useRef<string | null>(null);
  const hasNodes = nodes.length > 0;
  const stale = query.isPlaceholderData;
  const framed = (lanes?.frames.length ?? 0) > 0;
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
      const corners = [...(lanes?.lanes ?? []), ...(lanes?.frames ?? [])].flatMap((l) => [{ x: l.x, y: l.y }, { x: l.x + l.width - NODE_W, y: l.y + l.height - NODE_H }]);
      const vp = fitViewport([...layout.positions.values(), ...corners], size, opts);
      if (vp) void flow.setViewport(vp, { duration });
      return vp ? { vp, size } : null;
    },
    [flow, layout.positions, lanes],
  );

  useEffect(() => {
    // 범위를 바꾼 직후에는 이전 범위의 데이터가 잠깐 남아 있다. 거기에 맞추면 새 그래프가 엉뚱한 곳에 놓인다.
    if (!hasNodes || layout.pending || stale || fitted.current === scopeToken) return;
    const id = requestAnimationFrame(() => {
      fitted.current = scopeToken;
      const fit = fitTo(focus ? FOCUS_FIT : !byNode ? AUTO_FIT : framed ? FRAME_FIT : LANE_FIT);
      if (focus) return;
      // 큰 그래프는 글자가 읽히는 배율까지만 줄인다. 그래서 고른 리소스가 화면 밖이면 그쪽으로 옮긴다.
      const target = selectedUid ? layout.positions.get(selectedUid) : undefined;
      if (fit && target && selectedUid && !isNodeVisible(target, fit.vp, fit.size)) {
        void flow.setViewport(focusViewport(target, chainPositions(selectedUid), fit.size, fit.vp.zoom));
      }
    });
    return () => cancelAnimationFrame(id);
  }, [hasNodes, layout.pending, layout.positions, scopeToken, selectedUid, flow, fitTo, chainPositions, byNode, framed, focus, stale]);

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
    if (focus && clickedInGraph.current === null) {
      if (hasNodes && !stale) fitTo(FOCUS_FIT, 200);
      return;
    }
    const pane = paneRef.current;
    const target = selectedUid ? layout.positions.get(selectedUid) : undefined;
    if (!pane || !target || clickedInGraph.current !== selectedUid) return;
    const size = { width: pane.clientWidth, height: pane.clientHeight };
    const vp = flow.getViewport();
    if (!isNodeVisible(target, vp, size)) void flow.setViewport({ ...vp, x: Math.min(vp.x, size.width - 24 - (target.x + NODE_W) * vp.zoom) }, { duration: 200 });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 폭이 바뀔 때만 본다
  }, [paneWidth]);

  const onNodeClick = useCallback(
    (event: MouseEvent, node: AnyNode) => {
      if (node.type === "frame") {
        const namespace = namespaceParam(node.data.frame.namespace);
        const quota = event.target instanceof Element ? event.target.closest("[data-quota]")?.getAttribute("data-quota") : null;
        if (quota) {
          update({ namespace, uid: quota }, { replace: false });
          return;
        }
        const isolated = event.target instanceof Element && event.target.closest("[data-isolated]") !== null;
        update(isolated ? { namespace, uid: null, showIsolated: true } : { namespace, uid: null }, { replace: false });
        return;
      }
      const uid = resourceUid(node);
      if (!uid) return;
      clickedInGraph.current = uid;
      update({ uid }, { replace: false });
    },
    [update],
  );
  const onNodeDoubleClick = useCallback(
    (_: unknown, node: AnyNode) => {
      const uid = resourceUid(node);
      if (!uid) return;
      // 연결된 것만 남기고, 그 리소스의 상세도 함께 보여 준다.
      clickedInGraph.current = null;
      update({ uid, focus: uid }, { replace: false });
    },
    [update],
  );
  const [menu, setMenu] = useState<{ node: GraphNode; x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const onNodeContextMenu = useCallback(
    (event: MouseEvent, node: AnyNode) => {
      const uid = resourceUid(node);
      const target = uid ? (rawNodes ?? []).find((n) => n.uid === uid) : undefined;
      if (!target) return; // 네임스페이스 상자 등은 브라우저의 메뉴 그대로
      event.preventDefault();
      setMenu({ node: target, x: event.clientX, y: event.clientY });
    },
    [rawNodes],
  );
  const openDetail = useCallback(
    (uid: string) => {
      clickedInGraph.current = uid;
      update({ uid }, { replace: false });
    },
    [update],
  );
  const openFocus = useCallback(
    (uid: string) => {
      clickedInGraph.current = null;
      update({ uid, focus: uid }, { replace: false });
    },
    [update],
  );
  const leaveFocus = useCallback(() => update({ focus: null }, { replace: false }), [update]);
  useEffect(() => {
    if (!focus) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target;
      const typing = el instanceof HTMLElement && el.closest("input, select, textarea, [contenteditable=true], [role=dialog], [role=menu]") !== null;
      if (e.key === "Escape" && !typing) leaveFocus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focus, leaveFocus]);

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

  const hiddenTotal = filtered.hiddenReplicaSets + filtered.hiddenIsolated + filtered.hiddenDetails;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-line bg-surface px-4 py-2">
        {lead}
        {query.data ? (
          problems.length > 0 ? (
            <div className="flex items-center overflow-hidden rounded-md border border-st-error/40 text-st-error" role="group" aria-label="문제 리소스 차례로 보기">
              <button type="button" onClick={() => cycleProblem(-1)} aria-label="이전 문제 리소스" title="이전 문제 리소스" className="inline-flex h-8 w-8 items-center justify-center hover:bg-st-error-soft">
                <ChevronLeftIcon width={15} height={15} />
              </button>
              <button type="button" onClick={() => cycleProblem(1)} title="누를 때마다 다음 문제 리소스로 이동합니다" className="tnum inline-flex h-8 items-center gap-2 border-x border-st-error/30 bg-st-error-soft px-3 text-sm font-bold">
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
        {focus ? null : (
          <Toggle checked={url.problemsOnly} onChange={(v) => update({ problemsOnly: v })} title="오류·저하·대기 상태인 리소스와 그 소유자만 봅니다">
            문제 있는 것만
          </Toggle>
        )}
        <Popover label="표시">
          <div className="flex flex-col gap-1">
            <Toggle checked={byNode} onChange={setByNode} title="끄면 네임스페이스와 Node 상자 없이 관계만으로 배치합니다">
              네임스페이스와 Node 를 상자로
            </Toggle>
            <Toggle checked={url.showDetails} onChange={(v) => update({ showDetails: v })} title="하나를 더블클릭하면 이 스위치와 상관없이 그 리소스의 것이 나옵니다">
              세부 리소스 (EndpointSlice, ConfigMap, ServiceAccount, PVC, PV)
            </Toggle>
            <Toggle checked={url.showIsolated} onChange={(v) => update({ showIsolated: v })} title="워크로드나 Pod 와 이어지지 않은 리소스">
              연결 없는 리소스
            </Toggle>
            <Toggle checked={showOld} onChange={setShowOld} title="지난 배포가 남긴, Pod 이 없는 ReplicaSet. 목록과 표, 상세에도 함께 적용됩니다">
              이전 ReplicaSet
            </Toggle>
          </div>
        </Popover>
        <Popover label="범례">
          <Legend />
        </Popover>
        <span className="tnum ml-auto flex items-center gap-3 text-xs text-ink-3">
          {query.data ? (
            <span title={`관계 ${filtered.edges.length.toLocaleString("ko-KR")}개`}>
              리소스 {filtered.nodes.length.toLocaleString("ko-KR")}개
              {hiddenTotal > 0 ? `, 숨김 ${hiddenTotal.toLocaleString("ko-KR")}개` : ""}
            </span>
          ) : null}
          {layout.pending && hasNodes ? <span role="status">배치 다시 계산 중…</span> : null}
          {query.isError && query.data ? <span className="font-semibold text-st-error">갱신 실패, 이전 결과 표시 중</span> : null}
          <button type="button" onClick={fitAll} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong px-2.5 text-sm font-semibold text-ink hover:bg-raised">
            <FitIcon width={14} height={14} />
            전체 보기
          </button>
          {trail}
        </span>
      </div>
      {focus ? (
        <div className="flex min-h-10 shrink-0 items-center gap-3 border-b border-line bg-accent-soft px-5 py-1 text-sm text-ink">
          <button type="button" onClick={leaveFocus} title="Escape" className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 font-bold text-ink hover:bg-raised">
            <ChevronLeftIcon width={14} height={14} />
            전체 그래프로
          </button>
          {focusNode ? (
            <span className="flex min-w-0 items-center gap-2">
              <KindGlyph kind={focusNode.kind} />
              <span className="min-w-0 truncate">
                <strong className="font-bold">
                  {kindLabel(focusNode.kind)} {focusNode.name}
                </strong>
                {focusNode.namespace ? ` (${focusNode.namespace})` : ""} 와 연결된 것만 보는 중
              </span>
            </span>
          ) : null}
        </div>
      ) : null}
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
          focus ? (
            <EmptyState
              title="이 시점에는 없는 리소스입니다"
              hint="다른 시점으로 옮기거나 네임스페이스를 바꿔 보세요. 전체 그래프로 돌아갈 수도 있습니다."
              action={
                <button type="button" onClick={leaveFocus} className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised">
                  전체 그래프로
                </button>
              }
            />
          ) : url.problemsOnly ? (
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
              hint={hiddenTotal > 0 ? `숨긴 리소스가 ${hiddenTotal}개 있습니다. 위의 '표시' 에서 켤 수 있습니다.` : "이 시점에 수집된 리소스가 없습니다."}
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
            onNodeDoubleClick={onNodeDoubleClick}
            onNodeContextMenu={onNodeContextMenu}
            onMoveStart={closeMenu}
            zoomOnDoubleClick={false}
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
            {framed && !focus ? <FrameHint /> : null}
            {nodes.length > 60 ? <MiniMap<AnyNode> pannable zoomable position="bottom-left" nodeColor={minimapColor} nodeStrokeWidth={0} maskColor="color-mix(in srgb, var(--bg) 70%, transparent)" bgColor="var(--surface)" style={{ width: 200, height: 128, border: "1px solid var(--line-strong)", borderRadius: 8, boxShadow: "0 2px 8px rgb(0 0 0 / 0.12)", overflow: "hidden" }} ariaLabel="미니맵" /> : null}
          </ReactFlow>
        )}
        {menu ? <NodeMenu key={`${menu.node.uid}:${menu.x}:${menu.y}`} {...menu} focused={focus === menu.node.uid} onDetail={openDetail} onFocus={openFocus} onClose={closeMenu} /> : null}
        {lanes && hasNodes ? <StickyHeaders lanes={lanes.lanes} frames={lanes.frames} /> : null}
      </div>
      {hasNodes ? <ShortLegend /> : null}
    </div>
  );
}

/** 그래프 아래에 늘 보이는 짧은 범례. 자세한 것은 도구 줄의 "범례" 안에. */
function ShortLegend() {
  const line = (t: EdgeType) => (
    <svg width="22" height="8" aria-hidden>
      <line x1="1" x2="21" y1="4" y2="4" {...EDGE_STYLE[t]} stroke="var(--ink-2)" strokeWidth={1.6} />
    </svg>
  );
  return (
    <p aria-label="짧은 범례" className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-line bg-surface px-4 py-1 text-xs text-ink-3">
      <span className="inline-flex items-center gap-1.5">{line("owns")}소유</span>
      <span className="inline-flex items-center gap-1.5">{line("routes")}들어오는 경로</span>
      <span className="inline-flex items-center gap-1.5">{line("uses")}쓰는 설정·저장소</span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="22" height="8" aria-hidden>
          <line x1="1" x2="21" y1="4" y2="4" stroke="var(--st-error)" strokeWidth={2.6} />
        </svg>
        문제까지 이어짐
      </span>
      <span className="inline-flex items-center gap-1.5 text-st-degraded">
        <WarnIcon width={12} height={12} />
        <span className="text-ink-3">경고 수</span>
      </span>
      <span className="ml-auto">더블클릭: 연결된 것만 보기</span>
    </p>
  );
}

const NOTICE_LINK = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised";

/** 클러스터 공통 리소스끼리는 이어지는 것이 없다. 그대로 그리면 Pod 가 도는 Node 도 빈 상자로 보인다. */
export function ClusterScopeNotice() {
  const [url] = useUrlState();
  const table = (group: string, kind: Kind) => ({ pathname: `/resources/${group}`, search: carrySearch(url, { namespace: null, kinds: [kind] }) });
  return (
    <div className="h-full bg-bg">
      <EmptyState
        title="Node 와 PV 는 네임스페이스에 속하지 않습니다"
        hint="'클러스터 공통' 은 실제 네임스페이스가 아니라 이런 리소스를 모아 부르는 이름입니다. Node 에서 도는 Pod 와 PV 를 쓰는 PVC 는 다른 네임스페이스에 있어서, 관계는 전체 그래프에서 보입니다."
        action={
          <span className="flex flex-wrap justify-center gap-2">
            <Link to={table("cluster", "Node")} className={NOTICE_LINK}>
              Node 표
            </Link>
            <Link to={table("storage", "PersistentVolume")} className={NOTICE_LINK}>
              PV 표
            </Link>
            <Link to={{ pathname: "/explore", search: carrySearch(url, { namespace: null }) }} className={NOTICE_LINK}>
              전체 그래프
            </Link>
          </span>
        }
      />
    </div>
  );
}

export default function GraphView({ lead, trail }: { /** 도구 줄의 왼쪽 끝과 오른쪽 끝 */ lead?: ReactNode; trail?: ReactNode }) {
  const [url] = useUrlState();
  if (url.namespace === CLUSTER_NAMESPACE_PARAM && url.focus === null) return <ClusterScopeNotice />;
  return (
    <ReactFlowProvider>
      <GraphInner lead={lead} trail={trail} />
    </ReactFlowProvider>
  );
}
