/**
 * Vitest tests for the NamespacesQuery static fixture.
 *
 * Assertions verify that the fixture data satisfies the `NamespacesQueryQuery`
 * contract — every NamespaceSummaryFieldsFragment has the required fields with
 * correct types, valid enum values, and meaningful count consistency.
 */
import { describe, it, expect } from "vitest";
import { namespacesFixture, fixtureNamespaces } from "./namespaces-fixture";
import type {
  NamespacesQueryQuery,
  NamespaceSummaryFieldsFragment,
} from "@/graphql/generated/graphql";

const VALID_RESOURCE_STATUSES: NamespaceSummaryFieldsFragment["status"][] = [
  "healthy",
  "degraded",
  "error",
  "pending",
  "terminating",
  "gone",
];

const EXPECTED_NAMESPACES = ["prod", "staging", "payments", "data", "monitoring"];

describe("NamespacesQuery fixture — shape conformance", () => {
  it("has the correct top-level shape { namespaces: [...] }", () => {
    expect(namespacesFixture).toHaveProperty("namespaces");
    expect(Array.isArray(namespacesFixture.namespaces)).toBe(true);
  });

  it("contains at least one namespace", () => {
    expect(namespacesFixture.namespaces.length).toBeGreaterThan(0);
  });

  it("is structurally assignable to NamespacesQueryQuery (type-level check via runtime shape)", () => {
    const result: NamespacesQueryQuery = namespacesFixture;
    expect(result.namespaces).toBeDefined();
  });

  describe("each namespace summary satisfies NamespaceSummaryFieldsFragment", () => {
    it("has namespace as a non-empty string", () => {
      for (const ns of fixtureNamespaces) {
        expect(typeof ns.namespace).toBe("string");
        expect(ns.namespace.length).toBeGreaterThan(0);
      }
    });

    it("has resources, incidents, openIncidents as non-negative integers", () => {
      for (const ns of fixtureNamespaces) {
        expect(typeof ns.resources).toBe("number");
        expect(Number.isInteger(ns.resources)).toBe(true);
        expect(ns.resources).toBeGreaterThanOrEqual(0);

        expect(typeof ns.incidents).toBe("number");
        expect(Number.isInteger(ns.incidents)).toBe(true);
        expect(ns.incidents).toBeGreaterThanOrEqual(0);

        expect(typeof ns.openIncidents).toBe("number");
        expect(Number.isInteger(ns.openIncidents)).toBe(true);
        expect(ns.openIncidents).toBeGreaterThanOrEqual(0);
      }
    });

    it("has a valid status enum value", () => {
      for (const ns of fixtureNamespaces) {
        expect(VALID_RESOURCE_STATUSES).toContain(ns.status);
      }
    });

    it("openIncidents <= incidents for every namespace", () => {
      for (const ns of fixtureNamespaces) {
        expect(ns.openIncidents).toBeLessThanOrEqual(ns.incidents);
      }
    });
  });

  it("all namespace names are unique", () => {
    const names = fixtureNamespaces.map((n) => n.namespace);
    expect(new Set(names).size).toBe(names.length);
  });

  it("includes all expected namespaces from the mock dataset", () => {
    const names = new Set(fixtureNamespaces.map((n) => n.namespace));
    for (const expected of EXPECTED_NAMESPACES) {
      expect(names.has(expected)).toBe(true);
    }
  });

  it("covers multiple status values (healthy and error at minimum)", () => {
    const statuses = new Set(fixtureNamespaces.map((n) => n.status));
    expect(statuses.has("healthy")).toBe(true);
    expect(statuses.has("error")).toBe(true);
  });

  it("the 'data' namespace is healthy with zero incidents", () => {
    const dataNs = fixtureNamespaces.find((n) => n.namespace === "data");
    expect(dataNs).toBeDefined();
    expect(dataNs?.status).toBe("healthy");
    expect(dataNs?.openIncidents).toBe(0);
  });

  it("the 'payments' namespace is in error status with the most incidents", () => {
    const payments = fixtureNamespaces.find((n) => n.namespace === "payments");
    expect(payments).toBeDefined();
    expect(payments?.status).toBe("error");
    const maxIncidents = Math.max(...fixtureNamespaces.map((n) => n.incidents));
    expect(payments?.incidents).toBe(maxIncidents);
  });
});
