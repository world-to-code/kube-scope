import { describe, it, expect } from "vitest";
import { statusAtFrame, frames, graph, nodeById } from "@/lib/kubescope-data";

// Nodes that appear in at least one snapshot frame (the app tier that changes over time).
const FRAMED_NODES = new Set<string>(frames.flatMap((f) => Object.keys(f.nodes)));

describe("statusAtFrame", () => {
  it("returns the exact status recorded for a node present in the frame", () => {
    frames.forEach((frame, i) => {
      for (const [nodeId, status] of Object.entries(frame.nodes)) {
        expect(statusAtFrame(nodeId, i)).toBe(status);
      }
    });
  });

  it("reflects an app-tier node changing status across frames", () => {
    // Find a node whose status differs between two frames where it is present.
    const appNode = [...FRAMED_NODES].find((id) => {
      const statuses = frames.filter((f) => f.nodes[id]).map((f) => f.nodes[id]);
      return new Set(statuses).size > 1;
    });
    expect(appNode).toBeDefined();

    const statusesOverTime = frames.map((_, i) => statusAtFrame(appNode!, i));
    expect(new Set(statusesOverTime).size).toBeGreaterThan(1);
  });

  it("keeps non-framed nodes at their default graph status across every frame", () => {
    // In some datasets every node appears in the snapshots; only assert the
    // fallback behavior for nodes that are genuinely absent from all frames.
    const infraNodes = graph.nodes.filter((n) => !FRAMED_NODES.has(n.id));
    for (const node of infraNodes) {
      frames.forEach((_, i) => {
        expect(statusAtFrame(node.id, i)).toBe(node.status);
      });
    }
  });

  it("returns 'gone' for an app-tier node missing from a given frame snapshot", () => {
    // Pick a framed node that is absent in at least one frame.
    const partialNode = [...FRAMED_NODES].find((id) => frames.some((f) => !f.nodes[id]));
    if (partialNode) {
      const missingFrameIdx = frames.findIndex((f) => !f.nodes[partialNode]);
      expect(statusAtFrame(partialNode, missingFrameIdx)).toBe("gone");
    }
  });

  it("falls back to 'healthy' for an unknown node id", () => {
    expect(statusAtFrame("does-not-exist", 0)).toBe("healthy");
  });

  it("nodeById resolves known nodes and returns undefined otherwise", () => {
    expect(nodeById(graph.nodes[0].id)).toBeDefined();
    expect(nodeById("nope")).toBeUndefined();
  });
});
