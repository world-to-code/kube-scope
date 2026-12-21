import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import type { Change } from "../../api/types";
import { mergeTrouble } from "../../lib/trouble";
import { ChangeRow } from "./ChangesFeed";

const change = (over: Partial<Change>): Change => ({
  id: "1",
  observedAt: "2026-12-21T10:00:00Z",
  change: "Updated",
  resource: { uid: "p", kind: "Pod", namespace: "shop", name: "cart-1" },
  status: "degraded",
  reason: "ContainersNotReady",
  prevStatus: "healthy",
  ...over,
});
const show = (c: Change) =>
  render(
    <MemoryRouter>
      <ChangeRow change={c} selected={false} showNamespace onSelect={vi.fn()} onJump={vi.fn()} />
    </MemoryRouter>,
  );

describe("변화 기록의 한 줄", () => {
  it("배포 과정은 나쁜 상태로 적지 않는다", () => {
    show(change({ transient: true, phase: "rollout" }));
    expect(screen.getByText("배포 과정")).toBeInTheDocument();
    expect(screen.getByText("준비 전")).toBeInTheDocument();
    expect(screen.queryByText("저하")).toBeNull();
  });

  it("장애인 전환은 그대로 적는다", () => {
    show(change({}));
    expect(screen.getByText("저하")).toBeInTheDocument();
    expect(screen.queryByText("배포 과정")).toBeNull();
  });

  it("배포 과정은 개요의 지나간 경고에 넣지 않는다", () => {
    expect(mergeTrouble([], [change({ transient: true, phase: "rollout" }), change({ id: "2" })], 10).map((t) => t.key)).toEqual(["c:2"]);
  });
});
