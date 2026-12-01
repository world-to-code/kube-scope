import { afterEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import type { ResourceRef, SchedulingResponse } from "../../api/types";
import { renderApp } from "../../test/utils";
import { SchedulingSection } from "./SchedulingSection";

const node = (name: string): ResourceRef => ({ uid: name, kind: "Node", namespace: "", name });

afterEach(() => vi.unstubAllGlobals());

describe("배정 설명", () => {
  it("제외한 이유, 모르는 것, 계산하지 않은 조건을 구별해 보여 준다", async () => {
    const body: SchedulingResponse = {
      at: "2026-12-01T00:00:00Z",
      partial: true,
      notChecked: ["볼륨을 쓸 수 있는 노드인지 (PVC)"],
      nodes: [
        {
          node: node("n1"),
          current: false,
          result: "excluded",
          checks: [
            { code: "taint", result: "excluded", detail: "허용하지 않은 테인트 gpu=yes:NoSchedule" },
            { code: "resources", result: "unknown", detail: "자리가 충분한지 알 수 없습니다" },
          ],
        },
        { node: node("n2"), current: true, result: "passed", checks: [] },
      ],
    };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body))));
    renderApp(<SchedulingSection uid="p" />);
    expect(await screen.findByText("허용하지 않은 테인트 gpu=yes:NoSchedule")).toBeInTheDocument();
    expect(screen.getByText("제외")).toBeInTheDocument();
    expect(screen.getByText(/알 수 없음: 자리가 충분한지/)).toBeInTheDocument();
    expect(screen.getByText("현재 노드")).toBeInTheDocument();
    expect(screen.getByText("제외할 이유를 찾지 못함")).toBeInTheDocument();
    expect(screen.getByText("볼륨을 쓸 수 있는 노드인지 (PVC)")).toBeInTheDocument();
    expect(screen.getByText(/볼 수 없는 노드가 더/)).toBeInTheDocument();
  });
});
