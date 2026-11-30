/**
 * Vitest tests for the GraphQuery static fixture.
 *
 * Assertions verify that the fixture data satisfies the `GraphQueryQuery`
 * contract at runtime — confirming that ResourceGraphFieldsFragment,
 * GraphNodeFieldsFragment, and GraphEdgeFieldsFragment all have the
 * required fields with the correct types and valid enum values.
 */
import { describe, it, expect } from "vitest";
import { graphFixture, fixtureGraphNodes, fixtureGraphEdges } from "./graph-fixture";
import type {
  GraphQueryQuery,
  GraphNodeFieldsFragment,
  GraphEdgeFieldsFragment,
} from "@/graphql/generated/graphql";

const VALID_RESOURCE_STATUSES: GraphNodeFieldsFragment["status"][] = [
  "healthy",
  "degraded",
  "error",
  "pending",
  "terminating",
  "gone",
];

const VALID_OBJECT_KINDS: GraphNodeFieldsFragment["kind"][] = [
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

const VALID_EDGE_TYPES: GraphEdgeFieldsFragment["type"][] = [
  "binds",
  "exposes",
  "governs",
  "mounts",
  "owns",
  "routesTo",
  "runsOn",
  "scales",
  "selects",
  "uses",
];

describe("GraphQuery fixture — shape conformance", () => {
  it("has the correct top-level shape { graph: { at, namespaces, nodes, edges } }", () => {
    expect(graphFixture).toHaveProperty("graph");
    const { graph } = graphFixture;
    expect(typeof graph.at).toBe("string");
    expect(Array.isArray(graph.namespaces)).toBe(true);
    expect(Array.isArray(graph.nodes)).toBe(true);
    expect(Array.isArray(graph.edges)).toBe(true);
  });

  it("is structurally assignable to GraphQueryQuery (type-level check via runtime shape)", () => {
    const result: GraphQueryQuery = graphFixture;
    expect(result.graph).toBeDefined();
  });

  it("has a valid ISO-8601 `at` timestamp", () => {
    expect(graphFixture.graph.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("has at least one namespace", () => {
    expect(graphFixture.graph.namespaces.length).toBeGreaterThan(0);
    for (const ns of graphFixture.graph.namespaces) {
      expect(typeof ns).toBe("string");
    }
  });

  it("has at least one node", () => {
    expect(fixtureGraphNodes.length).toBeGreaterThan(0);
  });

  it("has at least one edge", () => {
    expect(fixtureGraphEdges.length).toBeGreaterThan(0);
  });

  describe("each node satisfies GraphNodeFieldsFragment", () => {
    it("has all required string fields", () => {
      for (const node of fixtureGraphNodes) {
        expect(typeof node.id).toBe("string");
        expect(node.id.length).toBeGreaterThan(0);
        expect(typeof node.name).toBe("string");
        expect(typeof node.namespace).toBe("string");
      }
    });

    it("has a valid kind enum value", () => {
      for (const node of fixtureGraphNodes) {
        expect(VALID_OBJECT_KINDS).toContain(node.kind);
      }
    });

    it("has a valid status enum value", () => {
      for (const node of fixtureGraphNodes) {
        expect(VALID_RESOURCE_STATUSES).toContain(node.status);
      }
    });

    it("has meta as Record<string,unknown> or null (never undefined)", () => {
      for (const node of fixtureGraphNodes) {
        expect("meta" in node).toBe(true);
        const metaOk =
          node.meta === null || (typeof node.meta === "object" && !Array.isArray(node.meta));
        expect(metaOk).toBe(true);
      }
    });

    it("has all node ids unique", () => {
      const ids = fixtureGraphNodes.map((n) => n.id);
      expect(new Set(ids).size).toBe(ids.length);
    });
  });

  describe("each edge satisfies GraphEdgeFieldsFragment", () => {
    it("has source and target as non-empty strings", () => {
      for (const edge of fixtureGraphEdges) {
        expect(typeof edge.source).toBe("string");
        expect(edge.source.length).toBeGreaterThan(0);
        expect(typeof edge.target).toBe("string");
        expect(edge.target.length).toBeGreaterThan(0);
      }
    });

    it("has a valid type enum value", () => {
      for (const edge of fixtureGraphEdges) {
        expect(VALID_EDGE_TYPES).toContain(edge.type);
      }
    });

    it("covers multiple edge types", () => {
      const edgeTypes = new Set(fixtureGraphEdges.map((e) => e.type));
      expect(edgeTypes.size).toBeGreaterThan(1);
    });

    it("edge sources and targets reference node ids that exist in the graph", () => {
      const nodeIds = new Set(fixtureGraphNodes.map((n) => n.id));
      for (const edge of fixtureGraphEdges) {
        expect(nodeIds.has(edge.source)).toBe(true);
        expect(nodeIds.has(edge.target)).toBe(true);
      }
    });
  });

  it("contains at least one node with status 'error'", () => {
    const errorNodes = fixtureGraphNodes.filter((n) => n.status === "error");
    expect(errorNodes.length).toBeGreaterThan(0);
  });

  it("contains at least one node with status 'healthy'", () => {
    const healthyNodes = fixtureGraphNodes.filter((n) => n.status === "healthy");
    expect(healthyNodes.length).toBeGreaterThan(0);
  });
});
