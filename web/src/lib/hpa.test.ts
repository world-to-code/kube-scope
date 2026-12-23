import { describe, expect, it } from "vitest";
import { hpaSummary } from "./hpa";

const spec = { minReplicas: 2, maxReplicas: 5, metrics: [{ type: "Resource", name: "cpu", target: { type: "Utilization", averageUtilization: 70 } }, { type: "External", name: "queue", target: { value: "10" } }] };

describe("HPA 한 줄", () => {
  it("범위, 지금 개수, 목표", () => {
    expect(hpaSummary({ spec, status: { currentReplicas: 3, desiredReplicas: 3 } })).toEqual({
      range: "2~5개",
      replicas: "지금 3개",
      goals: "CPU 평균 70%, queue 10",
      state: null,
    });
    expect(hpaSummary({ spec: {}, status: { currentReplicas: 2, desiredReplicas: 4 } }).replicas).toBe("지금 2개 → 4개로 바꾸는 중");
    expect(hpaSummary(null)).toMatchObject({ range: "1~?개", replicas: "지금 개수 모름", goals: "목표 없음" });
  });

  it("조건으로 늘지 않는 까닭을 말한다", () => {
    const at = (conditions: object[]) => hpaSummary({ spec, status: { currentReplicas: 5, conditions } }).state;
    expect(at([{ type: "ScalingActive", status: "True" }, { type: "ScalingLimited", status: "True", reason: "TooManyReplicas" }])).toEqual({ text: "최대 개수에 닿아 더 늘리지 못함", warn: true });
    expect(at([{ type: "ScalingActive", status: "False", reason: "FailedGetResourceMetric" }])).toEqual({ text: "측정값을 못 읽어 크기를 바꾸지 못함 (FailedGetResourceMetric)", warn: true });
    expect(at([{ type: "ScalingActive", status: "False", reason: "ScalingDisabled" }])?.warn).toBe(false);
    expect(at([{ type: "AbleToScale", status: "False", reason: "FailedGetScale" }])?.text).toBe("크기를 바꿀 수 없음 (FailedGetScale)");
    expect(at([{ type: "ScalingLimited", status: "True", reason: "TooFewReplicas" }])).toEqual({ text: "최소 개수에 머묾", warn: false });
    expect(at([{ type: "ScalingLimited", status: "False" }])).toBeNull();
  });
});
