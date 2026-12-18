import { describe, expect, it } from "vitest";
import { isKeyStep, outcomeOf, stateText } from "./fixFlow";

const parse = (s: string) => Date.parse(s);
const step = (at: string, from: string, to: string, note?: string, by?: string) => ({ at, from, to, note, by });

describe("반영 결과", () => {
  it("판정 줄은 확인이 끝난 단계의 메모에서 읽는다", () => {
    const history = [
      step("2026-12-18T01:00:00Z", "rolling_out", "verifying", "rollout 끝"),
      step("2026-12-18T01:20:00Z", "verifying", "analyzing", "15분 동안 최댓값 3 (기준 < 1)"),
      step("2026-12-18T01:21:00Z", "analyzing", "not_improved"),
    ];
    expect(outcomeOf({ state: "not_improved", history }, parse)).toEqual({
      verdict: "bad", at: Date.parse("2026-12-18T01:20:00Z"), line: "15분 동안 최댓값 3 (기준 < 1)",
    });
  });

  it("[다시 확인] 으로 다시 보면 지난 판정을 버리고 새 판정을 쓴다", () => {
    const history = [
      step("2026-12-18T01:00:00Z", "rolling_out", "verifying"),
      step("2026-12-18T01:20:00Z", "verifying", "analyzing", "15분 동안 최댓값 3 (기준 < 1)"),
      step("2026-12-18T01:21:00Z", "analyzing", "not_improved"),
      step("2026-12-18T03:00:00Z", "not_improved", "verifying", "다시 확인", "admin"),
    ];
    expect(outcomeOf({ state: "verifying", history }, parse)).toEqual({ verdict: "pending", since: Date.parse("2026-12-18T03:00:00Z") });
    const done = [...history, step("2026-12-18T03:01:00Z", "verifying", "verified", "15분 동안 최댓값 0 (기준 < 1)")];
    expect(outcomeOf({ state: "verified", history: done }, parse)).toMatchObject({ verdict: "ok", line: "15분 동안 최댓값 0 (기준 < 1)" });
  });

  it("반영 전에는 결과가 없다", () => {
    expect(outcomeOf({ state: "pr_open", history: [step("2026-12-18T01:00:00Z", "ready", "pr_open")] }, parse)).toBeNull();
  });
});

describe("진행 기록", () => {
  it("사람이 누른 것과 결과만 따로 보이고 나머지는 접는다", () => {
    expect(isKeyStep({ to: "writing" })).toBe(false);
    expect(isKeyStep({ to: "queued", by: "admin" })).toBe(true);
    expect(isKeyStep({ to: "verified" })).toBe(true);
    expect(stateText("rolling_out")).toBe("파드 바꿔 띄우기");
    expect(stateText("new_state")).toBe("new_state");
  });
});

describe("검사 칸", () => {
  it("같은 이름의 CI 는 하나로, 도는 중 > 실패 > 통과 순", async () => {
    const { uniqueChecks, sourceLabel } = await import("./fixFlow");
    const c = (name: string, status: string, conclusion: string) => ({ name, status, conclusion, url: "" });
    const out = uniqueChecks([c("lint", "completed", "success"), c("lint", "completed", "failure"), c("test", "in_progress", ""), c("build", "completed", "success"), c("build", "completed", "success")]);
    expect(out.map((x) => [x.name, x.label])).toEqual([["test", "도는 중"], ["lint", "실패"], ["build", "통과"]]);
    expect(sourceLabel("k8s__get_events")).toBe("이벤트");
    expect(sourceLabel("loki__error_summary")).toBe("로그");
    expect(sourceLabel("prometheus__query_range")).toBe("지표");
    expect(sourceLabel("k8s__get_pod_status")).toBe("쿠버네티스");
  });
});
