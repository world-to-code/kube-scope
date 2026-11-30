/**
 * Adapter wiring — the app's base data is sourced through the swappable adapter
 * (single demo-mock <-> graphql-live switch), and the GraphQL shapes are mapped
 * back into the internal view-model the UI/helpers consume.
 */
import { describe, it, expect } from "vitest";

import { events, graph, frames, incidents, namespaceSummaries } from "./kubescope-data";
import { adapter } from "./adapter-factory";

describe("kubescope-data is sourced through the adapter", () => {
  it("the active adapter is the demo-mock data source by default", () => {
    expect(adapter.mode).toBe("demo-mock");
  });

  it("exported base data matches the adapter's row counts", () => {
    expect(events.length).toBe(adapter.queryEvents().length);
    expect(incidents.length).toBe(adapter.queryIncidents().length);
    expect(namespaceSummaries.length).toBe(adapter.queryNamespaces().length);
    expect(graph.nodes.length).toBe(adapter.queryGraph().nodes.length);
  });

  it("maps the GraphQL Frame.nodes array back into a Record<id, status>", () => {
    // The adapter exposes frame nodes as an array; the internal view-model
    // indexes them as a map. This conversion must hold for time-travel helpers.
    expect(Array.isArray(frames[0].nodes)).toBe(false);
    const [firstId, firstStatus] = Object.entries(frames[0].nodes)[0];
    expect(typeof firstId).toBe("string");
    expect(typeof firstStatus).toBe("string");
  });

  it("strips GraphQL __typename from mapped objects", () => {
    expect("__typename" in events[0]).toBe(false);
    expect("__typename" in graph.nodes[0]).toBe(false);
  });
});
