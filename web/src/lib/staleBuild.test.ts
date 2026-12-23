import { afterEach, describe, expect, it, vi } from "vitest";
import { isStaleChunk, reloadOnce } from "./staleBuild";

afterEach(() => sessionStorage.clear());

describe("옛 빌드 파일 오류", () => {
  it("브라우저마다 다른 문구를 알아본다", () => {
    expect(isStaleChunk(new TypeError("Failed to fetch dynamically imported module: https://x/assets/TerminalScreen-B7bLN2Lf.js"))).toBe(true);
    expect(isStaleChunk(new TypeError("error loading dynamically imported module"))).toBe(true);
    expect(isStaleChunk(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isStaleChunk(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isStaleChunk(null)).toBe(false);
  });

  it("한 번만 다시 불러오고, 30초 안에 또 나면 되풀이하지 않는다", () => {
    const reload = vi.fn();
    expect(reloadOnce(1_000_000, reload)).toBe(true);
    expect(reloadOnce(1_010_000, reload)).toBe(false);
    expect(reloadOnce(1_040_000, reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
