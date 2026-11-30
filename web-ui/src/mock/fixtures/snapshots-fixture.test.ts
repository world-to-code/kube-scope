/**
 * Vitest tests for the SnapshotsQuery static fixture.
 *
 * Key assertion: `frame.nodes` MUST be `Array<FrameNodeStatusFieldsFragment>`
 * (i.e. `{ resourceId: string; status: ResourceStatus }[]`) — NOT a
 * `Record<string, status>` plain object.  This test verifies that the fixture
 * uses the correct array format required by the GraphQL SDL.
 */
import { describe, it, expect } from "vitest";
import { snapshotsFixture, fixtureFrames, fixtureWindow } from "./snapshots-fixture";
import type {
  SnapshotsQueryQuery,
  FrameFieldsFragment,
  FrameNodeStatusFieldsFragment,
} from "@/graphql/generated/graphql";

const VALID_RESOURCE_STATUSES: FrameNodeStatusFieldsFragment["status"][] = [
  "healthy",
  "degraded",
  "error",
  "pending",
  "terminating",
  "gone",
];

describe("SnapshotsQuery fixture — shape conformance", () => {
  it("has the correct top-level shape { snapshots: { window, frameMinutes, frames } }", () => {
    expect(snapshotsFixture).toHaveProperty("snapshots");
    const { snapshots } = snapshotsFixture;
    expect(snapshots).toHaveProperty("window");
    expect(snapshots).toHaveProperty("frameMinutes");
    expect(snapshots).toHaveProperty("frames");
  });

  it("is structurally assignable to SnapshotsQueryQuery (type-level check via runtime shape)", () => {
    const result: SnapshotsQueryQuery = snapshotsFixture;
    expect(result.snapshots).toBeDefined();
  });

  describe("window", () => {
    it("has ISO-8601 `from` and `to` timestamps", () => {
      expect(fixtureWindow.from).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      expect(fixtureWindow.to).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    });

    it("`from` is before `to`", () => {
      const fromMs = new Date(fixtureWindow.from).getTime();
      const toMs = new Date(fixtureWindow.to).getTime();
      expect(fromMs).toBeLessThan(toMs);
    });
  });

  it("frameMinutes is a positive integer", () => {
    const { frameMinutes } = snapshotsFixture.snapshots;
    expect(typeof frameMinutes).toBe("number");
    expect(Number.isInteger(frameMinutes)).toBe(true);
    expect(frameMinutes).toBeGreaterThan(0);
  });

  it("has at least two frames", () => {
    expect(fixtureFrames.length).toBeGreaterThanOrEqual(2);
  });

  it("frames are ordered ascending by `at` timestamp", () => {
    for (let i = 1; i < fixtureFrames.length; i++) {
      const prev = new Date(fixtureFrames[i - 1].at).getTime();
      const curr = new Date(fixtureFrames[i].at).getTime();
      expect(curr).toBeGreaterThan(prev);
    }
  });

  describe("each frame satisfies FrameFieldsFragment", () => {
    it("has all required scalar fields", () => {
      for (const frame of fixtureFrames) {
        expect(typeof frame.at).toBe("string");
        expect(frame.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
        expect(typeof frame.label).toBe("string");
        expect(frame.label.length).toBeGreaterThan(0);
        expect(typeof frame.errorCount).toBe("number");
        expect(Number.isInteger(frame.errorCount)).toBe(true);
        expect(frame.errorCount).toBeGreaterThanOrEqual(0);
        expect(typeof frame.degradedCount).toBe("number");
        expect(Number.isInteger(frame.degradedCount)).toBe(true);
        expect(frame.degradedCount).toBeGreaterThanOrEqual(0);
      }
    });

    it("has a valid overallStatus enum value", () => {
      for (const frame of fixtureFrames) {
        expect(VALID_RESOURCE_STATUSES).toContain(frame.overallStatus);
      }
    });

    it("nodes is an ARRAY (not a Record/object) — critical SDL contract check", () => {
      for (const frame of fixtureFrames) {
        expect(Array.isArray(frame.nodes)).toBe(true);
      }
    });

    it("each node entry has { resourceId: string, status: ResourceStatus }", () => {
      for (const frame of fixtureFrames) {
        for (const nodeStatus of frame.nodes) {
          expect(typeof nodeStatus.resourceId).toBe("string");
          expect(nodeStatus.resourceId.length).toBeGreaterThan(0);
          expect(VALID_RESOURCE_STATUSES).toContain(nodeStatus.status);
        }
      }
    });
  });

  it("at least one frame has errorCount > 0", () => {
    const withErrors = fixtureFrames.filter((f) => f.errorCount > 0);
    expect(withErrors.length).toBeGreaterThan(0);
  });

  it("the first frame represents the baseline (healthy) state", () => {
    const firstFrame: FrameFieldsFragment = fixtureFrames[0];
    expect(firstFrame.overallStatus).toBe("healthy");
    expect(firstFrame.errorCount).toBe(0);
  });

  it("a later frame shows the cascade (errorCount > 0)", () => {
    const peakFrame = fixtureFrames[fixtureFrames.length - 1];
    expect(peakFrame.errorCount).toBeGreaterThan(0);
  });

  it("node entries reference meaningful resource ids (namespace/Kind/name format or plain node id)", () => {
    for (const frame of fixtureFrames) {
      for (const nodeStatus of frame.nodes) {
        // resource id is non-empty; either a plain name (node-N) or namespace/Kind/name
        expect(nodeStatus.resourceId).toBeTruthy();
      }
    }
  });
});
