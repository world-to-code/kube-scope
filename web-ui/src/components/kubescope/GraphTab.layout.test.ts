import { describe, it, expect } from "vitest";

import { buildTreeLayout, NODE_W, NODE_H } from "./GraphTab";
import { ALL_NS } from "@/lib/kubescope-data";

// Two nodes overlap if their axis-aligned NODE_W x NODE_H boxes (top-left
// anchored, matching ReactFlow positioning) intersect with positive area.
function overlaps(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  return a.x < b.x + NODE_W && a.x + NODE_W > b.x && a.y < b.y + NODE_H && a.y + NODE_H > b.y;
}

describe("GraphTab dagre auto-layout", () => {
  it("renders 50+ nodes with zero overlap (showAll, all namespaces)", () => {
    const { nodes, visibleCount } = buildTreeLayout(0, null, ALL_NS, true, new Set());

    // Realistic cluster scale — the mock graph has hundreds of nodes.
    expect(visibleCount).toBeGreaterThan(50);
    expect(nodes.length).toBe(visibleCount);

    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i].position;
        const b = nodes[j].position;
        expect(
          overlaps(a, b),
          `Nodes "${nodes[i].id}" and "${nodes[j].id}" overlap ` +
            `at (${a.x},${a.y}) / (${b.x},${b.y})`,
        ).toBe(false);
      }
    }
  });

  it("assigns finite, distinct positions to every node", () => {
    const { nodes } = buildTreeLayout(0, null, ALL_NS, true, new Set());
    const seen = new Set<string>();
    for (const n of nodes) {
      expect(Number.isFinite(n.position.x)).toBe(true);
      expect(Number.isFinite(n.position.y)).toBe(true);
      const key = `${Math.round(n.position.x)},${Math.round(n.position.y)}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });
});
