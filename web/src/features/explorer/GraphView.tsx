import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { graphQuery } from "../../api/queries";
import type { EdgeType, GraphEdge, GraphNode, Kind, Status } from "../../api/types";
import { FitIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonBlock, Toggle } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_SOFT_BG } from "../../components/statusClasses";
import { edgeId, filterGraph, structureKey } from "../../lib/graph";
import { KIND_FAMILY, type KindFamily } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { STATUS_LABEL, STATUS_ORDER, isProblem } from "../../lib/status";
import { NODE_H, NODE_W, fitViewport, isNodeVisible, layoutEdges, type Positions } from "./layout";
import { useGraphLayout } from "./useGraphLayout";

interface KData extends Record<string, unknown> {
  kind: Kind;
  name: string;
  namespace: string;
  status: Status;
  reason: string;
}
type KNode = Node<KData, "k8s">;

// 종류 계열마다 테두리 모양이 다르다 (색은 상태에만 쓴다).
const FAMILY_SHAPE: Record<KindFamily, string> = {
  workload: "rounded-md",
  pod: "rounded-full",
  network: "rounded-md rounded-l-[18px]",
  config: "rounded-md border-dotted",
  storage: "rounded-none border-b-[3px]",
  node: "rounded-none border-2",
};
const STATUS_BORDER: Record<Status, string> = {
  error: "border-st-error",
  degraded: "border-st-degraded",
  pending: "border-st-pending",
  terminating: "border-st-terminating border-dashed",
  healthy: "border-line-strong",
  unknown: "border-line-strong",
};

const K8sNode = memo(function K8sNode({ data, selected }: NodeProps<KNode>) {
  const tinted = isProblem(data.status) || data.status === "terminating";
  return (
    <div
      title={`${data.kind} ${data.namespace ? `${data.namespace}/` : ""}${data.name} — ${STATUS_LABEL[data.status]}${data.reason ? ` (${data.reason})` : ""}`}
      className={`flex h-full w-full items-center gap-1.5 border px-2 ${FAMILY_SHAPE[KIND_FAMILY[data.kind]]} ${STATUS_BORDER[data.status]} ${
        tinted ? STATUS_SOFT_BG[data.status] : "bg-surface"
      } ${selected ? "outline-[3px] outline-offset-2 outline-accent outline-solid" : ""}`}
    >
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <StatusIcon status={data.status} />
      <KindBadge kind={data.kind} className="bg-transparent" />
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink">{data.name}</span>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
});

const NODE_TYPES = { k8s: K8sNode };
const HANDLES: KNode["handles"] = [
  { type: "target", position: Position.Left, x: 0, y: NODE_H / 2, width: 1, height: 1 },
  { type: "source", position: Position.Right, x: NODE_W, y: NODE_H / 2, width: 1, height: 1 },
];

const EDGE_STYLE: Record<EdgeType, { stroke: string; strokeWidth: number; strokeDasharray?: string; opacity?: number }> = {
  owns: { stroke: "var(--ink-3)", strokeWidth: 1.3 },
  selects: { stroke: "var(--accent)", strokeWidth: 1.2, strokeDasharray: "5 4", opacity: 0.75 },
  runsOn: { stroke: "var(--ink-3)", strokeWidth: 1.3, strokeDasharray: "1.5 4" },
  binds: { stroke: "var(--ink-3)", strokeWidth: 1.3, strokeDasharray: "10 3 2 3" },
};
const EDGE_LABEL: Record<EdgeType, string> = {
  owns: "소유",
  selects: "Service → Pod 선택",
  runsOn: "Pod → Node 실행 (고른 리소스만)",
  binds: "PVC → PV 연결",
};
const EDGE_TYPES_ORDER: readonly EdgeType[] = ["owns", "selects", "runsOn", "binds"];

/**
 * 갱신마다 노드 객체를 새로 만들면 React Flow 가 전부 다시 그린다.
 * uid 별로 이전 객체를 기억해 두고, 위치·상태·선택이 그대로면 같은 객체를 돌려준다.
 * 전부 그대로면 배열 자체도 이전 것을 돌려준다.
 */
/* eslint-disable react-hooks/refs -- 이전 결과와 비교하려는 캐시다. 같은 입력이면 같은 출력이라 렌더 결과에는 영향이 없다. */
function useStableNodes(nodes: readonly GraphNode[], positions: Positions, selectedUid: string | null): KNode[] {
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
      const old = prev.byId.get(n.uid);
      let node: KNode;
      if (
        old &&
        old.position.x === pos.x &&
        old.position.y === pos.y &&
        old.selected === selected &&
        old.data.status === n.status &&
        old.data.reason === n.reason &&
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
          data: { kind: n.kind, name: n.name, namespace: n.namespace, status: n.status, reason: n.reason },
        };
      }
      byId.set(n.uid, node);
      list.push(node);
    }
    if (!changed && list.length === prev.list.length && list.every((n, i) => n === prev.list[i])) return prev.list;
    cache.current = { byId, list };
    return list;
  }, [nodes, positions, selectedUid]);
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

function Legend() {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-0.5 border-t border-line bg-surface px-4 py-1 text-2xs text-ink-2" aria-label="범례">
      {EDGE_TYPES_ORDER.map((t) => (
        <span key={t} className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <svg width="26" height="8" aria-hidden>
            <line x1="1" x2="25" y1="4" y2="4" {...EDGE_STYLE[t]} strokeWidth={1.6} />
          </svg>
          {EDGE_LABEL[t]}
        </span>
      ))}
      <span className="h-3 w-px bg-line" aria-hidden />
      {STATUS_ORDER.map((s) => (
        <span key={s} className="inline-flex items-center gap-1 whitespace-nowrap">
          <StatusIcon status={s} size={11} decorative />
          {STATUS_LABEL[s]}
        </span>
      ))}
    </div>
  );
}

const MINIMAP_COLOR: Record<Status, string> = {
  error: "var(--st-error)",
  degraded: "var(--st-degraded)",
  pending: "var(--st-pending)",
  terminating: "var(--st-terminating)",
  healthy: "var(--line-strong)",
  unknown: "var(--line)",
};
const minimapColor = (n: KNode) => MINIMAP_COLOR[n.data.status];
const PRO_OPTIONS = { hideAttribution: false };
const AUTO_FIT = { padding: 24, minZoom: 0.6, maxZoom: 1 };
const FULL_FIT = { padding: 24, minZoom: 0.04, maxZoom: 1 };

function GraphInner() {
  const [url, update] = useUrlState();
  const query = useQuery(graphQuery(url.namespace, url.at, url.problemsOnly));
  const flow = useReactFlow<KNode, Edge>();

  const rawNodes = query.data?.nodes;
  const rawEdges = query.data?.edges;
  const filtered = useMemo(
    () => filterGraph(rawNodes ?? [], rawEdges ?? [], { hideEmptyReplicaSets: !url.showEmptyRs, hideIsolated: !url.showIsolated }),
    [rawNodes, rawEdges, url.showEmptyRs, url.showIsolated],
  );
  // 배치와 "구조 키" 에는 runsOn 을 넣지 않는다 (layoutEdges 설명 참고). Pod 이 스케줄돼도 다시 배치하지 않는다.
  const structural = useMemo(() => layoutEdges(filtered.edges), [filtered.edges]);
  const key = useMemo(() => structureKey(filtered.nodes, structural), [filtered.nodes, structural]);
  const layout = useGraphLayout(key, filtered.nodes, structural);

  const nodes = useStableNodes(filtered.nodes, layout.positions, url.uid);

  // 간선은 배치(=구조)가 바뀔 때만 다시 만든다. 선택된 노드에 닿은 간선만 굵게 바꾼다.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 구조 키가 같으면 간선 집합도 같다
  const baseEdges = useMemo(() => buildEdges(structural, layout.positions), [layout.key, layout.positions]);
  const allEdges = filtered.edges;
  const edges = useMemo(() => {
    const uid = url.uid;
    if (!uid) return baseEdges;
    const out = baseEdges.map((e) => (e.source === uid || e.target === uid ? highlight(e) : e));
    // Pod → Node 는 고른 리소스의 것만 그린다 (전부 그리면 Node 로 선이 수백 개 몰린다).
    const runsOn = allEdges.filter((e) => e.type === "runsOn" && (e.source === uid || e.target === uid));
    for (const e of buildEdges(runsOn, layout.positions)) out.push(highlight(e));
    return out;
  }, [baseEdges, allEdges, layout.positions, url.uid]);

  // --- 화면 맞춤: 범위(네임스페이스/필터)가 바뀐 뒤 첫 배치에서만 자동으로 맞춘다. 갱신 때는 사용자의 시야를 건드리지 않는다.
  const scopeToken = `${url.namespace ?? ""}|${url.problemsOnly}|${url.showEmptyRs}|${url.showIsolated}`;
  const fitted = useRef<string | null>(null);
  const clickedInGraph = useRef<string | null>(null);
  const hasNodes = nodes.length > 0;
  const selectedUid = url.uid;

  const paneRef = useRef<HTMLDivElement>(null);
  // React Flow 의 fitView 는 노드 변경 콜백에 기대므로(여기서는 노드를 직접 관리한다) 시야를 직접 계산한다.
  const fitTo = useCallback(
    (opts: { padding: number; minZoom: number; maxZoom: number }, duration?: number) => {
      const pane = paneRef.current;
      if (!pane) return null;
      const size = { width: pane.clientWidth, height: pane.clientHeight };
      const vp = fitViewport(layout.positions.values(), size, opts);
      if (vp) void flow.setViewport(vp, { duration });
      return vp ? { vp, size } : null;
    },
    [flow, layout.positions],
  );

  useEffect(() => {
    if (!hasNodes || layout.pending || fitted.current === scopeToken) return;
    const id = requestAnimationFrame(() => {
      fitted.current = scopeToken;
      const fit = fitTo(AUTO_FIT);
      // 큰 그래프는 글자가 읽히는 배율까지만 줄인다. 그래서 고른 리소스가 화면 밖이면 그쪽으로 옮긴다.
      const target = selectedUid ? layout.positions.get(selectedUid) : undefined;
      if (fit && target && !isNodeVisible(target, fit.vp, fit.size)) {
        void flow.setCenter(target.x + NODE_W / 2, target.y + NODE_H / 2, { zoom: fit.vp.zoom });
      }
    });
    return () => cancelAnimationFrame(id);
  }, [hasNodes, layout.pending, layout.positions, scopeToken, selectedUid, flow, fitTo]);

  // 목록·피드에서 고른 리소스로 시야를 옮긴다 (그래프 안에서 누른 것은 이미 보이므로 그대로 둔다).
  const centeredFor = useRef<string | null>(selectedUid);
  useEffect(() => {
    if (centeredFor.current === selectedUid) return;
    centeredFor.current = selectedUid;
    if (!selectedUid || clickedInGraph.current === selectedUid) return;
    const target = layout.positions.get(selectedUid);
    if (target) void flow.setCenter(target.x + NODE_W / 2, target.y + NODE_H / 2, { zoom: Math.max(flow.getZoom(), 0.8), duration: 250 });
  }, [selectedUid, layout.positions, flow]);

  const onNodeClick = useCallback(
    (_: unknown, node: KNode) => {
      clickedInGraph.current = node.id;
      update({ uid: node.id }, { replace: false });
    },
    [update],
  );

  const fitAll = useCallback(() => void fitTo(FULL_FIT, 250), [fitTo]);

  const hiddenTotal = filtered.hiddenReplicaSets + filtered.hiddenIsolated;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-4 py-1.5">
        <Toggle checked={url.problemsOnly} onChange={(v) => update({ problemsOnly: v })} title="오류·저하·대기 상태인 리소스와 그 소유자만 봅니다">
          문제 있는 것만
        </Toggle>
        <Toggle checked={!url.showEmptyRs} onChange={(v) => update({ showEmptyRs: !v })} title="Pod 이 없는 ReplicaSet (지난 롤아웃의 흔적) 을 숨깁니다">
          빈 ReplicaSet 숨기기
        </Toggle>
        <Toggle checked={!url.showIsolated} onChange={(v) => update({ showIsolated: !v })} title="다른 리소스와 관계가 없는 것 (ConfigMap 등) 을 숨깁니다. 문제 상태인 것은 항상 보입니다">
          관계 없는 리소스 숨기기
        </Toggle>
        <span className="tnum ml-auto flex items-center gap-3 text-2xs text-ink-3">
          {query.data ? (
            <span>
              리소스 {filtered.nodes.length.toLocaleString("ko-KR")} · 관계 {filtered.edges.length.toLocaleString("ko-KR")}
              {hiddenTotal > 0 ? ` · 숨김 ${hiddenTotal.toLocaleString("ko-KR")}` : ""}
            </span>
          ) : null}
          {layout.pending && hasNodes ? <span role="status">배치 다시 계산 중…</span> : null}
          {query.isError && query.data ? <span className="text-st-error">갱신 실패 — 이전 결과 표시 중</span> : null}
          <button type="button" onClick={fitAll} className="inline-flex h-6 items-center gap-1 rounded-md border border-line px-2 text-xs font-medium text-ink-2 hover:bg-raised hover:text-ink">
            <FitIcon width={12} height={12} />
            전체 보기
          </button>
        </span>
      </div>
      {query.data?.truncated ? (
        <p className="shrink-0 border-b border-line bg-st-degraded-soft px-4 py-1 text-xs text-st-degraded">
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
                <button type="button" onClick={() => update({ problemsOnly: false })} className="inline-flex h-7 items-center rounded-md border border-line-strong bg-surface px-2.5 text-xs font-medium hover:bg-raised">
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
          <div className="flex h-full items-center justify-center text-sm text-ink-3" role="status">
            그래프 배치를 계산하는 중…
          </div>
        ) : (
          <ReactFlow<KNode, Edge>
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onNodeClick={onNodeClick}
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable
            edgesFocusable={false}
            elementsSelectable
            onlyRenderVisibleElements
            minZoom={0.04}
            maxZoom={1.75}
            proOptions={PRO_OPTIONS}
            aria-label="리소스 관계 그래프"
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--line-strong)" />
            <Controls showInteractive={false} showFitView={false} position="bottom-right" aria-label="확대/축소" />
            {nodes.length > 60 ? <MiniMap<KNode> pannable zoomable position="bottom-left" nodeColor={minimapColor} nodeStrokeWidth={0} maskColor="color-mix(in srgb, var(--bg) 70%, transparent)" bgColor="var(--surface)" style={{ width: 168, height: 108 }} ariaLabel="미니맵" /> : null}
          </ReactFlow>
        )}
      </div>
      <Legend />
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
