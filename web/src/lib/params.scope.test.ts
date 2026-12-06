import { beforeEach, describe, expect, it } from "vitest";
import { scopedCarry } from "./params";

describe("채널 등을 거쳐도 고른 범위 유지", () => {
  beforeEach(() => sessionStorage.clear());

  it("범위가 있는 화면에서 쓴 것을 채널·감사 화면의 메뉴 링크에 다시 붙인다", () => {
    expect(scopedCarry("/security", "?namespace=demo")).toBe("?namespace=demo");
    expect(scopedCarry("/channels/abc", "")).toBe("?namespace=demo");
    expect(scopedCarry("/audit", "")).toBe("?namespace=demo");
    // 범위 화면에서 전체로 바꾸면 그것을 따른다
    expect(scopedCarry("/explore", "")).toBe("");
    expect(scopedCarry("/channels", "")).toBe("");
  });
});
