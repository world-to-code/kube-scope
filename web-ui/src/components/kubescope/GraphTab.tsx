import { useCallback, useEffect, useMemo } from "react";
import ReactFlow, {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  useEdgesState,
  useNodesState,
  useReactFlow,
  ReactFlowProvider,
  type Node,
  type Edge,
  type NodeProps,
  MarkerType,
} from "reactflow";

import "reactflow/dist/style.css";
import Dagre from "@dagrejs/dagre";
import { useKubeScope } from "@/lib/kubescope-store";
import {
  ALL_NS,
  frames,
  graph,
  inNamespace,
  STATUS_COLORS,
  statusAtFrame,
  statusHexForSvg,
  unhealthyViewIds,
  withinHops,
  type GraphNode,
  type Status,
} from "@/lib/kubescope-data";
import { KindIcon, StatusDot } from "./StatusDot";

interface NodeData {
  res: GraphNode;
  status: Status;
  selected: boolean;
  metaLine: string;
  traced?: boolean;
  faded?: boolean;
}

function metaLineFor(n: GraphNode, status: Status): string {
  const m = n.meta;
  if (m) {
    const keys = [
      "available",
      "replicas",
      "reason",
      "readyEndpoints",
      "statusCode",
      "node",
      "image",
    ];
    for (const k of keys) {
      if (m[k] != null) return `${k}: ${m[k]}`;
    }
  }
  return status;
}

function KubeNode({ data }: NodeProps<NodeData>) {
  return (
    <div
      className="rounded border px-2.5 py-1.5 transition-all"
      style={{
        minWidth: 150,
        backgroundColor: "var(--ks-bg-surface)",
        borderColor: data.traced
          ? "var(--ks-status-error)"
          : data.selected
            ? "var(--ks-selected)"
            : STATUS_COLORS[data.status],
        borderWidth: data.traced || data.selected ? 2 : 1,
        boxShadow: data.traced
          ? "0 0 0 3px var(--ks-status-error-ring)"
          : data.selected
            ? "0 0 0 3px var(--ks-selected-bg-strong)"
            : `0 0 8px var(--ks-status-${data.status}-shadow)`,
        opacity: data.faded ? 0.12 : data.status === "gone" ? 0.35 : 1,
      }}
    >
      <Handle type="target" position={Position.Top} style={{ opacity: 0 }} />
      <div className="flex items-center gap-1.5">
        <StatusDot status={data.status} />
        <KindIcon
          kind={data.res.kind}
          className="h-3 w-3 opacity-60"
          style={{ color: "var(--ks-text-muted)" }}
        />
        <span
          className="ks-text-caption uppercase tracking-wide"
          style={{ color: "var(--ks-text-muted)" }}
        >
          {data.res.kind}
        </span>
      </div>
      <div
        className="ks-text-label font-mono font-semibold"
        style={{ color: "var(--ks-text-primary)" }}
      >
        {data.res.name}
      </div>
      <div className="ks-text-caption font-mono" style={{ color: STATUS_COLORS[data.status] }}>
        {data.metaLine}
      </div>
      <Handle type="source" position={Position.Bottom} style={{ opacity: 0 }} />
    </div>
  );
}

const nodeTypes = { kube: KubeNode };

// Node footprint used for collision-free layout. Must stay >= the rendered card
// size (minWidth 150 + padding, ~64px tall) so dagre never overlaps neighbors.
export const NODE_W = 184;
export const NODE_H = 74;

/**
 * Assign non-overlapping positions to `nodes` (in place) using a dagre
 * hierarchical layout driven by the real relationship edges. Replaces the old
 * hardcoded `depth * 210 / row * 92` grid, which overlapped at realistic
 * cluster scale (50+ nodes, many per column). Top-to-bottom ranking matches the
 * Top(target)/Bottom(source) handles on KubeNode.
 */
function layoutWithDagre(nodes: Node<NodeData>[], edges: Edge[]): void {
  if (nodes.length === 0) return;
  const g = new Dagre.graphlib.Graph();
  g.setGraph({ rankdir: "TB", nodesep: 28, ranksep: 64, marginx: 24, marginy: 24 });
  g.setDefaultEdgeLabel(() => ({}));

  for (const n of nodes) g.setNode(n.id, { width: NODE_W, height: NODE_H });
  for (const e of edges) {
    if (g.hasNode(e.source) && g.hasNode(e.target)) g.setEdge(e.source, e.target);
  }

  Dagre.layout(g);

  for (const n of nodes) {
    const pos = g.node(n.id);
    if (!pos) continue;
    // dagre reports node centers; ReactFlow positions by top-left corner.
    n.position = { x: pos.x - NODE_W / 2, y: pos.y - NODE_H / 2 };
  }
}

interface TreeLayoutResult {
  nodes: Node<NodeData>[];
  edges: Edge[];
  visibleCount: number;
}

export function buildTreeLayout(
  frameIndex: number,
  selectedId: string | null,
  nsScope: string,
  showAll: boolean,
  traceNodeIds: Set<string>,
): TreeLayoutResult {
  const traceActive = traceNodeIds.size > 0;

  // Decide the visible node set.
  let visible: Set<string>;
  if (traceActive) {
    visible = new Set(traceNodeIds);
    for (const id of traceNodeIds) for (const nb of withinHops(id, 1)) visible.add(nb);
  } else if (showAll) {
    visible = new Set(
      graph.nodes.filter((n) => inNamespace(nsScope, n.namespace)).map((n) => n.id),
    );
  } else {
    visible = unhealthyViewIds(frameIndex, nsScope);
  }

  // Focus mode: when a node is selected, also pull in its 2-hop neighborhood.
  const focusSet = selectedId && !traceActive ? withinHops(selectedId, 2) : null;
  if (focusSet) for (const id of focusSet) visible.add(id);

  // When a cause trace is active, its nodes must stay visible regardless of the
  // active namespace scope — the chain can span namespaces, and filtering it out
  // would leave the "Cause trace" banner pointing at an empty graph.
  const visibleNodes = graph.nodes.filter(
    (n) =>
      visible.has(n.id) &&
      (traceActive
        ? traceNodeIds.has(n.id) || inNamespace(nsScope, n.namespace)
        : inNamespace(nsScope, n.namespace)),
  );

  // Build node objects; positions are assigned by dagre (layoutWithDagre) below
  // so the graph stays collision-free at realistic cluster scale.
  const nodes: Node<NodeData>[] = visibleNodes.map((res) => {
    const status = statusAtFrame(res.id, frameIndex);
    const traced = traceNodeIds.has(res.id);
    const faded = (traceActive && !traced) || (!!focusSet && !focusSet.has(res.id));
    return {
      id: res.id,
      type: "kube",
      position: { x: 0, y: 0 },
      data: {
        res,
        status,
        selected: selectedId === res.id,
        metaLine: metaLineFor(res, status),
        traced: traceActive && traced,
        faded,
      },
    };
  });

  const visibleIdSet = new Set(visibleNodes.map((n) => n.id));
  const edges: Edge[] = graph.edges
    .filter((e) => visibleIdSet.has(e.source) && visibleIdSet.has(e.target))
    .map((e, i) => {
      const onChain = traceActive && traceNodeIds.has(e.source) && traceNodeIds.has(e.target);
      const dimmed = traceActive && !onChain;
      // Edge stroke colors: use CSS var strings — ReactFlow SVG can consume them
      const stroke = onChain
        ? "var(--ks-status-error)"
        : dimmed
          ? "var(--ks-border-muted)"
          : "var(--ks-border-default)";
      return {
        id: `e-${i}`,
        source: e.source,
        target: e.target,
        label: e.type,
        labelStyle: {
          fill: onChain ? "var(--ks-status-error)" : "var(--ks-text-muted)",
          fontSize: 9,
          fontFamily: "monospace",
        },
        labelBgStyle: { fill: "var(--ks-bg-base)" },
        animated: onChain,
        style: { stroke, strokeWidth: onChain ? 2.5 : 1.5, opacity: dimmed ? 0.4 : 1 },
        markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
      };
    });

  layoutWithDagre(nodes, edges);

  return { nodes, edges, visibleCount: visibleNodes.length };
}

function GraphInner() {
  const {
    frameIndex,
    selectedId,
    setSelectedId,
    graphShowAll,
    setGraphShowAll,
    namespace,
    traceActive,
    traceNodeIds,
    traceRoot,
    traceSymptom,
    clearTrace,
  } = useKubeScope();
  const { fitView } = useReactFlow();

  const totalInScope = useMemo(
    () =>
      traceActive
        ? graph.nodes.length
        : graph.nodes.filter((n) => inNamespace(namespace, n.namespace)).length,
    [namespace, traceActive],
  );

  const layout = useMemo(() => {
    // "workflow" layout is hidden per spec; always use tree layout
    return buildTreeLayout(
      frameIndex,
      selectedId,
      namespace,
      graphShowAll,
      traceActive ? traceNodeIds : new Set<string>(),
    );
  }, [frameIndex, selectedId, namespace, graphShowAll, traceActive, traceNodeIds]);

  const [nodes, setNodes, onNodesChange] = useNodesState(layout.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(layout.edges);

  useEffect(() => {
    setNodes(layout.nodes);
    setEdges(layout.edges);
  }, [layout, setNodes, setEdges]);

  const onNodeClick = useCallback(
    (_e: React.MouseEvent, node: Node) => {
      setSelectedId(node.id);
    },
    [setSelectedId],
  );

  return (
    <div className="relative h-full w-full">
      <div
        className="absolute left-3 top-3 z-10 flex flex-wrap items-center gap-1 rounded border p-0.5"
        style={{ borderColor: "var(--ks-border-default)", backgroundColor: "var(--ks-bg-surface)" }}
      >
        {!traceActive && (
          <button
            onClick={() => setGraphShowAll(!graphShowAll)}
            className="rounded px-2.5 py-1 ks-text-body transition-colors"
            style={{
              backgroundColor: graphShowAll ? "var(--ks-status-degraded-bg)" : "transparent",
              color: graphShowAll ? "var(--ks-status-degraded)" : "var(--ks-text-muted)",
            }}
            title={graphShowAll ? "Showing all nodes" : "Showing unhealthy nodes + neighbors"}
          >
            {graphShowAll ? "Show all ⚠" : "Unhealthy only"}
          </button>
        )}
        <button
          onClick={() => fitView({ duration: 300, padding: 0.2 })}
          className="rounded px-2.5 py-1 ks-text-body transition-colors"
          style={{ color: "var(--ks-text-muted)" }}
        >
          Fit view
        </button>
      </div>

      <div
        className="absolute left-3 top-12 z-10 rounded border px-2 py-1 ks-text-caption font-mono"
        style={{
          borderColor: "var(--ks-border-default)",
          backgroundColor: "var(--ks-bg-surface-alpha)",
          color: "var(--ks-text-muted)",
        }}
      >
        showing {layout.visibleCount} / {totalInScope}
        {graphShowAll && totalInScope > 120 && (
          <span style={{ color: "var(--ks-status-degraded)" }}> · dense</span>
        )}
      </div>

      {traceActive && (
        <div
          className="absolute right-3 top-3 z-10 max-w-[260px] rounded border px-3 py-2 ks-text-body"
          style={{
            borderColor:
              traceNodeIds.size > 0
                ? "var(--ks-status-error-border)"
                : "var(--ks-status-degraded-border)",
            backgroundColor: "var(--ks-bg-surface)",
          }}
        >
          <div className="flex items-center justify-between gap-3">
            <span
              className="font-semibold uppercase tracking-wide"
              style={{
                color:
                  traceNodeIds.size > 0 ? "var(--ks-status-error)" : "var(--ks-status-degraded)",
              }}
            >
              Cause trace
            </span>
            <button
              onClick={clearTrace}
              aria-label="Close cause trace"
              style={{ color: "var(--ks-text-muted)" }}
            >
              ✕
            </button>
          </div>
          {traceNodeIds.size === 0 ? (
            <>
              <p className="mt-1.5 leading-snug" style={{ color: "var(--ks-text-secondary)" }}>
                Could not resolve the cause chain.
              </p>
              <p
                className="mt-1 ks-text-caption leading-snug"
                style={{ color: "var(--ks-text-dim)" }}
              >
                The source resource may have been deleted or no related events were found.
              </p>
            </>
          ) : (
            <>
              {traceSymptom && (
                <p className="mt-1.5 leading-snug" style={{ color: "var(--ks-text-secondary)" }}>
                  Symptom:{" "}
                  <span style={{ color: "var(--ks-text-primary)" }}>
                    {traceSymptom.objectKind} {traceSymptom.reason}
                  </span>
                </p>
              )}
              {traceRoot && (
                <p className="mt-1 leading-snug" style={{ color: "var(--ks-text-secondary)" }}>
                  Likely root cause:{" "}
                  <span style={{ color: "var(--ks-status-error)" }}>
                    {traceRoot.objectKind} {traceRoot.reason}
                  </span>
                </p>
              )}
              <p className="mt-1.5 ks-text-caption" style={{ color: "var(--ks-text-dim)" }}>
                Highlighted nodes form the failure chain. See the Detail panel for the full
                sequence.
              </p>
            </>
          )}
        </div>
      )}

      {layout.visibleCount === 0 ? (
        <div className="flex h-full items-center justify-center">
          <div
            className="rounded border border-dashed px-6 py-8 text-center ks-text-body"
            style={{ borderColor: "var(--ks-border-subtle)", color: "var(--ks-text-dim)" }}
          >
            No unhealthy resources{namespace !== ALL_NS ? ` in ${namespace}` : ""} at this frame.
            <br />
            Use "Show all" or scrub the time-travel bar.
          </div>
        </div>
      ) : (
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeClick={onNodeClick}
          nodeTypes={nodeTypes}
          fitView
          proOptions={{ hideAttribution: true }}
          minZoom={0.1}
        >
          <Background color="var(--ks-border-subtle)" gap={20} />
          <Controls
            showInteractive={false}
            style={{
              background: "var(--ks-bg-surface)",
              border: "1px solid var(--ks-border-default)",
            }}
          />
          <MiniMap
            pannable
            zoomable
            nodeStrokeWidth={2}
            maskColor="var(--ks-overlay-scrim)"
            style={{
              background: "var(--ks-bg-surface)",
              border: "1px solid var(--ks-border-default)",
            }}
            nodeColor={(n) => statusHexForSvg((n.data?.status as Status) ?? "gone")}
            nodeStrokeColor={(n) => statusHexForSvg((n.data?.status as Status) ?? "gone")}
          />
        </ReactFlow>
      )}

      <div
        className="absolute bottom-3 left-3 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 rounded border px-3 py-2 ks-text-caption"
        style={{
          borderColor: "var(--ks-border-default)",
          backgroundColor: "var(--ks-bg-surface-alpha)",
          color: "var(--ks-text-muted)",
        }}
      >
        <span className="font-medium" style={{ color: "var(--ks-text-secondary)" }}>
          Status
        </span>
        {(Object.keys(STATUS_COLORS) as Status[]).map((s) => (
          <span key={s} className="flex items-center gap-1">
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: STATUS_COLORS[s] }}
            />
            {s}
          </span>
        ))}
      </div>
    </div>
  );
}

export function GraphTab() {
  return (
    <ReactFlowProvider>
      <GraphInner />
    </ReactFlowProvider>
  );
}
