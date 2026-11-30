/**
 * KubeScope Demo-Mock Adapter — v1.0
 * ====================================
 * Swappable data-layer adapter.  In `demo-mock` mode it satisfies every
 * GraphQL query/subscription contract using local mock JSON files.
 * In `graphql-live` mode (future) this file is replaced by a urql client
 * targeting the real backend.
 *
 * All return shapes are typed against the generated GraphQL types produced by
 * `graphql-codegen` + `@graphql-codegen/client-preset` running against
 * `src/graphql/schema.graphql`, so TypeScript enforces contract fidelity
 * between the adapter and the SDL schema at compile time.
 */

// ── Import generated GraphQL types ──────────────────────────────────────────
// schema-types.ts: full SDL domain types (KubeEvent, GraphNode, etc.)
import type {
  KubeEvent,
  GraphNode,
  GraphEdge,
  ResourceGraph,
  Frame,
  FrameNodeStatus,
  SnapshotSeries,
  Incident,
  NamespaceSummary,
  ClusterState,
  EventsFilter,
  IncidentsFilter,
  Severity,
  ResourceStatus,
  ObjectKind,
  EdgeType as GqlEdgeType,
} from "@/graphql/generated/schema-types";

// ── Raw mock imports (original JSON shape) ───────────────────────────────────
import eventsJson from "@/mock/events.json";
import graphJson from "@/mock/graph.json";
import snapshotsJson from "@/mock/snapshots.json";
import incidentsJson from "@/mock/incidents.json";
import namespacesJson from "@/mock/namespaces.json";

// ── Internal types matching the raw mock JSON shapes ─────────────────────────

type RawStatus = "healthy" | "degraded" | "error" | "pending" | "terminating" | "gone";
type RawSeverity = "INFO" | "WARN" | "ERROR";
type RawObjectKind =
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
type RawEdgeType =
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

interface RawKubeEvent {
  id: string;
  timestamp: string;
  source: string;
  type: string;
  objectKind: RawObjectKind;
  objectName: string;
  namespace: string;
  uid: string;
  parentId: string | null;
  reason: string;
  message: string;
  severity: RawSeverity;
  metadata: Record<string, unknown>;
}

interface RawGraphNode {
  id: string;
  kind: RawObjectKind;
  name: string;
  namespace: string;
  status: RawStatus;
  meta?: Record<string, unknown>;
}

interface RawGraphEdge {
  source: string;
  target: string;
  type: RawEdgeType;
}

interface RawGraph {
  at: string;
  namespaces: string[];
  nodes: RawGraphNode[];
  edges: RawGraphEdge[];
}

/** Mock Frame.nodes is a Record<id, status> plain object (pre-GraphQL shape). */
interface RawFrame {
  at: string;
  label: string;
  overallStatus: RawStatus;
  errorCount: number;
  degradedCount: number;
  nodes: Record<string, RawStatus>;
}

interface RawSnapshots {
  window: { from: string; to: string };
  frameMinutes: number;
  frames: RawFrame[];
}

interface RawIncident {
  id: string;
  namespace: string;
  app: string;
  type: string;
  severity: RawSeverity;
  rootResource: string;
  startsAt: string;
  resolvedAt: string | null;
  summary: string;
}

interface RawNamespaceSummary {
  namespace: string;
  resources: number;
  incidents: number;
  openIncidents: number;
  status: RawStatus;
}

// ── Load and sort raw mock data ───────────────────────────────────────────────

const rawEvents = (eventsJson as unknown as RawKubeEvent[])
  .slice()
  .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
const rawGraph = graphJson as unknown as RawGraph;
const rawSnapshots = snapshotsJson as unknown as RawSnapshots;
const rawIncidents = incidentsJson as unknown as RawIncident[];
const rawNamespaces = namespacesJson as unknown as RawNamespaceSummary[];

// ── Shape-mapping helpers ─────────────────────────────────────────────────────

function toGqlStatus(s: RawStatus): ResourceStatus {
  return s as ResourceStatus;
}

function toGqlSeverity(s: RawSeverity): Severity {
  return s as Severity;
}

function toGqlObjectKind(k: RawObjectKind): ObjectKind {
  return k as ObjectKind;
}

function toGqlEdgeType(t: RawEdgeType): GqlEdgeType {
  return t as GqlEdgeType;
}

function toGqlEvent(e: RawKubeEvent): KubeEvent {
  return {
    __typename: "KubeEvent",
    id: e.id,
    timestamp: e.timestamp,
    source: e.source,
    type: e.type,
    objectKind: toGqlObjectKind(e.objectKind),
    objectName: e.objectName,
    namespace: e.namespace,
    uid: e.uid,
    parentId: e.parentId ?? null,
    reason: e.reason,
    message: e.message,
    severity: toGqlSeverity(e.severity),
    metadata: e.metadata,
  };
}

function toGqlNode(n: RawGraphNode): GraphNode {
  return {
    __typename: "GraphNode",
    id: n.id,
    kind: toGqlObjectKind(n.kind),
    name: n.name,
    namespace: n.namespace,
    status: toGqlStatus(n.status),
    meta: n.meta ?? null,
  };
}

function toGqlEdge(e: RawGraphEdge): GraphEdge {
  return {
    __typename: "GraphEdge",
    source: e.source,
    target: e.target,
    type: toGqlEdgeType(e.type),
  };
}

function toGqlGraph(g: RawGraph): ResourceGraph {
  return {
    __typename: "ResourceGraph",
    at: g.at,
    namespaces: g.namespaces,
    nodes: g.nodes.map(toGqlNode),
    edges: g.edges.map(toGqlEdge),
  };
}

function rawNodesToFrameNodeStatus(nodes: Record<string, RawStatus>): FrameNodeStatus[] {
  return Object.entries(nodes).map(([resourceId, status]) => ({
    __typename: "FrameNodeStatus" as const,
    resourceId,
    status: toGqlStatus(status),
  }));
}

function toGqlFrame(f: RawFrame): Frame {
  return {
    __typename: "Frame",
    at: f.at,
    label: f.label,
    overallStatus: toGqlStatus(f.overallStatus),
    errorCount: f.errorCount,
    degradedCount: f.degradedCount,
    nodes: rawNodesToFrameNodeStatus(f.nodes),
  };
}

function toGqlIncident(i: RawIncident): Incident {
  return {
    __typename: "Incident",
    id: i.id,
    namespace: i.namespace,
    app: i.app,
    type: i.type,
    severity: toGqlSeverity(i.severity),
    rootResource: i.rootResource,
    startsAt: i.startsAt,
    resolvedAt: i.resolvedAt ?? null,
    summary: i.summary,
  };
}

function toGqlNamespaceSummary(n: RawNamespaceSummary): NamespaceSummary {
  return {
    __typename: "NamespaceSummary",
    namespace: n.namespace,
    resources: n.resources,
    incidents: n.incidents,
    openIncidents: n.openIncidents,
    status: toGqlStatus(n.status),
  };
}

// ── Cached GraphQL-typed data (computed once at module load) ──────────────────

const gqlEvents: KubeEvent[] = rawEvents.map(toGqlEvent);
const gqlGraph: ResourceGraph = toGqlGraph(rawGraph);
const gqlFrames: Frame[] = rawSnapshots.frames.map(toGqlFrame);

const gqlSnapshots: SnapshotSeries = {
  __typename: "SnapshotSeries",
  window: {
    __typename: "TimeWindow",
    from: rawSnapshots.window.from,
    to: rawSnapshots.window.to,
  },
  frameMinutes: rawSnapshots.frameMinutes,
  frames: gqlFrames,
};

const gqlIncidents: Incident[] = rawIncidents.map(toGqlIncident);
const gqlNamespaces: NamespaceSummary[] = rawNamespaces.map(toGqlNamespaceSummary);

// ── Public adapter API ───────────────────────────────────────────────────────
// Each function mirrors a GraphQL query field with matching filter semantics.

/**
 * Returns events sorted ascending by timestamp, with optional filter applied.
 * Matches the `events` query field in the GraphQL SDL.
 */
export function queryEvents(filter?: EventsFilter | null): KubeEvent[] {
  let result = gqlEvents;

  if (filter?.namespace) {
    result = result.filter((e) => e.namespace === filter.namespace);
  }
  if (filter?.uid) {
    result = result.filter((e) => e.uid === filter.uid);
  }
  if (filter?.severities && filter.severities.length > 0) {
    const sevSet = new Set(filter.severities);
    result = result.filter((e) => sevSet.has(e.severity));
  }
  if (filter?.since) {
    const since = new Date(filter.since).getTime();
    result = result.filter((e) => new Date(e.timestamp).getTime() >= since);
  }
  if (filter?.until) {
    const until = new Date(filter.until).getTime();
    result = result.filter((e) => new Date(e.timestamp).getTime() <= until);
  }

  return result;
}

/**
 * Returns the resource relationship graph, optionally filtered by namespace.
 * In demo-mock mode `at` is ignored (single static topology).
 * Matches the `graph` query field in the GraphQL SDL.
 */
export function queryGraph(namespace?: string | null, _at?: string | null): ResourceGraph {
  if (!namespace) return gqlGraph;
  return {
    ...gqlGraph,
    nodes: gqlGraph.nodes.filter((n) => n.namespace === namespace || namespace === "__all__"),
    edges: gqlGraph.edges.filter((e) => {
      const src = gqlGraph.nodes.find((n) => n.id === e.source);
      const tgt = gqlGraph.nodes.find((n) => n.id === e.target);
      return src?.namespace === namespace || tgt?.namespace === namespace;
    }),
  };
}

/**
 * Returns the full snapshot series for the Time Travel bar.
 * Matches the `snapshots` query field in the GraphQL SDL.
 */
export function querySnapshots(): SnapshotSeries {
  return gqlSnapshots;
}

/**
 * Returns incidents sorted descending by startsAt, with optional filter applied.
 * Matches the `incidents` query field in the GraphQL SDL.
 */
export function queryIncidents(filter?: IncidentsFilter | null): Incident[] {
  let result = gqlIncidents;

  if (filter?.namespace) {
    result = result.filter((i) => i.namespace === filter.namespace);
  }
  if (filter?.severities && filter.severities.length > 0) {
    const sevSet = new Set(filter.severities);
    result = result.filter((i) => sevSet.has(i.severity));
  }
  if (filter?.openOnly) {
    result = result.filter((i) => !i.resolvedAt);
  }

  return result
    .slice()
    .sort((a, b) => new Date(b.startsAt).getTime() - new Date(a.startsAt).getTime());
}

/**
 * Returns per-namespace aggregate summary rows.
 * Matches the `namespaces` query field in the GraphQL SDL.
 */
export function queryNamespaces(): NamespaceSummary[] {
  return gqlNamespaces;
}

/**
 * Returns the full cluster state pinned to a specific timestamp.
 * Matches the `state` query field in the GraphQL SDL.
 */
export function queryState(at: string): ClusterState {
  const atMs = new Date(at).getTime();

  // Find the frame at or immediately before `at`.
  let bestFrame: Frame | null = null;
  for (const f of gqlFrames) {
    if (new Date(f.at).getTime() <= atMs) bestFrame = f;
  }

  // Active incidents = started before `at` and not yet resolved at `at`.
  const activeIncidents = gqlIncidents.filter((i) => {
    const started = new Date(i.startsAt).getTime() <= atMs;
    const notResolved = !i.resolvedAt || new Date(i.resolvedAt).getTime() > atMs;
    return started && notResolved;
  });

  return {
    __typename: "ClusterState",
    at,
    frame: bestFrame,
    graph: gqlGraph,
    activeIncidents,
  };
}

// ── Adapter mode ──────────────────────────────────────────────────────────────

/** Identifies which data source this adapter uses. */
export type AdapterMode = "demo-mock" | "graphql-live";

/** This build uses the demo-mock adapter — no backend required. */
export const ADAPTER_MODE: AdapterMode = "demo-mock";

// ── Re-export generated types for consumer convenience ───────────────────────

export type {
  KubeEvent,
  GraphNode,
  GraphEdge,
  ResourceGraph,
  Frame,
  FrameNodeStatus,
  SnapshotSeries,
  Incident,
  NamespaceSummary,
  ClusterState,
  EventsFilter,
  IncidentsFilter,
  Severity,
  ResourceStatus,
  ObjectKind,
} from "@/graphql/generated/schema-types";

// Named re-export of TypedDocumentNode operation documents (for future urql usage)
export {
  EventsQueryDocument,
  GraphQueryDocument,
  SnapshotsQueryDocument,
  IncidentsQueryDocument,
  NamespacesQueryDocument,
  StateQueryDocument,
  ClusterStreamSubscriptionDocument,
} from "@/graphql/generated/operations";
