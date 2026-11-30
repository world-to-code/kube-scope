/**
 * Vitest unit tests for the adapter factory / single-switch mechanism.
 *
 * Verifies:
 *   1. Explicit mode argument → correct adapter class returned (class identity)
 *   2. VITE_ADAPTER_MODE env var → correct adapter class returned (env-var path)
 *   3. No arg + no env var    → defaults to MockAdapter
 *   4. Explicit arg overrides env var
 *   5. MockAdapter satisfies the full IKubeScopeAdapter contract at runtime
 *   6. LiveTransportStub throws descriptive errors for every method call
 *
 * Run in isolation:
 *   vitest run src/lib/adapter-factory.test.ts
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import {
  createAdapter,
  MockAdapter,
  LiveTransportStub,
  ADAPTER_ENV_VAR,
  type IKubeScopeAdapter,
} from "@/lib/adapter-factory";

// ── 1. Explicit mode argument ─────────────────────────────────────────────────

describe("createAdapter() — explicit mode argument", () => {
  it("returns a MockAdapter instance when mode is 'demo-mock'", () => {
    const a = createAdapter("demo-mock");
    expect(a).toBeInstanceOf(MockAdapter);
  });

  it("returns a LiveTransportStub instance when mode is 'graphql-live'", () => {
    const a = createAdapter("graphql-live");
    expect(a).toBeInstanceOf(LiveTransportStub);
  });

  it("MockAdapter.mode property equals 'demo-mock'", () => {
    const a = createAdapter("demo-mock");
    expect(a.mode).toBe("demo-mock");
  });

  it("LiveTransportStub.mode property equals 'graphql-live'", () => {
    const a = createAdapter("graphql-live");
    expect(a.mode).toBe("graphql-live");
  });

  it("successive calls with the same mode return distinct instances", () => {
    const a1 = createAdapter("demo-mock");
    const a2 = createAdapter("demo-mock");
    // factory creates fresh instances — not the same object reference
    expect(a1).not.toBe(a2);
    // but they have the same class
    expect(a1).toBeInstanceOf(MockAdapter);
    expect(a2).toBeInstanceOf(MockAdapter);
  });
});

// ── 2. Env-var control (VITE_ADAPTER_MODE) ───────────────────────────────────

describe(`createAdapter() — env var ${ADAPTER_ENV_VAR}`, () => {
  afterEach(() => {
    // Restore env vars after every test so stubs don't leak between tests.
    vi.unstubAllEnvs();
  });

  it("returns MockAdapter when env var is set to 'demo-mock'", () => {
    vi.stubEnv(ADAPTER_ENV_VAR, "demo-mock");
    const a = createAdapter();
    expect(a).toBeInstanceOf(MockAdapter);
  });

  it("returns LiveTransportStub when env var is set to 'graphql-live'", () => {
    vi.stubEnv(ADAPTER_ENV_VAR, "graphql-live");
    const a = createAdapter();
    expect(a).toBeInstanceOf(LiveTransportStub);
  });

  it("mode property reflects the env var value ('demo-mock')", () => {
    vi.stubEnv(ADAPTER_ENV_VAR, "demo-mock");
    expect(createAdapter().mode).toBe("demo-mock");
  });

  it("mode property reflects the env var value ('graphql-live')", () => {
    vi.stubEnv(ADAPTER_ENV_VAR, "graphql-live");
    expect(createAdapter().mode).toBe("graphql-live");
  });

  it("defaults to MockAdapter when env var is absent", () => {
    // Ensure no stubs are active — rely on the absence of the env var.
    vi.unstubAllEnvs();
    const a = createAdapter();
    expect(a).toBeInstanceOf(MockAdapter);
    expect(a.mode).toBe("demo-mock");
  });
});

// ── 3. Explicit mode overrides env var ───────────────────────────────────────

describe("createAdapter() — explicit mode overrides env var", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns MockAdapter when explicit mode='demo-mock' even if env var='graphql-live'", () => {
    vi.stubEnv(ADAPTER_ENV_VAR, "graphql-live");
    const a = createAdapter("demo-mock");
    expect(a).toBeInstanceOf(MockAdapter);
  });

  it("returns LiveTransportStub when explicit mode='graphql-live' even if env var='demo-mock'", () => {
    vi.stubEnv(ADAPTER_ENV_VAR, "demo-mock");
    const a = createAdapter("graphql-live");
    expect(a).toBeInstanceOf(LiveTransportStub);
  });
});

// ── 4. MockAdapter — IKubeScopeAdapter contract ───────────────────────────────

describe("MockAdapter — IKubeScopeAdapter contract", () => {
  // Use a locally constructed instance (not the module singleton) so tests are
  // independent of any env state set at module load time.
  const mock: IKubeScopeAdapter = new MockAdapter();

  it("queryEvents() returns a non-empty array of events", () => {
    const events = mock.queryEvents();
    expect(Array.isArray(events)).toBe(true);
    expect(events.length).toBeGreaterThan(0);
  });

  it("queryEvents() events have required fields (id, timestamp, severity)", () => {
    const events = mock.queryEvents();
    for (const e of events) {
      expect(typeof e.id).toBe("string");
      expect(typeof e.timestamp).toBe("string");
      expect(["INFO", "WARN", "ERROR"]).toContain(e.severity);
    }
  });

  it("queryEvents({ severities: ['ERROR'] }) returns only ERROR events", () => {
    const errors = mock.queryEvents({ severities: ["ERROR"] });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((e) => e.severity === "ERROR")).toBe(true);
  });

  it("queryEvents({ severities: ['WARN'] }) returns only WARN events", () => {
    const warns = mock.queryEvents({ severities: ["WARN"] });
    expect(warns.length).toBeGreaterThan(0);
    expect(warns.every((e) => e.severity === "WARN")).toBe(true);
  });

  it("queryGraph() returns graph with nodes and edges arrays", () => {
    const graph = mock.queryGraph();
    expect(Array.isArray(graph.nodes)).toBe(true);
    expect(Array.isArray(graph.edges)).toBe(true);
    expect(graph.nodes.length).toBeGreaterThan(0);
  });

  it("queryGraph(namespace) filters nodes to the requested namespace", () => {
    const graph = mock.queryGraph("prod");
    const nonProdNodes = graph.nodes.filter(
      (n) => n.namespace !== "prod" && n.namespace !== "cluster",
    );
    // Nodes can span "cluster" (Node resources are cluster-scoped) — only
    // non-cluster, non-prod nodes should be absent.
    const pureNonProd = graph.nodes.filter(
      (n) => n.namespace !== "prod" && n.namespace !== "cluster",
    );
    expect(pureNonProd.length).toBe(0);
  });

  it("querySnapshots() returns a SnapshotSeries with frames array", () => {
    const ss = mock.querySnapshots();
    expect(ss).toHaveProperty("window");
    expect(ss).toHaveProperty("frameMinutes");
    expect(Array.isArray(ss.frames)).toBe(true);
    expect(ss.frames.length).toBeGreaterThan(0);
  });

  it("queryIncidents() returns a non-empty array of incidents", () => {
    const incidents = mock.queryIncidents();
    expect(Array.isArray(incidents)).toBe(true);
    expect(incidents.length).toBeGreaterThan(0);
  });

  it("queryIncidents({ openOnly: true }) returns only open (unresolved) incidents", () => {
    const open = mock.queryIncidents({ openOnly: true });
    expect(open.length).toBeGreaterThan(0);
    expect(open.every((i) => i.resolvedAt === null)).toBe(true);
  });

  it("queryIncidents({ severities: ['ERROR'] }) returns only ERROR incidents", () => {
    const errors = mock.queryIncidents({ severities: ["ERROR"] });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((i) => i.severity === "ERROR")).toBe(true);
  });

  it("queryNamespaces() returns a non-empty array of namespace summaries", () => {
    const namespaces = mock.queryNamespaces();
    expect(Array.isArray(namespaces)).toBe(true);
    expect(namespaces.length).toBeGreaterThan(0);
    for (const ns of namespaces) {
      expect(typeof ns.namespace).toBe("string");
      expect(typeof ns.resources).toBe("number");
    }
  });

  it("queryState(at) returns ClusterState with at, graph, activeIncidents", () => {
    const state = mock.queryState("2026-06-26T09:00:00Z");
    expect(typeof state.at).toBe("string");
    expect(state.graph).toBeDefined();
    expect(Array.isArray(state.activeIncidents)).toBe(true);
  });

  it("queryState(at) activeIncidents only includes incidents active at that time", () => {
    const at = "2026-06-26T09:00:00Z";
    const atMs = new Date(at).getTime();
    const state = mock.queryState(at);
    for (const incident of state.activeIncidents) {
      const started = new Date(incident.startsAt).getTime() <= atMs;
      const notResolved = !incident.resolvedAt || new Date(incident.resolvedAt).getTime() > atMs;
      expect(started).toBe(true);
      expect(notResolved).toBe(true);
    }
  });
});

// ── 5. LiveTransportStub — throws on all method calls ────────────────────────

describe("LiveTransportStub — throws descriptive errors", () => {
  const stub: IKubeScopeAdapter = new LiveTransportStub();

  it("queryEvents() throws an Error mentioning LiveTransportStub", () => {
    expect(() => stub.queryEvents()).toThrow(/LiveTransportStub/);
  });

  it("queryGraph() throws an Error mentioning LiveTransportStub", () => {
    expect(() => stub.queryGraph()).toThrow(/LiveTransportStub/);
  });

  it("querySnapshots() throws an Error mentioning LiveTransportStub", () => {
    expect(() => stub.querySnapshots()).toThrow(/LiveTransportStub/);
  });

  it("queryIncidents() throws an Error mentioning LiveTransportStub", () => {
    expect(() => stub.queryIncidents()).toThrow(/LiveTransportStub/);
  });

  it("queryNamespaces() throws an Error mentioning LiveTransportStub", () => {
    expect(() => stub.queryNamespaces()).toThrow(/LiveTransportStub/);
  });

  it("queryState() throws an Error mentioning LiveTransportStub", () => {
    expect(() => stub.queryState("2026-06-26T09:00:00Z")).toThrow(/LiveTransportStub/);
  });

  it("error messages mention the env var name so operators know how to fix it", () => {
    try {
      stub.queryEvents();
    } catch (err) {
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain(ADAPTER_ENV_VAR);
    }
  });
});

// ── 6. Class identity — verify instanceof checks are reliable ─────────────────

describe("adapter class identity checks", () => {
  it("MockAdapter instance is not a LiveTransportStub", () => {
    expect(createAdapter("demo-mock")).not.toBeInstanceOf(LiveTransportStub);
  });

  it("LiveTransportStub instance is not a MockAdapter", () => {
    expect(createAdapter("graphql-live")).not.toBeInstanceOf(MockAdapter);
  });

  it("both adapter classes implement IKubeScopeAdapter contract structurally", () => {
    const methodNames: (keyof IKubeScopeAdapter)[] = [
      "mode",
      "queryEvents",
      "queryGraph",
      "querySnapshots",
      "queryIncidents",
      "queryNamespaces",
      "queryState",
    ];

    const mock = createAdapter("demo-mock");
    const live = createAdapter("graphql-live");

    for (const method of methodNames) {
      expect(mock[method]).toBeDefined();
      expect(live[method]).toBeDefined();
    }
  });
});
