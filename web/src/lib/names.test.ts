import { describe, expect, it } from "vitest";
import { splitName } from "./names";

describe("splitName", () => {
  it("짧은 이름은 나누지 않는다", () => expect(splitName("checkout-api")).toEqual(["checkout-api", ""]));
  it("긴 Pod 이름은 끝의 번호를 남긴다", () => expect(splitName("argocd-repo-server-z92dhbzsx-d9f99")).toEqual(["argocd-repo-server-z92dhbzsx", "-d9f99"]));
  it("끝 마디가 길거나 - 가 없으면 마지막 6자를 남긴다", () => {
    expect(splitName("pvc-6255e7cefc2f4a1b9d3e5f6a7b8c")).toEqual(["pvc-6255e7cefc2f4a1b9d3e5f", "6a7b8c"]);
    expect(splitName("abcdefghijklmnopqrstuvwxyz")).toEqual(["abcdefghijklmnopqrst", "uvwxyz"]);
  });
});
