/**
 * ClusterStreamSubscription static fixture — typed against the generated GraphQL operation type.
 *
 * The subscription returns a discriminated union `StreamEvent` with three variants:
 *   • KubeEventPayload  — wraps a new KubeEvent
 *   • IncidentPayload   — wraps a new or updated Incident (with `isNew` flag)
 *   • FramePayload      — wraps a completed Frame snapshot
 *
 * This fixture exports one example payload for each variant so tests can
 * assert on each branch of the discriminated union independently.
 *
 * Shape contract:
 *   `ClusterStreamSubscriptionSubscription = { clusterStream:
 *      | { __typename: 'KubeEventPayload'; event: KubeEventFieldsFragment }
 *      | { __typename: 'IncidentPayload'; incident: IncidentFieldsFragment; isNew: boolean }
 *      | { __typename: 'FramePayload'; frame: FrameFieldsFragment }
 *   }`
 */
import type {
  ClusterStreamSubscriptionSubscription,
  KubeEventFieldsFragment,
  IncidentFieldsFragment,
  FrameFieldsFragment,
} from "@/graphql/generated/graphql";

// ─── KubeEventPayload variant ────────────────────────────────────────────────

const streamEvent: KubeEventFieldsFragment = {
  id: "evt-00101",
  timestamp: "2026-06-26T09:12:00Z",
  source: "kubernetes",
  type: "WARNING",
  objectKind: "Node",
  objectName: "node-5",
  namespace: "cluster",
  uid: "node-5",
  parentId: null,
  reason: "NodeNotReady",
  message: "Node node-5 status is now: NotReady (kubelet stopped posting status)",
  severity: "ERROR",
  metadata: {},
};

/**
 * Static fixture for the `KubeEventPayload` branch of ClusterStreamSubscription.
 */
export const clusterStreamKubeEventFixture: ClusterStreamSubscriptionSubscription = {
  clusterStream: {
    __typename: "KubeEventPayload",
    event: streamEvent,
  },
};

// ─── IncidentPayload variant ─────────────────────────────────────────────────

const streamIncident: IncidentFieldsFragment = {
  id: "inc-015",
  namespace: "cluster",
  app: "node-5",
  type: "NodeNotReady",
  severity: "ERROR",
  rootResource: "node-5",
  startsAt: "2026-06-26T09:12:00Z",
  resolvedAt: null,
  summary: "node-5 NotReady -> 26 pods evicted across namespaces",
};

/**
 * Static fixture for the `IncidentPayload` branch of ClusterStreamSubscription
 * representing a newly detected incident (`isNew: true`).
 */
export const clusterStreamIncidentFixture: ClusterStreamSubscriptionSubscription = {
  clusterStream: {
    __typename: "IncidentPayload",
    incident: streamIncident,
    isNew: true,
  },
};

/**
 * Static fixture for the `IncidentPayload` branch representing an
 * updated/resolved incident (`isNew: false`).
 */
export const clusterStreamIncidentResolvedFixture: ClusterStreamSubscriptionSubscription = {
  clusterStream: {
    __typename: "IncidentPayload",
    incident: {
      ...streamIncident,
      id: "inc-013",
      namespace: "staging",
      app: "billing",
      type: "OOMKilled",
      rootResource: "staging/Pod/billing-0",
      startsAt: "2026-06-26T08:56:00Z",
      resolvedAt: "2026-06-26T09:04:00Z",
      summary: "billing: pod OOMKilled x4 (256Mi limit)",
    },
    isNew: false,
  },
};

// ─── FramePayload variant ─────────────────────────────────────────────────────

const streamFrame: FrameFieldsFragment = {
  at: "2026-06-26T09:20:00Z",
  label: "8 error / 12 degraded resources",
  overallStatus: "error",
  errorCount: 8,
  degradedCount: 12,
  nodes: [
    { resourceId: "node-5", status: "error" },
    { resourceId: "payments/Pod/cart-1-2", status: "error" },
    { resourceId: "payments/Deployment/cart-1", status: "error" },
    { resourceId: "staging/Deployment/reporting", status: "error" },
    { resourceId: "prod/Deployment/auth", status: "degraded" },
  ],
};

/**
 * Static fixture for the `FramePayload` branch of ClusterStreamSubscription.
 */
export const clusterStreamFrameFixture: ClusterStreamSubscriptionSubscription = {
  clusterStream: {
    __typename: "FramePayload",
    frame: streamFrame,
  },
};

/** All three fixture variants in a tuple — for parameterised tests. */
export const allClusterStreamFixtures = [
  clusterStreamKubeEventFixture,
  clusterStreamIncidentFixture,
  clusterStreamIncidentResolvedFixture,
  clusterStreamFrameFixture,
] as const;
