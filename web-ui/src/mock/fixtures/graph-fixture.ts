/**
 * GraphQuery static fixture — typed against the generated GraphQL operation type.
 *
 * Contains a representative subset of the resource graph: Nodes, one full
 * Deployment→ReplicaSet→Pod ownership chain, a Service, a ConfigMap, a PVC,
 * and a StatefulSet. Edges cover the `owns`, `runsOn`, `selects`, `mounts`,
 * and `exposes` relationship types.
 *
 * Shape contract: `GraphQueryQuery = { graph: ResourceGraphFieldsFragment }`
 */
import type {
  GraphQueryQuery,
  GraphNodeFieldsFragment,
  GraphEdgeFieldsFragment,
  ResourceGraphFieldsFragment,
} from "@/graphql/generated/graphql";

const nodes: GraphNodeFieldsFragment[] = [
  // Cluster-scoped Nodes
  {
    id: "node-1",
    kind: "Node",
    name: "node-1",
    namespace: "cluster",
    status: "healthy",
    meta: null,
  },
  { id: "node-5", kind: "Node", name: "node-5", namespace: "cluster", status: "error", meta: null },

  // prod/web workload chain
  {
    id: "prod/Deployment/web",
    kind: "Deployment",
    name: "web",
    namespace: "prod",
    status: "healthy",
    meta: { replicas: 3, availableReplicas: 3 },
  },
  {
    id: "prod/ReplicaSet/web-v1",
    kind: "ReplicaSet",
    name: "web-7d9f",
    namespace: "prod",
    status: "healthy",
    meta: null,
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
    id: "prod/Pod/web-1",
    kind: "Pod",
    name: "web-7d9f-b25",
    namespace: "prod",
    status: "healthy",
    meta: null,
  },

  // prod/web networking
  {
    id: "prod/Service/web",
    kind: "Service",
    name: "web",
    namespace: "prod",
    status: "healthy",
    meta: null,
  },
  {
    id: "prod/ConfigMap/web-config",
    kind: "ConfigMap",
    name: "web-config",
    namespace: "prod",
    status: "healthy",
    meta: null,
  },

  // payments/cart-1 workload chain (degraded)
  {
    id: "payments/Deployment/cart-1",
    kind: "Deployment",
    name: "cart-1",
    namespace: "payments",
    status: "degraded",
    meta: { replicas: 4, availableReplicas: 3 },
  },
  {
    id: "payments/ReplicaSet/cart-1-v1",
    kind: "ReplicaSet",
    name: "cart-1-v1",
    namespace: "payments",
    status: "healthy",
    meta: null,
  },
  {
    id: "payments/Pod/cart-1-0",
    kind: "Pod",
    name: "cart-1-7d9f-a01",
    namespace: "payments",
    status: "healthy",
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

  // payments/web-1 StatefulSet with PVC (pending)
  {
    id: "payments/StatefulSet/web-1",
    kind: "StatefulSet",
    name: "web-1",
    namespace: "payments",
    status: "degraded",
    meta: { replicas: 4, availableReplicas: 3 },
  },
  {
    id: "payments/Pod/web-1-0",
    kind: "Pod",
    name: "web-1-7d9f-a57",
    namespace: "payments",
    status: "pending",
    meta: null,
  },
  {
    id: "payments/PVC/web-1-data",
    kind: "PVC",
    name: "web-1-data",
    namespace: "payments",
    status: "pending",
    meta: null,
  },
];

const edges: GraphEdgeFieldsFragment[] = [
  // Deployment → ReplicaSet
  { source: "prod/Deployment/web", target: "prod/ReplicaSet/web-v1", type: "owns" },
  // ReplicaSet → Pods
  { source: "prod/ReplicaSet/web-v1", target: "prod/Pod/web-0", type: "owns" },
  { source: "prod/ReplicaSet/web-v1", target: "prod/Pod/web-1", type: "owns" },
  // Pods → Node
  { source: "prod/Pod/web-0", target: "node-1", type: "runsOn" },
  { source: "prod/Pod/web-1", target: "node-1", type: "runsOn" },
  // Service → Pods
  { source: "prod/Service/web", target: "prod/Pod/web-0", type: "selects" },
  { source: "prod/Service/web", target: "prod/Pod/web-1", type: "selects" },
  // Pod → ConfigMap
  { source: "prod/Pod/web-0", target: "prod/ConfigMap/web-config", type: "uses" },

  // payments chain
  { source: "payments/Deployment/cart-1", target: "payments/ReplicaSet/cart-1-v1", type: "owns" },
  { source: "payments/ReplicaSet/cart-1-v1", target: "payments/Pod/cart-1-0", type: "owns" },
  { source: "payments/ReplicaSet/cart-1-v1", target: "payments/Pod/cart-1-2", type: "owns" },
  { source: "payments/Pod/cart-1-0", target: "node-1", type: "runsOn" },
  { source: "payments/Pod/cart-1-2", target: "node-5", type: "runsOn" },

  // StatefulSet → Pod → PVC
  { source: "payments/StatefulSet/web-1", target: "payments/Pod/web-1-0", type: "owns" },
  { source: "payments/Pod/web-1-0", target: "payments/PVC/web-1-data", type: "mounts" },
];

const graph: ResourceGraphFieldsFragment = {
  at: "2026-06-26T09:20:00Z",
  namespaces: ["prod", "payments"],
  nodes,
  edges,
};

/**
 * Static fixture for the `GraphQuery` SDL operation.
 * TypeScript validates this against `GraphQueryQuery` at compile time.
 */
export const graphFixture: GraphQueryQuery = { graph };

/** Convenience exports for targeted test assertions. */
export const fixtureGraphNodes = nodes;
export const fixtureGraphEdges = edges;
