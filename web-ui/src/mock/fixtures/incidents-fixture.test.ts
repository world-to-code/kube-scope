/**
 * Vitest tests for the IncidentsQuery static fixture.
 *
 * Assertions verify that the fixture data satisfies the `IncidentsQueryQuery`
 * contract — every IncidentFieldsFragment has the required fields with correct
 * types, valid enum values, and that both open and resolved incidents are present.
 */
import { describe, it, expect } from "vitest";
import { incidentsFixture, fixtureIncidents } from "./incidents-fixture";
import type { IncidentsQueryQuery, IncidentFieldsFragment } from "@/graphql/generated/graphql";

const VALID_SEVERITIES: IncidentFieldsFragment["severity"][] = ["ERROR", "WARN", "INFO"];

describe("IncidentsQuery fixture — shape conformance", () => {
  it("has the correct top-level shape { incidents: [...] }", () => {
    expect(incidentsFixture).toHaveProperty("incidents");
    expect(Array.isArray(incidentsFixture.incidents)).toBe(true);
  });

  it("contains at least one incident", () => {
    expect(incidentsFixture.incidents.length).toBeGreaterThan(0);
  });

  it("is structurally assignable to IncidentsQueryQuery (type-level check via runtime shape)", () => {
    const result: IncidentsQueryQuery = incidentsFixture;
    expect(result.incidents).toBeDefined();
  });

  describe("each incident satisfies IncidentFieldsFragment", () => {
    it("has all required string fields", () => {
      for (const inc of fixtureIncidents) {
        expect(typeof inc.id).toBe("string");
        expect(inc.id.length).toBeGreaterThan(0);
        expect(typeof inc.namespace).toBe("string");
        expect(typeof inc.app).toBe("string");
        expect(typeof inc.type).toBe("string");
        expect(typeof inc.rootResource).toBe("string");
        expect(typeof inc.summary).toBe("string");
        expect(inc.summary.length).toBeGreaterThan(0);
      }
    });

    it("has valid severity enum value", () => {
      for (const inc of fixtureIncidents) {
        expect(VALID_SEVERITIES).toContain(inc.severity);
      }
    });

    it("has startsAt as ISO-8601 UTC string", () => {
      for (const inc of fixtureIncidents) {
        expect(typeof inc.startsAt).toBe("string");
        expect(inc.startsAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      }
    });

    it("has resolvedAt as ISO-8601 UTC string or null (never undefined)", () => {
      for (const inc of fixtureIncidents) {
        expect("resolvedAt" in inc).toBe(true);
        if (inc.resolvedAt !== null) {
          expect(typeof inc.resolvedAt).toBe("string");
          expect(inc.resolvedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
        }
      }
    });
  });

  it("covers both ERROR and WARN severity levels", () => {
    const severities = new Set(fixtureIncidents.map((i) => i.severity));
    expect(severities.has("ERROR")).toBe(true);
    expect(severities.has("WARN")).toBe(true);
  });

  it("has at least one open incident (resolvedAt = null)", () => {
    const openIncidents = fixtureIncidents.filter((i) => i.resolvedAt === null);
    expect(openIncidents.length).toBeGreaterThan(0);
  });

  it("has at least one resolved incident (resolvedAt is a timestamp)", () => {
    const resolved = fixtureIncidents.filter((i) => i.resolvedAt !== null);
    expect(resolved.length).toBeGreaterThan(0);
  });

  it("resolved incidents have resolvedAt after startsAt", () => {
    const resolved = fixtureIncidents.filter((i) => i.resolvedAt !== null);
    for (const inc of resolved) {
      const startMs = new Date(inc.startsAt).getTime();
      const resolvedMs = new Date(inc.resolvedAt!).getTime();
      expect(resolvedMs).toBeGreaterThan(startMs);
    }
  });

  it("all incident ids are unique", () => {
    const ids = fixtureIncidents.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("covers multiple incident types (OOMKilled, FailedScheduling, etc.)", () => {
    const types = new Set(fixtureIncidents.map((i) => i.type));
    expect(types.size).toBeGreaterThan(2);
  });

  it("covers multiple namespaces", () => {
    const namespaces = new Set(fixtureIncidents.map((i) => i.namespace));
    expect(namespaces.size).toBeGreaterThan(1);
  });

  it("includes the NodeNotReady cluster-scoped incident (namespace = 'cluster')", () => {
    const clusterInc = fixtureIncidents.find((i) => i.namespace === "cluster");
    expect(clusterInc).toBeDefined();
    expect(clusterInc?.type).toBe("NodeNotReady");
  });
});
