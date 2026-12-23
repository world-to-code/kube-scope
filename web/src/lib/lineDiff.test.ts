import { describe, expect, it } from "vitest";
import { changedLines } from "./lineDiff";
import { policyFixBody } from "./policyFix";

describe("changedLines", () => {
  it("바뀐 줄만 - / + 로", () => {
    const before = "spec:\n  ingress:\n  - from: a\n  egress: []";
    const after = "spec:\n  ingress:\n  - from: a\n  - from: b\n    ports: [9090]\n  egress: []\n";
    expect(changedLines(before, after)).toEqual(["+   - from: b", "+     ports: [9090]"]);
    expect(changedLines("a\nb\nc", "a\nx\nc")).toEqual(["- b", "+ x"]);
    expect(changedLines("a", "a")).toEqual([]);
  });
  it("너무 길면 셈하지 않는다", () => {
    expect(changedLines("a\n".repeat(401), "b")).toBeNull();
  });
});

describe("policyFixBody", () => {
  const before = "kind: NetworkPolicy\nspec:\n  podSelector: {}\n  ingress:\n  - from: [{podSelector: {}}]\n";
  const after = before + "  - from: [{namespaceSelector: {matchLabels: {name: monitoring}}}]\n    ports: [{port: 9090}]\n";
  it("바뀐 줄과 들어옴 규칙 수 (1 → 2) 를 싣는다", () => {
    expect(policyFixBody({ namespace: "shop", name: "web" }, before, after, " 9090 허용 ")).toEqual({
      kind: "policy",
      target: { kind: "NetworkPolicy", namespace: "shop", name: "web" },
      summary: "9090 허용",
      lines: ["+   - from: [{namespaceSelector: {matchLabels: {name: monitoring}}}]", "+     ports: [{port: 9090}]"],
      ingress: [1, 2],
      egress: [0, 0],
      hasIngress: true,
      hasEgress: false,
    });
  });
  it("고친 것이 없거나 YAML 이 깨지면 요청하지 않는다", () => {
    expect(policyFixBody({ namespace: "shop", name: "web" }, before, before, "")).toBeNull();
    expect(policyFixBody({ namespace: "shop", name: "web" }, before, "spec: [", "")).toBeNull();
  });
});

