/**
 * Vitest tests for the ClusterStreamSubscription static fixture.
 *
 * The subscription returns a discriminated union `StreamEvent` with three variants.
 * Tests verify that:
 *   1. Each exported fixture is structurally assignable to `ClusterStreamSubscriptionSubscription`
 *   2. The `__typename` discriminant is correct for each variant
 *   3. The payload shape matches the corresponding fragment type
 */
import { describe, it, expect } from "vitest";
import {
  clusterStreamKubeEventFixture,
  clusterStreamIncidentFixture,
  clusterStreamIncidentResolvedFixture,
  clusterStreamFrameFixture,
  allClusterStreamFixtures,
} from "./cluster-stream-fixture";
import type { ClusterStreamSubscriptionSubscription } from "@/graphql/generated/graphql";

const VALID_SEVERITIES = ["ERROR", "WARN", "INFO"] as const;
const VALID_RESOURCE_STATUSES = [
  "healthy",
  "degraded",
  "error",
  "pending",
  "terminating",
  "gone",
] as const;

describe("ClusterStreamSubscription fixture — shape conformance", () => {
  it("exports 4 fixture variants (KubeEvent, Incident new, Incident resolved, Frame)", () => {
    expect(allClusterStreamFixtures).toHaveLength(4);
  });

  it("every fixture has the top-level shape { clusterStream: { __typename, ... } }", () => {
    for (const fixture of allClusterStreamFixtures) {
      expect(fixture).toHaveProperty("clusterStream");
      expect(fixture.clusterStream).toHaveProperty("__typename");
    }
  });

  it("every fixture is structurally assignable to ClusterStreamSubscriptionSubscription", () => {
    for (const fixture of allClusterStreamFixtures) {
      const result: ClusterStreamSubscriptionSubscription = fixture;
      expect(result.clusterStream).toBeDefined();
    }
  });

  // ── KubeEventPayload ──────────────────────────────────────────────────────

  describe("KubeEventPayload variant", () => {
    it("has __typename 'KubeEventPayload'", () => {
      expect(clusterStreamKubeEventFixture.clusterStream.__typename).toBe("KubeEventPayload");
    });

    it("contains an `event` field with full KubeEventFieldsFragment shape", () => {
      const { clusterStream } = clusterStreamKubeEventFixture;
      if (clusterStream.__typename !== "KubeEventPayload") {
        throw new Error("Expected KubeEventPayload");
      }
      const { event } = clusterStream;
      expect(typeof event.id).toBe("string");
      expect(typeof event.timestamp).toBe("string");
      expect(typeof event.source).toBe("string");
      expect(typeof event.type).toBe("string");
      expect(typeof event.objectKind).toBe("string");
      expect(typeof event.objectName).toBe("string");
      expect(typeof event.namespace).toBe("string");
      expect(typeof event.uid).toBe("string");
      expect(event.parentId === null || typeof event.parentId === "string").toBe(true);
      expect(typeof event.reason).toBe("string");
      expect(typeof event.message).toBe("string");
      expect(VALID_SEVERITIES).toContain(event.severity);
      expect(typeof event.metadata).toBe("object");
    });

    it("event timestamp is a valid ISO-8601 UTC string", () => {
      const { clusterStream } = clusterStreamKubeEventFixture;
      if (clusterStream.__typename !== "KubeEventPayload") return;
      expect(clusterStream.event.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    });
  });

  // ── IncidentPayload (new) ─────────────────────────────────────────────────

  describe("IncidentPayload variant (isNew = true)", () => {
    it("has __typename 'IncidentPayload'", () => {
      expect(clusterStreamIncidentFixture.clusterStream.__typename).toBe("IncidentPayload");
    });

    it("has isNew = true", () => {
      const { clusterStream } = clusterStreamIncidentFixture;
      if (clusterStream.__typename !== "IncidentPayload") {
        throw new Error("Expected IncidentPayload");
      }
      expect(clusterStream.isNew).toBe(true);
    });

    it("contains an `incident` field with full IncidentFieldsFragment shape", () => {
      const { clusterStream } = clusterStreamIncidentFixture;
      if (clusterStream.__typename !== "IncidentPayload") return;
      const { incident } = clusterStream;
      expect(typeof incident.id).toBe("string");
      expect(typeof incident.namespace).toBe("string");
      expect(typeof incident.app).toBe("string");
      expect(typeof incident.type).toBe("string");
      expect(VALID_SEVERITIES).toContain(incident.severity);
      expect(typeof incident.rootResource).toBe("string");
      expect(typeof incident.startsAt).toBe("string");
      expect(incident.resolvedAt === null || typeof incident.resolvedAt === "string").toBe(true);
      expect(typeof incident.summary).toBe("string");
    });
  });

  // ── IncidentPayload (resolved/updated) ───────────────────────────────────

  describe("IncidentPayload variant (isNew = false, resolvedAt set)", () => {
    it("has __typename 'IncidentPayload'", () => {
      expect(clusterStreamIncidentResolvedFixture.clusterStream.__typename).toBe("IncidentPayload");
    });

    it("has isNew = false", () => {
      const { clusterStream } = clusterStreamIncidentResolvedFixture;
      if (clusterStream.__typename !== "IncidentPayload") return;
      expect(clusterStream.isNew).toBe(false);
    });

    it("incident has a non-null resolvedAt", () => {
      const { clusterStream } = clusterStreamIncidentResolvedFixture;
      if (clusterStream.__typename !== "IncidentPayload") return;
      expect(clusterStream.incident.resolvedAt).not.toBeNull();
      expect(typeof clusterStream.incident.resolvedAt).toBe("string");
    });
  });

  // ── FramePayload ──────────────────────────────────────────────────────────

  describe("FramePayload variant", () => {
    it("has __typename 'FramePayload'", () => {
      expect(clusterStreamFrameFixture.clusterStream.__typename).toBe("FramePayload");
    });

    it("contains a `frame` field with full FrameFieldsFragment shape", () => {
      const { clusterStream } = clusterStreamFrameFixture;
      if (clusterStream.__typename !== "FramePayload") {
        throw new Error("Expected FramePayload");
      }
      const { frame } = clusterStream;
      expect(typeof frame.at).toBe("string");
      expect(frame.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      expect(typeof frame.label).toBe("string");
      expect(VALID_RESOURCE_STATUSES).toContain(frame.overallStatus);
      expect(typeof frame.errorCount).toBe("number");
      expect(typeof frame.degradedCount).toBe("number");
      expect(Array.isArray(frame.nodes)).toBe(true);
    });

    it("frame.nodes entries have { resourceId: string, status: ResourceStatus } shape", () => {
      const { clusterStream } = clusterStreamFrameFixture;
      if (clusterStream.__typename !== "FramePayload") return;
      for (const nodeStatus of clusterStream.frame.nodes) {
        expect(typeof nodeStatus.resourceId).toBe("string");
        expect(VALID_RESOURCE_STATUSES).toContain(nodeStatus.status);
      }
    });

    it("frame.errorCount is > 0 (this frame is from the cascade peak)", () => {
      const { clusterStream } = clusterStreamFrameFixture;
      if (clusterStream.__typename !== "FramePayload") return;
      expect(clusterStream.frame.errorCount).toBeGreaterThan(0);
    });
  });

  // ── Discriminant coverage ─────────────────────────────────────────────────

  it("all three discriminant values are represented across the exports", () => {
    const typeNames = new Set(allClusterStreamFixtures.map((f) => f.clusterStream.__typename));
    expect(typeNames.has("KubeEventPayload")).toBe(true);
    expect(typeNames.has("IncidentPayload")).toBe(true);
    expect(typeNames.has("FramePayload")).toBe(true);
  });
});
