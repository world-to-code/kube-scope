/**
 * KubeScope Adapter Factory — single-switch data-source mechanism
 * ================================================================
 * Provides a factory function that reads `VITE_ADAPTER_MODE` (or an explicit
 * override argument) and returns the appropriate adapter:
 *
 *   demo-mock   — default; zero-backend, wired to local mock fixture data
 *   graphql-live — future urql-backed transport (stub in this build)
 *
 * All adapters implement `IKubeScopeAdapter`, which mirrors every query field
 * in the GraphQL SDL schema and is typed against the generated schema types.
 *
 * Usage:
 *   import { createAdapter, adapter } from "@/lib/adapter-factory";
 *
 *   // Module-level singleton (reads env var once at load time):
 *   const data = adapter.queryIncidents({ openOnly: true });
 *
 *   // Explicit construction (useful in tests / DI):
 *   const mockAdapter = createAdapter("demo-mock");
 *   const liveStub    = createAdapter("graphql-live");
 */

import type {
  KubeEvent,
  ResourceGraph,
  SnapshotSeries,
  Incident,
  NamespaceSummary,
  ClusterState,
  EventsFilter,
  IncidentsFilter,
} from "@/graphql/generated/schema-types";

import {
  queryEvents as mockQueryEvents,
  queryGraph as mockQueryGraph,
  querySnapshots as mockQuerySnapshots,
  queryIncidents as mockQueryIncidents,
  queryNamespaces as mockQueryNamespaces,
  queryState as mockQueryState,
} from "@/lib/kubescope-adapter";

// ── Public types ─────────────────────────────────────────────────────────────

/** Which data-source backend the adapter uses. */
export type AdapterMode = "demo-mock" | "graphql-live";

/**
 * The name of the Vite env var that controls adapter selection.
 *
 * Set in `.env` or shell:
 *   VITE_ADAPTER_MODE=graphql-live   →  LiveTransportStub
 *   VITE_ADAPTER_MODE=demo-mock      →  MockAdapter (default)
 */
export const ADAPTER_ENV_VAR = "VITE_ADAPTER_MODE";

/**
 * Shared interface that every adapter must satisfy.
 * Mirrors the query fields defined in `src/graphql/schema.graphql`.
 */
export interface IKubeScopeAdapter {
  /** Identifies which data source this adapter uses. */
  readonly mode: AdapterMode;

  /**
   * Fetch runtime events, optionally filtered by namespace, uid, severity,
   * or time window.  Matches the `events` query in the SDL.
   */
  queryEvents(filter?: EventsFilter | null): KubeEvent[];

  /**
   * Fetch the resource relationship graph for the given namespace and
   * optional timestamp.  Matches the `graph` query in the SDL.
   */
  queryGraph(namespace?: string | null, at?: string | null): ResourceGraph;

  /**
   * Fetch the full snapshot series for the Time Travel bar.
   * Matches the `snapshots` query in the SDL.
   */
  querySnapshots(): SnapshotSeries;

  /**
   * Fetch incidents, optionally filtered by namespace, severity, or openOnly.
   * Matches the `incidents` query in the SDL.
   */
  queryIncidents(filter?: IncidentsFilter | null): Incident[];

  /**
   * Fetch per-namespace aggregate summary rows.
   * Matches the `namespaces` query in the SDL.
   */
  queryNamespaces(): NamespaceSummary[];

  /**
   * Fetch cluster state pinned to a specific timestamp for Time Travel.
   * Matches the `state` query in the SDL.
   */
  queryState(at: string): ClusterState;
}

// ── MockAdapter ───────────────────────────────────────────────────────────────

/**
 * Demo-mock adapter — satisfies the full `IKubeScopeAdapter` contract using
 * local fixture data from `src/mock/`.  Zero backend required.
 *
 * Delegates to the typed query functions in `kubescope-adapter.ts`, which
 * transform raw mock JSON into GraphQL-schema-typed objects at module load.
 */
export class MockAdapter implements IKubeScopeAdapter {
  readonly mode: AdapterMode = "demo-mock";

  queryEvents(filter?: EventsFilter | null): KubeEvent[] {
    return mockQueryEvents(filter);
  }

  queryGraph(namespace?: string | null, at?: string | null): ResourceGraph {
    return mockQueryGraph(namespace, at);
  }

  querySnapshots(): SnapshotSeries {
    return mockQuerySnapshots();
  }

  queryIncidents(filter?: IncidentsFilter | null): Incident[] {
    return mockQueryIncidents(filter);
  }

  queryNamespaces(): NamespaceSummary[] {
    return mockQueryNamespaces();
  }

  queryState(at: string): ClusterState {
    return mockQueryState(at);
  }
}

// ── LiveTransportStub ─────────────────────────────────────────────────────────

/**
 * Live transport stub — placeholder for the future urql-backed GraphQL client.
 *
 * Throws a descriptive `Error` for every method call in this build.  When the
 * `graphql-live` transport is implemented (urql + TypedDocumentNode), this
 * class will be replaced by a full urql client targeting the real backend.
 */
export class LiveTransportStub implements IKubeScopeAdapter {
  readonly mode: AdapterMode = "graphql-live";

  private _notImplemented(method: string): never {
    throw new Error(
      `LiveTransportStub.${method}: live GraphQL transport is not implemented ` +
        `in this build. Set ${ADAPTER_ENV_VAR}=demo-mock (or omit the env var) ` +
        `to use the mock adapter.`,
    );
  }

  queryEvents(_filter?: EventsFilter | null): KubeEvent[] {
    return this._notImplemented("queryEvents");
  }

  queryGraph(_namespace?: string | null, _at?: string | null): ResourceGraph {
    return this._notImplemented("queryGraph");
  }

  querySnapshots(): SnapshotSeries {
    return this._notImplemented("querySnapshots");
  }

  queryIncidents(_filter?: IncidentsFilter | null): Incident[] {
    return this._notImplemented("queryIncidents");
  }

  queryNamespaces(): NamespaceSummary[] {
    return this._notImplemented("queryNamespaces");
  }

  queryState(_at: string): ClusterState {
    return this._notImplemented("queryState");
  }
}

// ── Factory ───────────────────────────────────────────────────────────────────

/**
 * Factory function — resolves and returns the correct adapter.
 *
 * Resolution order (first match wins):
 *   1. Explicit `mode` argument
 *   2. `VITE_ADAPTER_MODE` environment variable
 *   3. Default: `"demo-mock"`
 *
 * @param mode - Optional explicit adapter mode; overrides the env var.
 *
 * @example
 * // Env-var-driven (typical production path):
 * //   VITE_ADAPTER_MODE=graphql-live npm run dev
 * const adapter = createAdapter();
 *
 * @example
 * // Explicit mode (useful in tests and dependency injection):
 * const mock = createAdapter("demo-mock");
 * const live = createAdapter("graphql-live");
 */
export function createAdapter(mode?: AdapterMode): IKubeScopeAdapter {
  // Read at call time (not at module load) so vi.stubEnv() affects this lookup.
  const envMode = import.meta.env.VITE_ADAPTER_MODE as AdapterMode | undefined;
  const resolved: AdapterMode = mode ?? envMode ?? "demo-mock";

  switch (resolved) {
    case "graphql-live":
      return new LiveTransportStub();
    case "demo-mock":
    default:
      return new MockAdapter();
  }
}

// ── Module-level singleton ────────────────────────────────────────────────────

/**
 * Module-level adapter singleton — created once when this module is first
 * imported.  Reads `VITE_ADAPTER_MODE` at that point.
 *
 * For code that needs to swap adapters at runtime (e.g. tests, Storybook),
 * call `createAdapter()` directly instead of importing this singleton.
 */
export const adapter: IKubeScopeAdapter = createAdapter();
