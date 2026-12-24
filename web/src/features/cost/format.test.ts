import { describe, expect, it } from "vitest";
import { money } from "./format";

describe("금액", () => {
  it("단가는 정한 자리까지, 끝의 0 은 뺀다", () => {
    expect(money(19.2, "KRW", 4)).toBe("₩19.2");
    expect(money(0.0405, "USD", 4)).toBe("US$0.0405");
    expect(money(120, "KRW", 3)).toBe("₩120");
  });
  it("자리 수를 안 정하면 KRW 는 원 단위, USD 는 10달러 아래만 센트", () => {
    expect(money(1284000, "KRW")).toBe("₩1,284,000");
    expect(money(1.5, "USD")).toBe("US$1.50");
  });
});
