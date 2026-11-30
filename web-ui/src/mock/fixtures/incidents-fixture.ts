/**
 * IncidentsQuery static fixture — typed against the generated GraphQL operation type.
 *
 * Provides a representative subset of incidents covering:
 *  - Open incidents (resolvedAt = null)
 *  - Resolved incidents (resolvedAt = timestamp)
 *  - Both severity levels (ERROR, WARN)
 *  - All incident types in the mock dataset
 *
 * Shape contract: `IncidentsQueryQuery = { incidents: Array<IncidentFieldsFragment> }`
 */
import type { IncidentsQueryQuery, IncidentFieldsFragment } from "@/graphql/generated/graphql";

const incidents: IncidentFieldsFragment[] = [
  // Open ERROR — OOMKilled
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
  // Open WARN — FailedScheduling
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
  // RESOLVED ERROR — OOMKilled (has resolvedAt)
  {
    id: "inc-012",
    namespace: "payments",
    app: "api-1",
    type: "OOMKilled",
    severity: "ERROR",
    rootResource: "payments/Pod/api-1-0",
    startsAt: "2026-06-26T08:49:30Z",
    resolvedAt: "2026-06-26T08:57:30Z",
    summary: "api-1: pod OOMKilled x4 (256Mi limit)",
  },
  // Open ERROR — PVC unbound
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
  // Open ERROR — ImagePullBackOff → CrashLoopBackOff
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
  // Open ERROR — NodeNotReady (cluster-scoped)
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
  // Open WARN — readiness probe flapping
  {
    id: "inc-002",
    namespace: "prod",
    app: "web",
    type: "ReadinessFlapping",
    severity: "WARN",
    rootResource: "prod/Pod/web-0",
    startsAt: "2026-06-26T09:40:00Z",
    resolvedAt: null,
    summary: "web: readiness probe flapping (HTTP 500 /healthz) -> endpoints unstable",
  },
  // Open ERROR — ConfigMap deleted → CreateContainerConfigError
  {
    id: "inc-003",
    namespace: "prod",
    app: "api",
    type: "CreateContainerConfigError",
    severity: "ERROR",
    rootResource: "prod/ConfigMap/api-config",
    startsAt: "2026-06-26T09:40:00Z",
    resolvedAt: null,
    summary: "api: ConfigMap deleted -> CreateContainerConfigError",
  },
  // RESOLVED ERROR — OOMKilled, staging billing
  {
    id: "inc-013",
    namespace: "staging",
    app: "billing",
    type: "OOMKilled",
    severity: "ERROR",
    rootResource: "staging/Pod/billing-0",
    startsAt: "2026-06-26T08:56:00Z",
    resolvedAt: "2026-06-26T09:04:00Z",
    summary: "billing: pod OOMKilled x4 (256Mi limit)",
  },
  // Open WARN — FailedScheduling staging cache
  {
    id: "inc-001",
    namespace: "staging",
    app: "cache",
    type: "FailedScheduling",
    severity: "WARN",
    rootResource: "staging/Pod/cache-scaleup",
    startsAt: "2026-06-26T09:43:30Z",
    resolvedAt: null,
    summary: "cache: pod Pending — insufficient cluster cpu/memory (node-1 pressure)",
  },
];

/**
 * Static fixture for the `IncidentsQuery` SDL operation.
 * TypeScript validates this against `IncidentsQueryQuery` at compile time.
 */
export const incidentsFixture: IncidentsQueryQuery = { incidents };

/** Convenience export: the incidents array (for tests that iterate items). */
export const fixtureIncidents = incidents;
