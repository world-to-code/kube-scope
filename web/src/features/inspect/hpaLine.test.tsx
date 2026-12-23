import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import type { ResourceDetailResponse } from "../../api/types";
import { renderApp, stubFetch } from "../../test/utils";
import { DescribeView } from "./DescribeView";

afterEach(() => vi.unstubAllGlobals());

const base = { status: "healthy", reason: "", observedAt: "2026-12-01T00:00:00Z", firstSeenAt: "2026-12-01T00:00:00Z", resourceVersion: "1", deleted: false, truncated: false };
const dep = { ...base, uid: "d1", kind: "Deployment", namespace: "shop", name: "web", detail: { spec: {}, status: {} } };
const hpa = { ...base, uid: "h1", kind: "HorizontalPodAutoscaler", namespace: "shop", name: "web" };
const of = (related: unknown[]) =>
  ({ at: "2026-12-01T00:00:00Z", resource: dep, owners: [], children: [], related, history: [], events: [] }) as unknown as ResourceDetailResponse;

describe("워크로드 상세의 자동 확장 한 줄", () => {
  it("HPA 가 맡으면 범위·개수·목표·늘지 않는 까닭을 보이고, 누르면 HPA 로 간다", async () => {
    stubFetch({
      "/api/v1/resources/h1": () => ({
        at: "2026-12-01T00:00:00Z", owners: [], children: [], related: [], history: [], events: [],
        resource: { ...hpa, detail: { spec: { minReplicas: 2, maxReplicas: 4, metrics: [{ type: "Resource", name: "cpu", target: { averageUtilization: 70 } }] },
          status: { currentReplicas: 4, desiredReplicas: 4, conditions: [{ type: "ScalingLimited", status: "True", reason: "TooManyReplicas" }] } } },
      }),
    });
    const onSelect = vi.fn();
    renderApp(<DescribeView data={of([{ type: "scales", direction: "in", resource: hpa }])} onSelect={onSelect} />, "/");
    const line = await screen.findByRole("region", { name: "자동 확장" });
    expect(line).toHaveTextContent("2~4개");
    expect(line).toHaveTextContent("지금 4개");
    expect(line).toHaveTextContent("목표 CPU 평균 70%");
    expect(line).toHaveTextContent("최대 개수에 닿아 더 늘리지 못함");
    within(line).getByRole("button", { name: "자동 확장 web" }).click();
    expect(onSelect).toHaveBeenCalledWith(hpa);
  });

  it("HPA 가 없으면 아무것도 묻지 않는다", async () => {
    const { calls } = stubFetch({});
    renderApp(<DescribeView data={of([])} onSelect={() => {}} />, "/");
    await screen.findByRole("button", { name: "글로 복사" });
    expect(screen.queryByRole("region", { name: "자동 확장" })).toBeNull();
    expect(calls.length).toBe(0);
  });
});
