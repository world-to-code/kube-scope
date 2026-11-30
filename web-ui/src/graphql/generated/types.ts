/**
 * Re-exports from schema-types.ts (full SDL domain types) and graphql.ts (operation/fragment types).
 * @deprecated Import directly from `./schema-types` or `./graphql` as appropriate.
 */
export * from "./schema-types";
export type {
  KubeEventFieldsFragment,
  GraphNodeFieldsFragment,
  GraphEdgeFieldsFragment,
  ResourceGraphFieldsFragment,
  FrameNodeStatusFieldsFragment,
  FrameFieldsFragment,
  IncidentFieldsFragment,
  NamespaceSummaryFieldsFragment,
  EventsQueryQueryVariables,
  EventsQueryQuery,
  GraphQueryQueryVariables,
  GraphQueryQuery,
  SnapshotsQueryQueryVariables,
  SnapshotsQueryQuery,
  IncidentsQueryQueryVariables,
  IncidentsQueryQuery,
  NamespacesQueryQueryVariables,
  NamespacesQueryQuery,
  StateQueryQueryVariables,
  StateQueryQuery,
  ClusterStreamSubscriptionSubscriptionVariables,
  ClusterStreamSubscriptionSubscription,
} from "./graphql";
