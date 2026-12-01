import { describe, expect, it } from "vitest";
import { podRequest } from "./resourceTable";
import { areaPath, formatUsage, latest, linePath, niceMax, segments } from "./usage";

const at = (...s: number[]) => s.map((t) => ({ t: t * 1000, v: t }));

describe("사용량", () => {
  it("측정이 빠진 곳은 잇지 않고, 한 번 늦은 것은 잇는다", () => {
    expect(segments(at(0, 30, 90, 180, 210), 30).map((s) => s.length)).toEqual([3, 2]);
    expect(segments(at(0, 480, 960), 480)).toHaveLength(1);
    expect(segments([], 30)).toEqual([]);
  });

  it("점 하나짜리 조각도 보이고, 면은 만들지 않는다", () => {
    const id = (n: number) => n;
    expect(linePath([[{ t: 5, v: 2 }]], id, id)).toBe("M5.00 2.00h0");
    expect(areaPath([[{ t: 5, v: 2 }]], id, id, 10)).toBe("");
  });

  it("오래된 값은 지금 값이 아니다", () => {
    expect(latest(at(0, 100), 280_000)?.t).toBe(100_000);
    expect(latest(at(0, 100), 281_000)).toBeNull();
    expect(latest([], 0)).toBeNull();
  });

  it("단위와 축", () => {
    expect([0, 0.00005, 0.0021922, 0.25, 1.5, 12].map((v) => formatUsage(v, "cpu"))).toEqual(["0m", "<0.1m", "2.2m", "250m", "1.50", "12.0"]);
    expect([512, 154992 * 1024, 2.5 * 2 ** 30].map((v) => formatUsage(v, "memory"))).toEqual(["512B", "151Mi", "2.5Gi"]);
    expect([niceMax(0.0031, "cpu"), niceMax(0.5, "cpu"), niceMax(0, "cpu")]).toEqual([0.005, 0.5, 0.001]);
    expect(niceMax(150 * 2 ** 20, "memory")).toBe(256 * 2 ** 20);
  });

  it("요청량을 모르면 null", () => {
    expect(podRequest({ spec: { scheduling: { requests: { cpu: "250m", memory: "1Gi" } } } }, "cpu")).toBe(0.25);
    expect(podRequest({ spec: { scheduling: {} } }, "memory")).toBeNull();
    expect(podRequest(null, "cpu")).toBeNull();
  });
});
