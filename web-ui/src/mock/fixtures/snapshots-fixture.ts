/**
 * SnapshotsQuery static fixture — typed against the generated GraphQL operation type.
 *
 * Provides a compact 3-frame snapshot series covering:
 *   Frame 0 — all healthy baseline
 *   Frame 1 — OOM + scheduling errors emerging (error phase)
 *   Frame 2 — node-5 NotReady, cascade peak
 *
 * IMPORTANT: The raw `snapshots.json` stores `nodes` as `Record<id, status>`.
 * The GraphQL SDL (and the generated type `FrameFieldsFragment`) requires
 * `nodes: Array<{ resourceId: string; status: ResourceStatus }>`.
 * This fixture uses the correct array format.
 *
 * Shape contract: `SnapshotsQueryQuery = { snapshots: { frameMinutes, window, frames } }`
 */
import type {
  SnapshotsQueryQuery,
  FrameFieldsFragment,
  FrameNodeStatusFieldsFragment,
} from "@/graphql/generated/graphql";

// Frame 0 — 08:30, all healthy
const frame0Nodes: FrameNodeStatusFieldsFragment[] = [
  { resourceId: "node-1", status: "healthy" },
  { resourceId: "node-2", status: "healthy" },
  { resourceId: "node-3", status: "healthy" },
  { resourceId: "node-4", status: "healthy" },
  { resourceId: "node-5", status: "healthy" },
  { resourceId: "payments/Pod/cart-1-2", status: "healthy" },
  { resourceId: "payments/Deployment/cart-1", status: "healthy" },
  { resourceId: "payments/Pod/sync-scaleup", status: "healthy" },
  { resourceId: "payments/Deployment/sync", status: "healthy" },
];

const frame0: FrameFieldsFragment = {
  at: "2026-06-26T08:30:00Z",
  label: "0 error / 0 degraded resources",
  overallStatus: "healthy",
  errorCount: 0,
  degradedCount: 0,
  nodes: frame0Nodes,
};

// Frame 1 — 08:50, first OOM + scheduling warnings
const frame1Nodes: FrameNodeStatusFieldsFragment[] = [
  { resourceId: "node-1", status: "healthy" },
  { resourceId: "node-5", status: "degraded" },
  { resourceId: "payments/Pod/cart-1-2", status: "error" },
  { resourceId: "payments/Deployment/cart-1", status: "degraded" },
  { resourceId: "payments/Pod/api-1-0", status: "error" },
  { resourceId: "payments/Deployment/api-1", status: "degraded" },
  { resourceId: "payments/Pod/sync-scaleup", status: "pending" },
  { resourceId: "payments/Deployment/sync", status: "degraded" },
  { resourceId: "staging/Pod/reporting-0", status: "error" },
  { resourceId: "staging/Deployment/reporting", status: "degraded" },
];

const frame1: FrameFieldsFragment = {
  at: "2026-06-26T08:50:00Z",
  label: "2 error / 5 degraded resources",
  overallStatus: "error",
  errorCount: 2,
  degradedCount: 5,
  nodes: frame1Nodes,
};

// Frame 2 — 09:20, node-5 NotReady, cascade peak
const frame2Nodes: FrameNodeStatusFieldsFragment[] = [
  { resourceId: "node-1", status: "degraded" },
  { resourceId: "node-5", status: "error" },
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
  { resourceId: "staging/Deployment/billing", status: "error" },
  { resourceId: "monitoring/Deployment/reporting-1", status: "degraded" },
  { resourceId: "monitoring/Deployment/scheduler-1", status: "degraded" },
];

const frame2: FrameFieldsFragment = {
  at: "2026-06-26T09:20:00Z",
  label: "8 error / 12 degraded resources",
  overallStatus: "error",
  errorCount: 8,
  degradedCount: 12,
  nodes: frame2Nodes,
};

const frames: FrameFieldsFragment[] = [frame0, frame1, frame2];

/**
 * Static fixture for the `SnapshotsQuery` SDL operation.
 * TypeScript validates this against `SnapshotsQueryQuery` at compile time.
 * Note: `nodes` is an Array<FrameNodeStatusFieldsFragment> — NOT a Record.
 */
export const snapshotsFixture: SnapshotsQueryQuery = {
  snapshots: {
    window: {
      from: "2026-06-26T08:30:00Z",
      to: "2026-06-26T10:00:00Z",
    },
    frameMinutes: 10,
    frames,
  },
};

/** Convenience exports for targeted test assertions. */
export const fixtureFrames = frames;
export const fixtureWindow = snapshotsFixture.snapshots.window;
