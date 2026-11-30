import { beforeEach, describe, expect, it } from "vitest";
import { dismiss, loadDismissed, saveDismissed } from "./dismissed";

describe("숨긴 항목", () => {
  beforeEach(() => localStorage.clear());

  it("저장한 것을 다시 읽고, 7일이 지난 것은 잊는다", () => {
    const now = 1_000_000_000_000;
    saveDismissed(dismiss(dismiss({}, ["e:1"], now - 8 * 86_400_000), ["c:2", "e:3"], now));
    expect(Object.keys(loadDismissed(now)).sort()).toEqual(["c:2", "e:3"]);
  });

  it("깨진 값이면 빈 것으로 본다", () => {
    localStorage.setItem("kubescope.overview.dismissed.v1", "{not json");
    expect(loadDismissed()).toEqual({});
    localStorage.setItem("kubescope.overview.dismissed.v1", "[1,2]");
    expect(loadDismissed()).toEqual({});
  });
});
