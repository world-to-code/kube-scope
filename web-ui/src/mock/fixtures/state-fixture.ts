/**
 * StateQuery static fixture — typed against the generated GraphQL operation type.
 *
 * Represents the cluster state pinned to 2026-06-26T09:20:00Z — the peak
 * incident window after node-5 goes NotReady.  The `frame` is the snapshot
 * at or before that timestamp, the `graph` shows the current topology, and
 * `activeIncidents` are all incidents that started before and were not yet
 * resolved at 09:20 UTC.
 *
 * Shape contract: `StateQueryQuery = { state: { at, frame, graph, activeIncidents } }`
 */
import type {
  StateQueryQuery,
  FrameFieldsFragment,
  ResourceGraphFieldsFragment,
  IncidentFieldsFragment,
} from "@/graphql/generated/graphql";

/** The time-travel cursor this state fixture is pinned to. */
export const FIXTURE_STATE_AT = "2026-06-26T09:20:00Z";

const stateFrame: FrameFieldsFragment = {
  at: "2026-06-26T09:20:00Z",
  label: "8 error / 12 degraded resources",
  overallStatus: "error",
  errorCount: 8,
  degradedCount: 12,
  nodes: [
    { resourceId: "node-5", status: "error" },
    { resourceId: "node-1", status: "degraded" },
    { resourceId: "payments/Pod/cart-1-2", status: "error" },
    { resourceId: "payments/Deployment/cart-1", status: "error" },
    { resourceId: "payments/StatefulSet/web-1", status: "error" },
    { resourceId: "payments/PVC/web-1-data", status: "error" },
    { resourceId: "payments/Pod/auth-1-v2-0", status: "error" },
    { resourceId: "payments/Deployment/auth-1", status: "error" },
    { resourceId: "prod/Deployment/auth", status: "degraded" },
    { resourceId: "prod/ConfigMap/api-config", status: "gone" },
    { resourceId: "prod/Deployment/api", status: "error" },
    { resourceId: "staging/Deployment/reporting", status: "error" },
  ],
};

const stateGraph: ResourceGraphFieldsFragment = {
  at: "2026-06-26T09:20:00Z",
  namespaces: ["prod", "staging", "payments", "data", "monitoring"],
  nodes: [
    // Cluster nodes
    {
      id: "node-1",
      kind: "Node",
      name: "node-1",
      namespace: "cluster",
      status: "degraded",
      meta: null,
    },
    {
      id: "node-5",
      kind: "Node",
      name: "node-5",
      namespace: "cluster",
      status: "error",
      meta: null,
    },
    // prod workload (degraded)
    {
      id: "prod/Deployment/web",
      kind: "Deployment",
      name: "web",
      namespace: "prod",
      status: "healthy",
      meta: { replicas: 3 },
    },
    {
      id: "prod/Pod/web-0",
      kind: "Pod",
      name: "web-7d9f-a86",
      namespace: "prod",
      status: "healthy",
      meta: null,
    },
    {
      id: "prod/Deployment/api",
      kind: "Deployment",
      name: "api",
      namespace: "prod",
      status: "error",
      meta: null,
    },
    {
      id: "prod/ConfigMap/api-config",
      kind: "ConfigMap",
      name: "api-config",
      namespace: "prod",
      status: "gone",
      meta: null,
    },
    // payments workload (error cascade)
    {
      id: "payments/Deployment/cart-1",
      kind: "Deployment",
      name: "cart-1",
      namespace: "payments",
      status: "error",
      meta: null,
    },
    {
      id: "payments/Pod/cart-1-2",
      kind: "Pod",
      name: "cart-1-7d9f-c42",
      namespace: "payments",
      status: "error",
      meta: null,
    },
    {
      id: "payments/Deployment/auth-1",
      kind: "Deployment",
      name: "auth-1",
      namespace: "payments",
      status: "error",
      meta: null,
    },
    {
      id: "payments/Pod/auth-1-v2-0",
      kind: "Pod",
      name: "auth-1-8a2c-d64",
      namespace: "payments",
      status: "error",
      meta: null,
    },
    {
      id: "payments/StatefulSet/web-1",
      kind: "StatefulSet",
      name: "web-1",
      namespace: "payments",
      status: "error",
      meta: null,
    },
    {
      id: "payments/PVC/web-1-data",
      kind: "PVC",
      name: "web-1-data",
      namespace: "payments",
      status: "error",
      meta: null,
    },
  ],
  edges: [
    { source: "prod/Deployment/web", target: "prod/Pod/web-0", type: "owns" },
    { source: "prod/Pod/web-0", target: "node-1", type: "runsOn" },
    { source: "payments/Deployment/cart-1", target: "payments/Pod/cart-1-2", type: "owns" },
    { source: "payments/Pod/cart-1-2", target: "node-5", type: "runsOn" },
    { source: "payments/StatefulSet/web-1", target: "payments/PVC/web-1-data", type: "mounts" },
  ],
};

const activeIncidents: IncidentFieldsFragment[] = [
  // These incidents all started before 09:20 and were unresolved at that time.
  {
    id: "inc-011",
    namespace: "payments",
    app: "cart-1",
    type: "OOMKilled",
    severity: "ERROR",
    rootResource: "payments/Pod/cart-1-2",
    startsAt: "2026-06-26T08:43:00Z",
    resolvedAt: null,
    summary: "cart-1: pod OOMKilled x3 (256Mi limit)",
  },
  {
    id: "inc-009",
    namespace: "payments",
    app: "sync",
    type: "FailedScheduling",
    severity: "WARN",
    rootResource: "payments/Pod/sync-scaleup",
    startsAt: "2026-06-26T08:43:30Z",
    resolvedAt: null,
    summary: "sync: pod Pending — insufficient cluster cpu/memory (node-5 pressure)",
  },
  {
    id: "inc-010",
    namespace: "payments",
    app: "web-1",
    type: "PVCPending",
    severity: "ERROR",
    rootResource: "payments/PVC/web-1-data",
    startsAt: "2026-06-26T08:51:30Z",
    resolvedAt: null,
    summary: 'web-1: PVC unbound (storageclass "fast" missing provisioner) -> pod stuck',
  },
  {
    id: "inc-004",
    namespace: "prod",
    app: "auth",
    type: "FailedScheduling",
    severity: "WARN",
    rootResource: "prod/Pod/auth-scaleup",
    startsAt: "2026-06-26T08:54:30Z",
    resolvedAt: null,
    summary: "auth: pod Pending — insufficient cluster cpu/memory (node-1 pressure)",
  },
  {
    id: "inc-007",
    namespace: "payments",
    app: "auth-1",
    type: "ImagePullBackOff",
    severity: "ERROR",
    rootResource: "payments/Pod/auth-1-v2-0",
    startsAt: "2026-06-26T09:03:30Z",
    resolvedAt: null,
    summary: "auth-1: bad image auth-1:v2 -> CrashLoop",
  },
  {
    id: "inc-015",
    namespace: "cluster",
    app: "node-5",
    type: "NodeNotReady",
    severity: "ERROR",
    rootResource: "node-5",
    startsAt: "2026-06-26T09:12:00Z",
    resolvedAt: null,
    summary: "node-5 NotReady -> 26 pods evicted across namespaces",
  },
];

/**
 * Static fixture for the `StateQuery` SDL operation.
 * TypeScript validates this against `StateQueryQuery` at compile time.
 */
export const stateFixture: StateQueryQuery = {
  state: {
    at: FIXTURE_STATE_AT,
    frame: stateFrame,
    graph: stateGraph,
    activeIncidents,
  },
};

/** The `state.frame` portion only — for targeted assertions. */
export const fixtureStateFrame = stateFrame;
/** The `state.activeIncidents` portion only — for targeted assertions. */
export const fixtureActiveIncidents = activeIncidents;
