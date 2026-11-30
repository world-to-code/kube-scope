import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_REFRESH, REFRESH_OPTIONS, formatUpdated, getRefresh, pollInterval, refreshLabel, resetRefreshForTest, setRefresh, timelineNow } from "./refresh";

afterEach(() => {
  localStorage.clear();
  resetRefreshForTest();
});

describe("자동 갱신 설정 → refetchInterval", () => {
  it("빠른 묶음은 고른 주기 그대로, 느린 묶음은 30초보다 짧아지지 않는다", () => {
    expect(pollInterval("5s", null, "fast")).toBe(5_000);
    expect(pollInterval("5s", null, "slow")).toBe(30_000);
    expect(pollInterval("10s", null, "fast")).toBe(10_000);
    expect(pollInterval("10s", null, "slow")).toBe(30_000);
    expect(pollInterval("30s", null, "fast")).toBe(30_000);
    expect(pollInterval("1m", null, "fast")).toBe(60_000);
    expect(pollInterval("1m", null, "slow")).toBe(60_000);
    expect(pollInterval("5m", null, "slow")).toBe(300_000);
  });

  it("'끔' 이면 어느 묶음도 폴링하지 않는다", () => {
    expect(pollInterval("off", null, "fast")).toBe(false);
    expect(pollInterval("off", null, "slow")).toBe(false);
  });

  it("과거 시점을 보는 중에는 설정과 상관없이 폴링하지 않는다", () => {
    for (const o of REFRESH_OPTIONS) {
      expect(pollInterval(o.key, "2026-11-30T10:00:00Z", "fast")).toBe(false);
      expect(pollInterval(o.key, "2026-11-30T10:00:00Z", "slow")).toBe(false);
    }
  });

  it("선택지는 끔 / 5초 / 10초 / 30초 / 1분 / 5분이고 기본은 10초다", () => {
    expect(REFRESH_OPTIONS.map((o) => o.label)).toEqual(["끔", "5초", "10초", "30초", "1분", "5분"]);
    expect(DEFAULT_REFRESH).toBe("10s");
    expect(getRefresh()).toBe("10s");
  });

  it("고른 값을 localStorage 에 기억하고, 모르는 값이 들어 있으면 기본값을 쓴다", () => {
    setRefresh("1m");
    expect(localStorage.getItem("kubescope.refresh")).toBe("1m");
    resetRefreshForTest();
    expect(getRefresh()).toBe("1m");
    localStorage.setItem("kubescope.refresh", "2h");
    resetRefreshForTest();
    expect(getRefresh()).toBe("10s");
  });

  it("아래 LIVE 띠의 문구는 실제 설정을 말한다", () => {
    expect(refreshLabel("10s")).toBe("10초마다 갱신");
    expect(refreshLabel("5m")).toBe("5분마다 갱신");
    expect(refreshLabel("off")).toBe("자동 갱신 꺼짐");
  });

  it("시간 기록 창은 느린 주기의 경계에서만 움직이고, 꺼져 있으면 마지막 새로고침 시각에 멈춘다", () => {
    const anchor = 1_000_000_000;
    expect(timelineNow("10s", anchor + 12_000, anchor)).toBe(anchor); // 다음 30초 경계 전
    const later = anchor + 95_000;
    expect(timelineNow("10s", later, anchor)).toBe(Math.floor(later / 30_000) * 30_000);
    expect(timelineNow("5m", anchor + 100_000, anchor)).toBe(anchor); // 5분 경계 전
    expect(timelineNow("off", anchor + 3_600_000, anchor)).toBe(anchor);
  });

  it("'N초 전 갱신' 표기", () => {
    const now = 10_000_000;
    expect(formatUpdated(0, now)).toBe("아직 받은 데이터 없음");
    expect(formatUpdated(now - 2_000, now)).toBe("방금 갱신");
    expect(formatUpdated(now - 42_000, now)).toBe("42초 전 갱신");
    expect(formatUpdated(now - 185_000, now)).toBe("3분 전 갱신");
  });
});
