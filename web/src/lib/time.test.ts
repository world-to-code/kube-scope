import { describe, expect, it } from "vitest";
import { formatLasted } from "./time";

describe("formatLasted", () => {
  it("끝난 일의 길이는 '째' 없이", () => {
    expect(formatLasted(30 * 60_000)).toBe("30분");
    expect(formatLasted(95 * 60_000)).toBe("1시간 35분");
    expect(formatLasted(2 * 3_600_000)).toBe("2시간");
    expect(formatLasted(51 * 3_600_000)).toBe("2일 3시간");
    expect(formatLasted(20_000)).toBe("1분 안");
  });
});
