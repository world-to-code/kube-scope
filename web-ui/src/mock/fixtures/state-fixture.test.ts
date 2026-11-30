/**
 * Vitest tests for the StateQuery static fixture.
 *
 * Assertions verify that the fixture data satisfies the `StateQueryQuery`
 * contract — the `state` object with its `at`, `frame`, `graph`, and
 * `activeIncidents` sub-fields all match the expected GraphQL shapes.
 */
import { describe, it, expect } from "vitest";
import {
  stateFixture,
  fixtureStateFrame,
  fixtureActiveIncidents,
  FIXTURE_STATE_AT,
} from "./state-fixture";
import type { StateQueryQuery, FrameNodeStatusFieldsFragment } from "@/graphql/generated/graphql";

const VALID_RESOURCE_STATUSES: FrameNodeStatusFieldsFragment["status"][] = [
  "healthy",
  "degraded",
  "error",
  "pending",
  "terminating",
  "gone",
];

const VALID_SEVERITIES = ["ERROR", "WARN", "INFO"] as const;

describe("StateQuery fixture — shape conformance", () => {
  it("has the correct top-level shape { state: { at, frame, graph, activeIncidents } }", () => {
    expect(stateFixture).toHaveProperty("state");
    const { state } = stateFixture;
    expect(state).toHaveProperty("at");
    expect(state).toHaveProperty("frame");
    expect(state).toHaveProperty("graph");
    expect(state).toHaveProperty("activeIncidents");
  });

  it("is structurally assignable to StateQueryQuery (type-level check via runtime shape)", () => {
    const result: StateQueryQuery = stateFixture;
    expect(result.state).toBeDefined();
  });

  describe("state.at", () => {
    it("matches the FIXTURE_STATE_AT constant", () => {
      expect(stateFixture.state.at).toBe(FIXTURE_STATE_AT);
    });

    it("is a valid ISO-8601 UTC timestamp", () => {
      expect(stateFixture.state.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    });
  });

  describe("state.frame", () => {
    it("is not null (the fixture is pinned to a frame boundary)", () => {
      expect(stateFixture.state.frame).not.toBeNull();
    });

    it("has the correct scalar fields", () => {
      const frame = fixtureStateFrame;
      expect(typeof frame.at).toBe("string");
      expect(typeof frame.label).toBe("string");
      expect(typeof frame.errorCount).toBe("number");
      expect(typeof frame.degradedCount).toBe("number");
      expect(frame.errorCount).toBeGreaterThan(0);
    });

    it("has overallStatus 'error' at the cascade peak", () => {
      expect(fixtureStateFrame.overallStatus).toBe("error");
    });

    it("frame.nodes is an ARRAY of { resourceId, status } — not a Record", () => {
      expect(Array.isArray(fixtureStateFrame.nodes)).toBe(true);
      for (const n of fixtureStateFrame.nodes) {
        expect(typeof n.resourceId).toBe("string");
        expect(VALID_RESOURCE_STATUSES).toContain(n.status);
      }
    });

    it("frame.at matches or precedes state.at", () => {
      const frameMs = new Date(fixtureStateFrame.at).getTime();
      const stateMs = new Date(FIXTURE_STATE_AT).getTime();
      expect(frameMs).toBeLessThanOrEqual(stateMs);
    });
  });

  describe("state.graph", () => {
    it("has the correct ResourceGraphFieldsFragment shape", () => {
      const { graph } = stateFixture.state;
      expect(typeof graph.at).toBe("string");
      expect(Array.isArray(graph.namespaces)).toBe(true);
      expect(Array.isArray(graph.nodes)).toBe(true);
      expect(Array.isArray(graph.edges)).toBe(true);
    });

    it("has at least one node with status 'error'", () => {
      const errorNodes = stateFixture.state.graph.nodes.filter((n) => n.status === "error");
      expect(errorNodes.length).toBeGreaterThan(0);
    });

    it("has at least one edge", () => {
      expect(stateFixture.state.graph.edges.length).toBeGreaterThan(0);
    });

    it("graph.at matches the state.at timestamp", () => {
      expect(stateFixture.state.graph.at).toBe(FIXTURE_STATE_AT);
    });
  });

  describe("state.activeIncidents", () => {
    it("is an array", () => {
      expect(Array.isArray(stateFixture.state.activeIncidents)).toBe(true);
    });

    it("contains at least one active incident", () => {
      expect(fixtureActiveIncidents.length).toBeGreaterThan(0);
    });

    it("all active incidents started before state.at", () => {
      const stateMs = new Date(FIXTURE_STATE_AT).getTime();
      for (const inc of fixtureActiveIncidents) {
        expect(new Date(inc.startsAt).getTime()).toBeLessThan(stateMs);
      }
    });

    it("all active incidents are either open or resolved after state.at", () => {
      const stateMs = new Date(FIXTURE_STATE_AT).getTime();
      for (const inc of fixtureActiveIncidents) {
        if (inc.resolvedAt !== null) {
          expect(new Date(inc.resolvedAt).getTime()).toBeGreaterThan(stateMs);
        }
        // null resolvedAt means open — always active
      }
    });

    it("each active incident has a valid severity", () => {
      for (const inc of fixtureActiveIncidents) {
        expect(VALID_SEVERITIES).toContain(inc.severity);
      }
    });

    it("includes the NodeNotReady incident (most impactful at this timestamp)", () => {
      const nodeNotReady = fixtureActiveIncidents.find((i) => i.type === "NodeNotReady");
      expect(nodeNotReady).toBeDefined();
    });

    it("resolvedAt is string | null — never undefined", () => {
      for (const inc of fixtureActiveIncidents) {
        expect("resolvedAt" in inc).toBe(true);
        expect(inc.resolvedAt === null || typeof inc.resolvedAt === "string").toBe(true);
      }
    });
  });
});
