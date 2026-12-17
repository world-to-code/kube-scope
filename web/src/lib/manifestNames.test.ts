import { afterEach, describe, expect, it, vi } from "vitest";
import { stubFetch } from "../test/utils";
import { catalogHas } from "./manifestNames";

afterEach(() => vi.unstubAllGlobals());

const obj = (name: string) => ({ group: "", resource: "configmaps", namespace: "demo", name, uid: name, createdAt: null, cells: {} });

describe("catalogHas", () => {
  it("정확한 이름으로 찾고, 그 종류를 하나도 볼 수 없으면 모른다고 한다", async () => {
    const seen: Record<string, string[]> = { configmaps: ["app", "app-1"], secrets: [] };
    const { calls } = stubFetch({
      "/api/v1/catalog/objects": (u) => {
        const all = seen[u.searchParams.get("resource") ?? ""] ?? [];
        const name = u.searchParams.get("name");
        return { items: (name ? all.filter((n) => n === name) : all).slice(0, 1).map(obj), nextCursor: null };
      },
    });
    expect(await catalogHas("demo", "configmaps", "app-1")).toBe(true);
    expect(calls[0]).toContain("name=app-1");
    expect(await catalogHas("demo", "configmaps", "nope")).toBe(false);
    expect(await catalogHas("demo", "secrets", "db")).toBeNull();
  });
});
