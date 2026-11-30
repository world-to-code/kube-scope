/**
 * NamespacesQuery static fixture — typed against the generated GraphQL operation type.
 *
 * Contains all 5 namespaces from the mock dataset with accurate resource and
 * incident counts matching the current incident scenario.
 *
 * Shape contract: `NamespacesQueryQuery = { namespaces: Array<NamespaceSummaryFieldsFragment> }`
 */
import type {
  NamespacesQueryQuery,
  NamespaceSummaryFieldsFragment,
} from "@/graphql/generated/graphql";

const namespaces: NamespaceSummaryFieldsFragment[] = [
  {
    namespace: "prod",
    resources: 69,
    incidents: 3,
    openIncidents: 3,
    status: "error",
  },
  {
    namespace: "staging",
    resources: 67,
    incidents: 3,
    openIncidents: 2,
    status: "error",
  },
  {
    namespace: "payments",
    resources: 78,
    incidents: 6,
    openIncidents: 5,
    status: "error",
  },
  {
    namespace: "data",
    resources: 70,
    incidents: 0,
    openIncidents: 0,
    status: "healthy",
  },
  {
    namespace: "monitoring",
    resources: 71,
    incidents: 2,
    openIncidents: 1,
    status: "degraded",
  },
];

/**
 * Static fixture for the `NamespacesQuery` SDL operation.
 * TypeScript validates this against `NamespacesQueryQuery` at compile time.
 */
export const namespacesFixture: NamespacesQueryQuery = { namespaces };

/** Convenience export: the namespaces array (for tests that iterate items). */
export const fixtureNamespaces = namespaces;
