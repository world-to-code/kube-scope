import { describe, expect, it } from "vitest";
import type { GraphNode } from "../api/types";
import { namespaceQuotas } from "./graph";

const node = (uid: string, kind: string, namespace: string, quota?: GraphNode["quota"]): GraphNode => ({ uid, kind, namespace, name: uid, status: "healthy", reason: "", ...(quota ? { quota } : {}) }) as GraphNode;

describe("namespaceQuotas", () => {
  it("네임스페이스마다 가장 많이 찬 할당량 하나", () => {
    const got = namespaceQuotas([
      node("a", "ResourceQuota", "shop", { item: "pods", percent: 40 }),
      node("b", "ResourceQuota", "shop", { item: "requests.memory", percent: 93 }),
      node("c", "ResourceQuota", "ops"),
      node("d", "Pod", "ops", { item: "x", percent: 99 }),
    ]);
    expect(got.get("shop")).toEqual({ uid: "b", name: "b", item: "requests.memory", percent: 93 });
    expect(got.has("ops")).toBe(false);
  });
});
