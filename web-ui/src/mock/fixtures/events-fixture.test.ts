/**
 * Vitest tests for the EventsQuery static fixture.
 *
 * Assertions verify that the fixture data satisfies the `EventsQueryQuery`
 * contract at runtime — confirming that every KubeEventFieldsFragment has
 * the required fields with the correct types and valid enum values.
 */
import { describe, it, expect } from "vitest";
import { eventsFixture, fixtureEvents } from "./events-fixture";
import type { EventsQueryQuery, KubeEventFieldsFragment } from "@/graphql/generated/graphql";

// Valid enum sets from the SDL schema
const VALID_SEVERITIES: KubeEventFieldsFragment["severity"][] = ["ERROR", "WARN", "INFO"];
const VALID_OBJECT_KINDS: KubeEventFieldsFragment["objectKind"][] = [
  "ConfigMap",
  "CronJob",
  "DaemonSet",
  "Deployment",
  "Endpoints",
  "HorizontalPodAutoscaler",
  "Ingress",
  "Job",
  "Namespace",
  "NetworkPolicy",
  "Node",
  "PVC",
  "PersistentVolume",
  "Pod",
  "ReplicaSet",
  "Role",
  "RoleBinding",
  "Secret",
  "Service",
  "ServiceAccount",
  "StatefulSet",
  "StorageClass",
];

describe("EventsQuery fixture — shape conformance", () => {
  it("has the correct top-level shape { events: [...] }", () => {
    expect(eventsFixture).toHaveProperty("events");
    expect(Array.isArray(eventsFixture.events)).toBe(true);
  });

  it("contains at least one event", () => {
    expect(eventsFixture.events.length).toBeGreaterThan(0);
  });

  it("covers all three severity levels", () => {
    const severities = new Set(fixtureEvents.map((e) => e.severity));
    expect(severities.has("ERROR")).toBe(true);
    expect(severities.has("WARN")).toBe(true);
    expect(severities.has("INFO")).toBe(true);
  });

  it("is structurally assignable to EventsQueryQuery (type-level check via runtime shape)", () => {
    // This runtime guard mirrors the TypeScript structural check.
    const result: EventsQueryQuery = eventsFixture;
    expect(result.events).toBeDefined();
  });

  describe("each event satisfies KubeEventFieldsFragment", () => {
    it("has all required string fields", () => {
      for (const event of fixtureEvents) {
        expect(typeof event.id).toBe("string");
        expect(event.id.length).toBeGreaterThan(0);

        expect(typeof event.timestamp).toBe("string");
        // ISO-8601 UTC
        expect(event.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

        expect(typeof event.source).toBe("string");
        expect(typeof event.type).toBe("string");
        expect(typeof event.objectName).toBe("string");
        expect(typeof event.namespace).toBe("string");
        expect(typeof event.uid).toBe("string");
        expect(typeof event.reason).toBe("string");
        expect(typeof event.message).toBe("string");
      }
    });

    it("has a valid objectKind enum value", () => {
      for (const event of fixtureEvents) {
        expect(VALID_OBJECT_KINDS).toContain(event.objectKind);
      }
    });

    it("has a valid severity enum value", () => {
      for (const event of fixtureEvents) {
        expect(VALID_SEVERITIES).toContain(event.severity);
      }
    });

    it("has parentId as string or null (never undefined)", () => {
      for (const event of fixtureEvents) {
        // parentId must be present (not undefined) and either a string or null
        expect("parentId" in event).toBe(true);
        expect(event.parentId === null || typeof event.parentId === "string").toBe(true);
      }
    });

    it("has metadata as an object", () => {
      for (const event of fixtureEvents) {
        expect(typeof event.metadata).toBe("object");
        expect(event.metadata).not.toBeNull();
        expect(Array.isArray(event.metadata)).toBe(false);
      }
    });
  });

  it("includes at least one event with a non-null parentId (child resource)", () => {
    const withParent = fixtureEvents.filter((e) => e.parentId !== null);
    expect(withParent.length).toBeGreaterThan(0);
  });

  it("includes at least one event with parentId = null (root resource)", () => {
    const withoutParent = fixtureEvents.filter((e) => e.parentId === null);
    expect(withoutParent.length).toBeGreaterThan(0);
  });

  it("all event ids are unique", () => {
    const ids = fixtureEvents.map((e) => e.id);
    const unique = new Set(ids);
    expect(unique.size).toBe(ids.length);
  });
});
