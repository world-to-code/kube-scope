// Base data is sourced through the swappable adapter (demo-mock <-> graphql-live)
// rather than read from mock JSON directly, so a single env switch repoints the
// entire app at a real GraphQL backend. The adapter returns GraphQL-schema-typed
// objects, which are mapped below into the internal view-model shapes the UI and
// helpers consume.
import { adapter } from "@/lib/adapter-factory";
import type {
  KubeEvent as GqlKubeEvent,
  GraphNode as GqlGraphNode,
  ResourceGraph as GqlResourceGraph,
  Frame as GqlFrame,
  SnapshotSeries as GqlSnapshotSeries,
  Incident as GqlIncident,
  NamespaceSummary as GqlNamespaceSummary,
} from "@/graphql/generated/schema-types";

export type Severity = "INFO" | "WARN" | "ERROR";
export type Status = "healthy" | "degraded" | "error" | "pending" | "terminating" | "gone";

export type ObjectKind =
  | "Deployment"
  | "ReplicaSet"
  | "StatefulSet"
  | "DaemonSet"
  | "Pod"
  | "Job"
  | "CronJob"
  | "HorizontalPodAutoscaler"
  | "ConfigMap"
  | "Secret"
  | "Service"
  | "Endpoints"
  | "Ingress"
  | "NetworkPolicy"
  | "ServiceAccount"
  | "Role"
  | "RoleBinding"
  | "PVC"
  | "PersistentVolume"
  | "StorageClass"
  | "Namespace"
  | "Node";

export interface KubeEvent {
  id: string;
  timestamp: string;
  source: string;
  type: string;
  objectKind: ObjectKind;
  objectName: string;
  namespace: string;
  uid: string;
  parentId: string | null;
  reason: string;
  message: string;
  severity: Severity;
  metadata: Record<string, unknown>;
}

export interface GraphNode {
  id: string;
  kind: ObjectKind;
  name: string;
  namespace: string;
  status: Status;
  meta?: Record<string, unknown>;
}

export type EdgeType =
  | "owns"
  | "mounts"
  | "runsOn"
  | "selects"
  | "routesTo"
  | "scales"
  | "binds"
  | "exposes"
  | "governs"
  | "uses";

export interface GraphEdge {
  source: string;
  target: string;
  type: EdgeType;
}

export interface Graph {
  at: string;
  namespaces: string[];
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface Frame {
  at: string;
  label: string;
  overallStatus: Status;
  errorCount: number;
  degradedCount: number;
  nodes: Record<string, Status>;
}

export interface Snapshots {
  window: { from: string; to: string };
  frameMinutes: number;
  frames: Frame[];
}

export interface Incident {
  id: string;
  namespace: string;
  app: string;
  type: string;
  severity: Severity;
  rootResource: string;
  startsAt: string;
  resolvedAt: string | null;
  summary: string;
}

export interface NamespaceSummary {
  namespace: string;
  resources: number;
  incidents: number;
  openIncidents: number;
  status: Status;
}

// ── Adapter -> internal view-model mappers ────────────────────────────────────
// Inverse of the toGql* transforms in kubescope-adapter.ts: strip __typename,
// normalize null -> undefined, and convert the GraphQL Frame.nodes array back
// into the Record<id, status> map the time-travel helpers index into.

function fromGqlEvent(e: GqlKubeEvent): KubeEvent {
  return {
    id: e.id,
    timestamp: e.timestamp,
    source: e.source,
    type: e.type,
    objectKind: e.objectKind as ObjectKind,
    objectName: e.objectName,
    namespace: e.namespace,
    uid: e.uid,
    parentId: e.parentId ?? null,
    reason: e.reason,
    message: e.message,
    severity: e.severity as Severity,
    metadata: (e.metadata ?? {}) as Record<string, unknown>,
  };
}

function fromGqlNode(n: GqlGraphNode): GraphNode {
  return {
    id: n.id,
    kind: n.kind as ObjectKind,
    name: n.name,
    namespace: n.namespace,
    status: n.status as Status,
    meta: n.meta ?? undefined,
  };
}

function fromGqlGraph(g: GqlResourceGraph): Graph {
  return {
    at: g.at,
    namespaces: g.namespaces,
    nodes: g.nodes.map(fromGqlNode),
    edges: g.edges.map((e) => ({
      source: e.source,
      target: e.target,
      type: e.type as EdgeType,
    })),
  };
}

function fromGqlFrame(f: GqlFrame): Frame {
  const nodes: Record<string, Status> = {};
  for (const ns of f.nodes) nodes[ns.resourceId] = ns.status as Status;
  return {
    at: f.at,
    label: f.label,
    overallStatus: f.overallStatus as Status,
    errorCount: f.errorCount,
    degradedCount: f.degradedCount,
    nodes,
  };
}

function fromGqlSnapshots(s: GqlSnapshotSeries): Snapshots {
  return {
    window: { from: s.window.from, to: s.window.to },
    frameMinutes: s.frameMinutes,
    frames: s.frames.map(fromGqlFrame),
  };
}

function fromGqlIncident(i: GqlIncident): Incident {
  return {
    id: i.id,
    namespace: i.namespace,
    app: i.app,
    type: i.type,
    severity: i.severity as Severity,
    rootResource: i.rootResource,
    startsAt: i.startsAt,
    resolvedAt: i.resolvedAt ?? null,
    summary: i.summary,
  };
}

function fromGqlNamespaceSummary(n: GqlNamespaceSummary): NamespaceSummary {
  return {
    namespace: n.namespace,
    resources: n.resources,
    incidents: n.incidents,
    openIncidents: n.openIncidents,
    status: n.status as Status,
  };
}

// ── Base data, sourced through the adapter and mapped to internal shapes ───────

export const events = adapter
  .queryEvents()
  .map(fromGqlEvent)
  .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

export const graph = fromGqlGraph(adapter.queryGraph());
export const snapshots = fromGqlSnapshots(adapter.querySnapshots());
export const frames = snapshots.frames;
export const incidents = adapter.queryIncidents().map(fromGqlIncident);
export const namespaceSummaries = adapter.queryNamespaces().map(fromGqlNamespaceSummary);

export const ALL_NS = "__all__";

// Namespaces present in the graph, plus "cluster" for Node-level resources.
export const namespaces: string[] = Array.from(
  new Set([...graph.namespaces, ...graph.nodes.map((n) => n.namespace)]),
).sort();

/**
 * STATUS_COLORS returns CSS variable references so all colors stay in
 * the token map defined in styles.css. Components consume these directly
 * as inline style values — the browser resolves the variable at paint time.
 *
 * For SVG/canvas contexts (e.g. ReactFlow MiniMap) that cannot resolve
 * CSS vars, use statusHexForSvg() instead.
 */
export const STATUS_COLORS: Record<Status, string> = {
  healthy: "var(--ks-status-healthy)",
  degraded: "var(--ks-status-degraded)",
  error: "var(--ks-status-error)",
  pending: "var(--ks-status-pending)",
  terminating: "var(--ks-status-terminating)",
  gone: "var(--ks-status-gone)",
};

/**
 * SEVERITY_COLORS returns CSS variable references.
 * Severity keys are uppercase ("ERROR", "WARN", "INFO") while the CSS
 * custom property names use lowercase — callers must lowercase when
 * building dynamic var() references.
 */
export const SEVERITY_COLORS: Record<Severity, string> = {
  INFO: "var(--ks-severity-info)",
  WARN: "var(--ks-severity-warn)",
  ERROR: "var(--ks-severity-error)",
};

/**
 * statusHexForSvg — resolves the current theme's status color hex value by
 * reading the computed CSS custom property from the document root.  Use this
 * ONLY in SVG/canvas callbacks (e.g. ReactFlow MiniMap nodeColor) where
 * CSS var() strings are not accepted.  Falls back to static dark-theme hex
 * if the DOM is unavailable (SSR / tests).
 */
export function statusHexForSvg(status: Status): string {
  if (typeof window !== "undefined") {
    const val = getComputedStyle(document.documentElement)
      .getPropertyValue(`--ks-status-${status}`)
      .trim();
    if (val) return val;
  }
  // SSR / test fallback — values mirror --ks-status-* dark-theme tokens in styles.css
  // ks-audit-ok: svg-canvas-context — CSS vars cannot be resolved in SVG/canvas paint callbacks
  const DARK_FALLBACK: Record<Status, string> = {
    healthy: "#3fb950", // ks-audit-ok
    degraded: "#d29922", // ks-audit-ok
    error: "#f85149", // ks-audit-ok
    pending: "#58a6ff", // ks-audit-ok
    terminating: "#8b949e", // ks-audit-ok
    gone: "#484f58", // ks-audit-ok
  };
  return DARK_FALLBACK[status];
}

const STATUS_RANK: Record<Status, number> = {
  error: 5,
  degraded: 4,
  pending: 3,
  terminating: 2,
  gone: 1,
  healthy: 0,
};

// Incident window: derived from the snapshot frame where the error cascade peaks.
const peakFrame = frames.reduce(
  (best, f, i) => (f.errorCount > frames[best].errorCount ? i : best),
  0,
);
const firstErrorFrame = frames.findIndex((f) => f.errorCount > 0);
export const INCIDENT_FRAME_INDEX = peakFrame;
export const INCIDENT_START = frames[firstErrorFrame >= 0 ? firstErrorFrame : 0].at;
export const INCIDENT_END = frames[frames.length - 1].at;
export const INCIDENT_FRAME_TIME = frames[peakFrame].at;

export function ts(t: string) {
  return new Date(t);
}

export function fmtTime(t: string) {
  const d = new Date(t);
  return d.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZone: "UTC",
  });
}

export function fmtClock(t: string) {
  const d = new Date(t);
  return d.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
}

export function eventsForResource(uid: string): KubeEvent[] {
  return events.filter((e) => e.uid === uid);
}

const nodeIndex = new Map<string, GraphNode>(graph.nodes.map((n) => [n.id, n]));
export function nodeById(id: string): GraphNode | undefined {
  return nodeIndex.get(id);
}

export function inNamespace(nsScope: string, ns: string): boolean {
  return nsScope === ALL_NS || ns === nsScope;
}

export interface RelatedResource {
  node: GraphNode;
  type: EdgeType;
  direction: "out" | "in";
}

export function relatedResources(id: string): RelatedResource[] {
  const out: RelatedResource[] = [];
  for (const e of graph.edges) {
    if (e.source === id) {
      const n = nodeById(e.target);
      if (n) out.push({ node: n, type: e.type, direction: "out" });
    } else if (e.target === id) {
      const n = nodeById(e.source);
      if (n) out.push({ node: n, type: e.type, direction: "in" });
    }
  }
  return out;
}

// Adjacency for fast neighbor lookups.
const adjacency = new Map<string, Set<string>>();
for (const e of graph.edges) {
  if (!adjacency.has(e.source)) adjacency.set(e.source, new Set());
  if (!adjacency.has(e.target)) adjacency.set(e.target, new Set());
  adjacency.get(e.source)!.add(e.target);
  adjacency.get(e.target)!.add(e.source);
}

export function neighbors(id: string): Set<string> {
  return adjacency.get(id) ?? new Set();
}

// Nodes within `hops` of the given node (inclusive).
export function withinHops(id: string, hops: number): Set<string> {
  const seen = new Set<string>([id]);
  let frontier = [id];
  for (let h = 0; h < hops; h++) {
    const next: string[] = [];
    for (const cur of frontier) {
      for (const nb of neighbors(cur)) {
        if (!seen.has(nb)) {
          seen.add(nb);
          next.push(nb);
        }
      }
    }
    frontier = next;
  }
  return seen;
}

// Nodes that ever appear in any snapshot frame (the tier that changes over time).
const FRAMED_NODES = new Set<string>(frames.flatMap((f) => Object.keys(f.nodes)));

// Status of a node at a given frame index.
export function statusAtFrame(nodeId: string, frameIndex: number): Status {
  const frame = frames[frameIndex];
  if (frame && frame.nodes[nodeId]) return frame.nodes[nodeId];
  if (!FRAMED_NODES.has(nodeId)) return nodeById(nodeId)?.status ?? "healthy";
  return "gone";
}

export function isUnhealthy(s: Status): boolean {
  return s === "error" || s === "degraded" || s === "pending";
}

// The set of node ids to render in the graph "Unhealthy only" view:
// unhealthy nodes (in scope) plus their direct neighbors.
export function unhealthyViewIds(frameIndex: number, nsScope: string): Set<string> {
  const ids = new Set<string>();
  for (const n of graph.nodes) {
    if (!inNamespace(nsScope, n.namespace)) continue;
    if (isUnhealthy(statusAtFrame(n.id, frameIndex))) {
      ids.add(n.id);
      for (const nb of neighbors(n.id)) ids.add(nb);
    }
  }
  return ids;
}

// ----- Causal trace ("Trace cause") ---------------------------------------

export interface CauseTrace {
  steps: KubeEvent[];
  nodeIds: Set<string>;
  root: KubeEvent | null;
  symptom: KubeEvent | null;
}

export function connectedComponent(id: string): Set<string> {
  const seen = new Set<string>([id]);
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const nb of neighbors(cur)) {
      if (!seen.has(nb)) {
        seen.add(nb);
        stack.push(nb);
      }
    }
  }
  return seen;
}

export function traceCause(eventId: string): CauseTrace {
  const empty: CauseTrace = { steps: [], nodeIds: new Set(), root: null, symptom: null };
  const start = events.find((e) => e.id === eventId);
  if (!start) return empty;
  const startMs = new Date(start.timestamp).getTime();

  const comp = nodeById(start.uid) ? connectedComponent(start.uid) : null;

  const steps = events
    .filter(
      (e) =>
        e.severity !== "INFO" &&
        new Date(e.timestamp).getTime() <= startMs &&
        (!comp || comp.has(e.uid) || e.uid === start.uid),
    )
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

  const nodeIds = new Set<string>();
  for (const s of steps) if (nodeById(s.uid)) nodeIds.add(s.uid);
  for (const id of Array.from(nodeIds)) {
    let cur = id;
    for (let depth = 0; depth < 5; depth++) {
      const owner = graph.edges.find((e) => e.type === "owns" && e.target === cur);
      if (!owner) break;
      nodeIds.add(owner.source);
      cur = owner.source;
    }
  }

  return {
    steps,
    nodeIds,
    root: steps.length ? steps[steps.length - 1] : null,
    symptom: start,
  };
}

export function traceableEventFor(uid: string): KubeEvent | null {
  const evs = events.filter((e) => e.uid === uid);
  if (!evs.length) return null;
  const errors = evs.filter((e) => e.severity === "ERROR");
  const warns = evs.filter((e) => e.severity === "WARN");
  const pool = errors.length ? errors : warns.length ? warns : evs;
  return pool[pool.length - 1];
}

// Build resource tree from graph "owns" edges
export interface TreeNode {
  node: GraphNode;
  children: TreeNode[];
}

export function buildTree(nsScope: string): TreeNode[] {
  const ownsChildren = new Map<string, string[]>();
  const hasParent = new Set<string>();
  for (const e of graph.edges) {
    if (e.type === "owns") {
      if (!ownsChildren.has(e.source)) ownsChildren.set(e.source, []);
      ownsChildren.get(e.source)!.push(e.target);
      hasParent.add(e.target);
    }
  }
  const build = (id: string): TreeNode => ({
    node: nodeById(id)!,
    children: (ownsChildren.get(id) ?? []).map(build).filter((c) => c.node),
  });
  const roots = graph.nodes
    .filter(
      (n) =>
        inNamespace(nsScope, n.namespace) &&
        (n.kind === "Deployment" ||
          n.kind === "StatefulSet" ||
          (!hasParent.has(n.id) && ownsChildren.has(n.id))),
    )
    .map((n) => build(n.id))
    .filter((t) => t.node);
  return roots;
}

export function incidentTally() {
  let error = 0;
  let warn = 0;
  let open = 0;
  for (const inc of incidents) {
    if (inc.severity === "ERROR") error++;
    else if (inc.severity === "WARN") warn++;
    if (!inc.resolvedAt) open++;
  }
  return { error, warn, open, total: incidents.length };
}

export function worstStatus(statuses: Status[]): Status {
  return statuses.reduce<Status>(
    (worst, s) => (STATUS_RANK[s] > STATUS_RANK[worst] ? s : worst),
    "healthy",
  );
}

// Frame index closest to a given timestamp (for jumping the time-travel bar).
export function frameIndexForTime(t: string): number {
  const ms = new Date(t).getTime();
  let best = 0;
  for (let i = 0; i < frames.length; i++) {
    if (new Date(frames[i].at).getTime() <= ms) best = i;
  }
  return best;
}
