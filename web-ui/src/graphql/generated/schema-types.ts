export type Maybe<T> = T | null;
export type InputMaybe<T> = Maybe<T>;
/** All built-in and custom scalars, mapped to their actual values */
export type Scalars = {
  ID: { input: string; output: string };
  String: { input: string; output: string };
  Boolean: { input: boolean; output: boolean };
  Int: { input: number; output: number };
  Float: { input: number; output: number };
  /** ISO-8601 UTC timestamp string (e.g. 2026-06-26T09:00:00Z). */
  DateTime: { input: string; output: string };
  /** Arbitrary JSON object used for event and node metadata. */
  JSON: { input: Record<string, unknown>; output: Record<string, unknown> };
};

/**
 * Combined cluster state at a specific point in time.
 * Used by the Time Travel `state` query to provide a consistent
 * cross-pillar snapshot — graph topology, frame data, and active incidents —
 * all pinned to the same timestamp.
 */
export type ClusterState = {
  __typename?: "ClusterState";
  /** Incidents that were open (started before `at` and not yet resolved) at `at`. */
  activeIncidents: Array<Incident>;
  /**
   * Effective timestamp for this state snapshot.
   * May be rounded to the nearest frame boundary.
   */
  at: Scalars["DateTime"]["output"];
  /**
   * The time-travel frame at or immediately before `at`.
   * Null if `at` is before the first snapshot frame.
   */
  frame?: Maybe<Frame>;
  /** Resource graph topology as of `at`. */
  graph: ResourceGraph;
};

/**
 * Graph edge relationship type.
 * Describes how one Kubernetes resource relates to another.
 */
export type EdgeType =
  /** ServiceAccount binds to Role/ClusterRole. */
  | "binds"
  /** Service exposes a workload. */
  | "exposes"
  /** NetworkPolicy governs a workload. */
  | "governs"
  /** Volume mount relationship (Pod → PVC). */
  | "mounts"
  /** Ownership (e.g. Deployment → ReplicaSet, ReplicaSet → Pod). */
  | "owns"
  /** Ingress routes traffic to Service. */
  | "routesTo"
  /** Pod is scheduled on Node. */
  | "runsOn"
  /** HPA scales a workload. */
  | "scales"
  /** Service selects Pods. */
  | "selects"
  /** Generic usage relationship. */
  | "uses";

/**
 * Optional filter applied to the `events` query and the `clusterStream` subscription.
 * All fields are optional — omitting a field means no restriction on that dimension.
 */
export type EventsFilter = {
  /**
   * Restrict to a single namespace.
   * Omit (or pass null) to include all namespaces.
   * Use "cluster" for Node-level resource events.
   */
  namespace?: InputMaybe<Scalars["String"]["input"]>;
  /**
   * Include only events whose severity is in this list.
   * Default (empty list or null): all severities.
   * Example: [WARN, ERROR] gives the default timeline view.
   */
  severities?: InputMaybe<Array<Severity>>;
  /** Include only events at or after this timestamp. */
  since?: InputMaybe<Scalars["DateTime"]["input"]>;
  /**
   * Restrict to a specific resource uid (KubeEvent.uid / GraphNode.id).
   * Useful for loading the event history of a single resource.
   */
  uid?: InputMaybe<Scalars["String"]["input"]>;
  /** Include only events at or before this timestamp. */
  until?: InputMaybe<Scalars["DateTime"]["input"]>;
};

/**
 * A single time-travel snapshot frame.
 * Frames are spaced by `SnapshotSeries.frameMinutes` and together form
 * the playback timeline for the Time Travel feature.
 */
export type Frame = {
  __typename?: "Frame";
  /** UTC timestamp this frame represents. */
  at: Scalars["DateTime"]["output"];
  /** Number of resources in `degraded` status at this frame. */
  degradedCount: Scalars["Int"]["output"];
  /** Number of resources in `error` status at this frame. */
  errorCount: Scalars["Int"]["output"];
  /** Human-readable label describing the frame's overall health summary. */
  label: Scalars["String"]["output"];
  /**
   * Per-resource status map for resources that changed in this frame.
   * Resources absent from this list retain their baseline graph status.
   */
  nodes: Array<FrameNodeStatus>;
  /** Worst-case overall cluster status at this frame. */
  overallStatus: ResourceStatus;
};

/** Status entry for a single resource within a time-travel frame. */
export type FrameNodeStatus = {
  __typename?: "FrameNodeStatus";
  /** GraphNode.id of the resource. */
  resourceId: Scalars["String"]["output"];
  /** Resource status at this frame's timestamp. */
  status: ResourceStatus;
};

/**
 * Payload wrapping a newly completed snapshot Frame.
 * Emitted once per frame window boundary by the ResourceObservation stream.
 */
export type FramePayload = {
  __typename?: "FramePayload";
  /** The completed time-travel frame. */
  frame: Frame;
};

/** A directed relationship edge in the resource graph. */
export type GraphEdge = {
  __typename?: "GraphEdge";
  /** GraphNode.id of the source (parent / referencing) resource. */
  source: Scalars["String"]["output"];
  /** GraphNode.id of the target (child / referenced) resource. */
  target: Scalars["String"]["output"];
  /** Semantic relationship type. */
  type: EdgeType;
};

/** A node (resource) in the Kubernetes resource relationship graph. */
export type GraphNode = {
  __typename?: "GraphNode";
  /**
   * Composite resource identifier: "namespace/Kind/name" for namespaced resources,
   * or just "name" for cluster-scoped resources.
   * Matches KubeEvent.uid for cross-linking.
   */
  id: Scalars["ID"]["output"];
  /** Kubernetes object kind. */
  kind: ObjectKind;
  /** Optional extra metadata (e.g. replica counts, image tags). */
  meta?: Maybe<Scalars["JSON"]["output"]>;
  /** Kubernetes object name. */
  name: Scalars["String"]["output"];
  /**
   * Namespace this resource belongs to.
   * Use "cluster" for Node-level / cluster-scoped resources.
   */
  namespace: Scalars["String"]["output"];
  /** Current health status (or status at the queried snapshot time). */
  status: ResourceStatus;
};

/**
 * A grouped incident — the entry point for the Detect workflow pillar.
 * Aggregates related error/degraded events into a single actionable unit.
 */
export type Incident = {
  __typename?: "Incident";
  /**
   * Application / workload name that owns the affected resources
   * (matches the Deployment or StatefulSet name).
   */
  app: Scalars["String"]["output"];
  /** Stable incident identifier (e.g. "inc-007"). */
  id: Scalars["ID"]["output"];
  /** Namespace where the incident originated. */
  namespace: Scalars["String"]["output"];
  /** UTC timestamp when the incident was resolved, or null if still open. */
  resolvedAt?: Maybe<Scalars["DateTime"]["output"]>;
  /**
   * GraphNode.id of the root Kubernetes resource that triggered this incident
   * (e.g. "payments/Pod/cart-1-2" or "node-5").
   */
  rootResource: Scalars["String"]["output"];
  /** Severity of the incident (WARN for scheduling issues, ERROR for crashes). */
  severity: Severity;
  /** UTC timestamp when the first event in this incident was observed. */
  startsAt: Scalars["DateTime"]["output"];
  /** One-line human-readable summary describing the incident. */
  summary: Scalars["String"]["output"];
  /**
   * Incident type code corresponding to the primary event reason
   * (e.g. "OOMKilled", "ImagePullBackOff", "NodeNotReady").
   */
  type: Scalars["String"]["output"];
};

/** Payload wrapping a new or updated Incident from the aggregator. */
export type IncidentPayload = {
  __typename?: "IncidentPayload";
  /** The newly detected or updated Incident. */
  incident: Incident;
  /**
   * True if this is the first time this incident has been observed (created).
   * False if an existing incident was updated (e.g. resolved).
   */
  isNew: Scalars["Boolean"]["output"];
};

/** Optional filter applied to the `incidents` query. */
export type IncidentsFilter = {
  /**
   * Restrict to a single namespace.
   * Omit (or pass null) to include all namespaces.
   */
  namespace?: InputMaybe<Scalars["String"]["input"]>;
  /** When true, return only open (unresolved) incidents. */
  openOnly?: InputMaybe<Scalars["Boolean"]["input"]>;
  /** Include only incidents with these severity levels. */
  severities?: InputMaybe<Array<Severity>>;
};

/**
 * A Kubernetes runtime event from the RuntimeEvent observation stream.
 * Corresponds to a Kubernetes Event object or a controller-emitted signal.
 */
export type KubeEvent = {
  __typename?: "KubeEvent";
  /** Stable, opaque identifier for this event (e.g. "evt-00123"). */
  id: Scalars["ID"]["output"];
  /** Human-readable event message from the Kubernetes controller. */
  message: Scalars["String"]["output"];
  /** Arbitrary structured metadata (e.g. restartCount, memoryLimit). */
  metadata: Scalars["JSON"]["output"];
  /** Namespace of the object (use "cluster" for Node-level resources). */
  namespace: Scalars["String"]["output"];
  /** Kind of the Kubernetes object that produced this event. */
  objectKind: ObjectKind;
  /** Name of the Kubernetes object that produced this event. */
  objectName: Scalars["String"]["output"];
  /**
   * Composite uid of the parent resource if this event is from a child object
   * (e.g. a Pod event whose parent is a ReplicaSet).
   * Null for top-level resources.
   */
  parentId?: Maybe<Scalars["String"]["output"]>;
  /**
   * Kubernetes event reason code (e.g. "CrashLoopBackOff", "OOMKilled",
   * "ImagePullBackOff", "FailedScheduling", "NodeNotReady").
   */
  reason: Scalars["String"]["output"];
  /** Severity classification derived from event type and reason. */
  severity: Severity;
  /** Originating controller or component (e.g. "kubernetes", "kubelet"). */
  source: Scalars["String"]["output"];
  /** UTC timestamp when this event was recorded. */
  timestamp: Scalars["DateTime"]["output"];
  /**
   * High-level event category (e.g. "LIFECYCLE", "WARNING", "STATE_CHANGE").
   * Distinct from `severity` — this is the Kubernetes event type string.
   */
  type: Scalars["String"]["output"];
  /**
   * Composite resource identifier: "namespace/Kind/name" for namespaced resources
   * or just "name" for cluster-scoped resources (e.g. Nodes).
   * Matches GraphNode.id for cross-linking with the resource graph.
   */
  uid: Scalars["String"]["output"];
};

/** Payload wrapping a new or updated RuntimeEvent from the event bus. */
export type KubeEventPayload = {
  __typename?: "KubeEventPayload";
  /** The newly arrived or updated KubeEvent. */
  event: KubeEvent;
};

/** Per-namespace aggregate summary for the Cluster Overview panel. */
export type NamespaceSummary = {
  __typename?: "NamespaceSummary";
  /** Total number of incidents (open + resolved) in this namespace. */
  incidents: Scalars["Int"]["output"];
  /** Kubernetes namespace name. */
  namespace: Scalars["String"]["output"];
  /** Number of currently open (unresolved) incidents. */
  openIncidents: Scalars["Int"]["output"];
  /** Total number of tracked resources in this namespace. */
  resources: Scalars["Int"]["output"];
  /** Worst-case status across all resources in this namespace. */
  status: ResourceStatus;
};

/**
 * Kubernetes object kinds modelled in KubeScope.
 * Covers the workload, networking, storage, and RBAC resource families.
 */
export type ObjectKind =
  | "ConfigMap"
  | "CronJob"
  | "DaemonSet"
  | "Deployment"
  | "Endpoints"
  | "HorizontalPodAutoscaler"
  | "Ingress"
  | "Job"
  | "Namespace"
  | "NetworkPolicy"
  | "Node"
  | "PVC"
  | "PersistentVolume"
  | "Pod"
  | "ReplicaSet"
  | "Role"
  | "RoleBinding"
  | "Secret"
  | "Service"
  | "ServiceAccount"
  | "StatefulSet"
  | "StorageClass";

export type Query = {
  __typename?: "Query";
  /**
   * Full time-ordered event stream, optionally filtered.
   * Results are sorted ascending by `timestamp` (oldest first).
   *
   * Workflow role: Timeline tab — the primary signal source for the Detect pillar.
   * Default timeline filter is WARN + ERROR; INFO events are opt-in.
   */
  events: Array<KubeEvent>;
  /**
   * Kubernetes resource relationship graph.
   * Defaults to the most recent snapshot topology.
   * Pass `at` to retrieve the graph as of that timestamp (time-travel graph view).
   * Pass `namespace` to restrict nodes to a single namespace.
   *
   * Workflow role: Graph tab — the Relate pillar visualization.
   */
  graph: ResourceGraph;
  /**
   * Aggregated incident list, optionally filtered.
   * Sorted descending by `startsAt` (most recent first).
   *
   * Workflow role: IncidentsPanel — the primary entry point for the Detect pillar.
   */
  incidents: Array<Incident>;
  /**
   * Per-namespace aggregate summary rows.
   * Used by the Cluster Overview panel to render namespace status cards.
   *
   * Workflow role: ClusterOverview — supporting overview pillar.
   */
  namespaces: Array<NamespaceSummary>;
  /**
   * Full snapshot series covering the incident observation window.
   * Provides all frames required for Time Travel playback.
   *
   * Workflow role: TimeTravelBar — drives the slider stop positions and frame colors.
   */
  snapshots: SnapshotSeries;
  /**
   * Full cluster state snapshot at an arbitrary point in time.
   * The `at` argument is required — pass the current time-travel cursor value.
   * The returned `frame` is the nearest frame at or before `at`.
   * The returned `activeIncidents` are incidents open at `at`.
   *
   * Workflow role: Time Travel pillar — unified state for graph + timeline + incidents
   * all pinned to the same timestamp.
   */
  state: ClusterState;
};

export type QueryEventsArgs = {
  filter?: InputMaybe<EventsFilter>;
};

export type QueryGraphArgs = {
  at?: InputMaybe<Scalars["DateTime"]["input"]>;
  namespace?: InputMaybe<Scalars["String"]["input"]>;
};

export type QueryIncidentsArgs = {
  filter?: InputMaybe<IncidentsFilter>;
};

export type QueryStateArgs = {
  at: Scalars["DateTime"]["input"];
};

/**
 * A snapshot of the full Kubernetes resource relationship graph at a point in time.
 * Returned by the `graph` query and embedded in `ClusterState`.
 */
export type ResourceGraph = {
  __typename?: "ResourceGraph";
  /** UTC timestamp this graph snapshot was captured. */
  at: Scalars["DateTime"]["output"];
  /** All directed edges (relationships) between nodes. */
  edges: Array<GraphEdge>;
  /** Active namespaces represented by nodes in this graph. */
  namespaces: Array<Scalars["String"]["output"]>;
  /** All resource nodes in the graph. */
  nodes: Array<GraphNode>;
};

/**
 * Kubernetes resource health status.
 * Ordered from worst to best: error > degraded > pending > terminating > gone > healthy.
 */
export type ResourceStatus = "degraded" | "error" | "gone" | "healthy" | "pending" | "terminating";

/** Event severity level — aligns with the RuntimeEvent stream severity field. */
export type Severity = "ERROR" | "INFO" | "WARN";

/**
 * The full snapshot series covering the incident observation window.
 * Used to drive the Time Travel playback slider.
 */
export type SnapshotSeries = {
  __typename?: "SnapshotSeries";
  /** Interval between consecutive frames in minutes. */
  frameMinutes: Scalars["Int"]["output"];
  /** Ordered frames (ascending by `at`). */
  frames: Array<Frame>;
  /** Start and end of the observation window. */
  window: TimeWindow;
};

/**
 * Discriminated union of payload types pushed over the live-stream subscription.
 * Subscribers inspect the concrete type to determine which handler to invoke.
 */
export type StreamEvent = FramePayload | IncidentPayload | KubeEventPayload;

export type Subscription = {
  __typename?: "Subscription";
  /**
   * Live cluster event stream delivering real-time observations.
   * Pushes three event types:
   *   • KubeEventPayload  — new runtime events as they arrive
   *   • IncidentPayload   — new or updated incident aggregations
   *   • FramePayload      — completed snapshot frames (end of each window)
   *
   * The optional `filter` is applied server-side to reduce client traffic.
   * In demo-mock adapter mode this subscription replays the mock event dataset
   * at accelerated speed to simulate a live cluster.
   *
   * Workflow role: live "detect" feed; enables real-time Timeline updates and
   * auto-advancing graph status without polling.
   */
  clusterStream: StreamEvent;
};

export type SubscriptionClusterStreamArgs = {
  filter?: InputMaybe<EventsFilter>;
};

/** An inclusive time window used by SnapshotSeries. */
export type TimeWindow = {
  __typename?: "TimeWindow";
  /** Start of the observation window (inclusive). */
  from: Scalars["DateTime"]["output"];
  /** End of the observation window (inclusive). */
  to: Scalars["DateTime"]["output"];
};
