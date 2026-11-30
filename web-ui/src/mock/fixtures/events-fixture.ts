/**
 * EventsQuery static fixture — typed against the generated GraphQL operation type.
 *
 * Provides a representative subset of the mock event stream covering all three
 * severity levels (INFO, WARN, ERROR) and multiple object kinds.
 *
 * Shape contract: `EventsQueryQuery = { events: Array<KubeEventFieldsFragment> }`
 */
import type { EventsQueryQuery, KubeEventFieldsFragment } from "@/graphql/generated/graphql";

/** Representative events covering all severity levels and object kinds. */
const events: KubeEventFieldsFragment[] = [
  // INFO — healthy Deployment lifecycle event
  {
    id: "evt-00001",
    timestamp: "2026-06-26T08:30:29Z",
    source: "kubernetes",
    type: "LIFECYCLE",
    objectKind: "Deployment",
    objectName: "web",
    namespace: "prod",
    uid: "prod/Deployment/web",
    parentId: null,
    reason: "Available",
    message: "Deployment is healthy, 3/3 replicas available",
    severity: "INFO",
    metadata: { replicas: 3 },
  },
  // INFO — healthy StatefulSet lifecycle event
  {
    id: "evt-00004",
    timestamp: "2026-06-26T08:30:46Z",
    source: "kubernetes",
    type: "LIFECYCLE",
    objectKind: "StatefulSet",
    objectName: "cart",
    namespace: "prod",
    uid: "prod/StatefulSet/cart",
    parentId: null,
    reason: "Available",
    message: "StatefulSet is healthy, 2/2 replicas available",
    severity: "INFO",
    metadata: { replicas: 2 },
  },
  // WARN — Node memory pressure
  {
    id: "evt-00076",
    timestamp: "2026-06-26T08:43:30Z",
    source: "kubernetes",
    type: "WARNING",
    objectKind: "Node",
    objectName: "node-5",
    namespace: "cluster",
    uid: "node-5",
    parentId: null,
    reason: "MemoryPressure",
    message: "Node node-5 under memory pressure",
    severity: "WARN",
    metadata: {},
  },
  // WARN — Pod scheduling failure
  {
    id: "evt-00077",
    timestamp: "2026-06-26T08:43:30Z",
    source: "kubernetes",
    type: "WARNING",
    objectKind: "Pod",
    objectName: "sync-7d9f-z69",
    namespace: "payments",
    uid: "payments/Pod/sync-scaleup",
    parentId: "payments/ReplicaSet/sync-v1",
    reason: "FailedScheduling",
    message: "0/5 nodes available: insufficient cpu, insufficient memory",
    severity: "WARN",
    metadata: {},
  },
  // ERROR — OOMKilled pod
  {
    id: "evt-00083",
    timestamp: "2026-06-26T08:43:00Z",
    source: "kubernetes",
    type: "WARNING",
    objectKind: "Pod",
    objectName: "cart-1-7d9f-c42",
    namespace: "payments",
    uid: "payments/Pod/cart-1-2",
    parentId: "payments/ReplicaSet/cart-1-v1",
    reason: "OOMKilled",
    message: "Container killed: memory limit exceeded (restart #1)",
    severity: "ERROR",
    metadata: { restartCount: 1, memoryLimit: "256Mi" },
  },
  // ERROR — ImagePullBackOff
  {
    id: "evt-00067",
    timestamp: "2026-06-26T09:03:30Z",
    source: "kubernetes",
    type: "WARNING",
    objectKind: "Pod",
    objectName: "auth-1",
    namespace: "payments",
    uid: "payments/Pod/auth-1-v2-0",
    parentId: "payments/ReplicaSet/auth-1-v2",
    reason: "ImagePullBackOff",
    message: 'Back-off pulling image "auth-1:v2": manifest not found',
    severity: "ERROR",
    metadata: { image: "auth-1:v2" },
  },
  // ERROR — CrashLoopBackOff
  {
    id: "evt-00068",
    timestamp: "2026-06-26T09:04:30Z",
    source: "kubernetes",
    type: "WARNING",
    objectKind: "Pod",
    objectName: "auth-1",
    namespace: "payments",
    uid: "payments/Pod/auth-1-v2-0",
    parentId: "payments/ReplicaSet/auth-1-v2",
    reason: "CrashLoopBackOff",
    message: "Back-off restarting failed container",
    severity: "ERROR",
    metadata: { restartCount: 7 },
  },
  // ERROR — NodeNotReady
  {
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
  },
  // ERROR — PVC ProvisioningFailed
  {
    id: "evt-00081",
    timestamp: "2026-06-26T08:51:30Z",
    source: "kubernetes",
    type: "WARNING",
    objectKind: "PVC",
    objectName: "web-1-data",
    namespace: "payments",
    uid: "payments/PVC/web-1-data",
    parentId: null,
    reason: "ProvisioningFailed",
    message: 'waiting for a volume to be created (storageclass "fast" has no provisioner)',
    severity: "ERROR",
    metadata: { storageClass: "fast" },
  },
  // WARN — ConfigMap deleted
  {
    id: "evt-00050",
    timestamp: "2026-06-26T09:40:00Z",
    source: "kubernetes",
    type: "WARNING",
    objectKind: "ConfigMap",
    objectName: "api-config",
    namespace: "prod",
    uid: "prod/ConfigMap/api-config",
    parentId: null,
    reason: "Deleted",
    message: "ConfigMap api-config deleted",
    severity: "WARN",
    metadata: {},
  },
];

/**
 * Static fixture for the `EventsQuery` SDL operation.
 * TypeScript validates this against `EventsQueryQuery` at compile time.
 */
export const eventsFixture: EventsQueryQuery = { events };

/** Convenience export: the event array only (for tests that iterate items). */
export const fixtureEvents = events;
