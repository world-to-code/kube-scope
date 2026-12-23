import { describe, expect, it } from "vitest";
import { inspectFromTab, readInspectFrom, withFrom } from "./inspectFrom";

describe("inspectFrom", () => {
  it("아는 값만 읽는다", () => {
    expect(readInspectFrom("changes")).toBe("changes");
    expect(readInspectFrom("toString")).toBeNull();
    expect(readInspectFrom(null)).toBeNull();
    expect(inspectFromTab("list")).toBeNull();
  });
  it("검색 문자열에 from 을 붙인다", () => {
    expect(withFrom("", "graph")).toBe("?from=graph");
    expect(withFrom("?namespace=shop", "events")).toBe("?namespace=shop&from=events");
    expect(withFrom("?namespace=shop", null)).toBe("?namespace=shop");
  });
});
