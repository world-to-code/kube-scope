import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { StatusIcon, StatusPill } from "./StatusIcon";
import { SeverityReason } from "../features/explorer/EventsFeed";
import type { KubeEvent } from "../api/types";

describe("끝난 것과 배포 중의 정상 실패", () => {
  it("정상이면서 Completed 이면 '완료'로 보이고, 실행 중인 정상과 구분된다", () => {
    render(
      <>
        <StatusIcon status="healthy" reason="Completed" />
        <StatusIcon status="healthy" />
        <StatusPill status="healthy" reason="Completed" />
      </>,
    );
    expect(screen.getByRole("img", { name: "완료" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "정상" })).toBeInTheDocument();
    expect(screen.getByText("완료", { selector: "span" })).toBeInTheDocument();
    expect(screen.queryByText("Completed")).toBeNull();
  });
  it("오류인데 Completed 라는 이유가 와도 완료로 보이지 않는다", () => {
    render(<StatusIcon status="error" reason="Completed" />);
    expect(screen.getByRole("img", { name: "오류" })).toBeInTheDocument();
  });
  it("배포 중의 readiness 실패는 정상이라고 적는다", () => {
    const e: KubeEvent = { id: "e", ts: "2026-12-02T00:00:00Z", firstTs: null, count: 1, severity: "INFO", reason: "Unhealthy", message: "", component: "kubelet",
      expected: "starting", object: { uid: "p", kind: "Pod", namespace: "x", name: "p" } };
    render(<SeverityReason event={e} />);
    expect(screen.getByText("시작하는 동안, 정상")).toBeInTheDocument();
  });
});
