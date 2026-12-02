import { describe, expect, it } from "vitest";
import { graphNamespace } from "./kinds";

describe("graphNamespace", () => {
  it("클러스터 공통 리소스를 집중해서 볼 때만 전체를 읽는다", () => {
    expect(graphNamespace("_cluster", "node-1")).toBeNull();
    expect(graphNamespace("_cluster", null)).toBe("_cluster");
    expect(graphNamespace("demo", "pod-1")).toBe("demo");
    expect(graphNamespace(null, null)).toBeNull();
    expect(graphNamespace("ingress", "gw-1", "Gateway")).toBeNull();
    expect(graphNamespace("ingress", "rt-1", "HTTPRoute")).toBe("ingress");
  });
});
