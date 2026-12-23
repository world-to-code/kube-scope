import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Change } from "../../api/types";
import { whenHeads } from "../../lib/feedList";
import { mergeTrouble } from "../../lib/trouble";
import { renderApp } from "../../test/utils";
import { ChangesFeed } from "./ChangesFeed";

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
const crash = change({ id: "2", resource: { uid: "q", kind: "Pod", namespace: "payments", name: "checkout-1" }, status: "error", reason: "CrashLoopBackOff" });

function Where() {
  const l = useLocation();
  return <p data-testid="where">{l.search}</p>;
}
function setup(items: Change[], path = "/explore?tab=changes") {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(new URL(String(input), "http://x").pathname.endsWith("/changes") ? { items, nextCursor: null } : {}))));
  renderApp(
    <>
      <ChangesFeed />
      <Where />
    </>,
    path,
  );
  return userEvent.setup();
}
afterEach(() => vi.unstubAllGlobals());

describe("변화 기록", () => {
  it("배포 과정은 나쁜 상태로 적지 않는다", async () => {
    setup([change({ transient: true, phase: "rollout" })]);
    const row = await screen.findByRole("listitem");
    expect(within(row).getByText("배포 과정")).toBeInTheDocument();
    expect(within(row).getByText("새 파드 1개 준비 중")).toBeInTheDocument();
    expect(within(row).queryByText(/저하|나빠짐/)).toBeNull();
  });

  it("줄을 펼치면 흐름이 나오고, 걸음을 누르면 그 시각으로, 이름을 누르면 상세로 간다", async () => {
    const user = setup([crash]);
    const row = await screen.findByRole("listitem");
    expect(within(row).getByText("나빠짐")).toBeInTheDocument();
    expect(within(row).getByText("시작 직후 종료 반복")).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "이때의 클러스터 보기" })).toBeNull();
    await user.click(within(row).getByRole("button", { name: "checkout-1 펼치기" }));
    expect(within(row).getByText(/^\S.*: 시작 직후 종료 반복 \(CrashLoopBackOff\)$/)).toBeInTheDocument();
    expect(within(row).getAllByText("정상").length).toBeGreaterThan(0);
    await user.click(within(row).getByTitle("checkout-1 상세 보기"));
    expect(screen.getByTestId("where")).toHaveTextContent("uid=q");
    await user.click(within(row).getByRole("button", { name: /^오류/ }));
    expect(decodeURIComponent(screen.getByTestId("where").textContent ?? "")).toContain("at=2026-12-21T10:00:00Z");
  });

  it("결과로 거르고, 다시 누르면 풀린다", async () => {
    const user = setup([crash, change({ transient: true, phase: "rollout" })]);
    await user.click(await screen.findByRole("button", { name: /^나빠짐\s*1/ }));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByTestId("where")).toHaveTextContent("only=bad");
    await user.click(screen.getByRole("button", { name: /^나빠짐\s*1/ }));
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("고른 결과가 없으면 그렇다고 알리고 전체로 돌아갈 수 있다", async () => {
    const user = setup([crash], "/explore?tab=changes&only=recovered");
    await screen.findByText("기록에 '회복' 이 없습니다");
    await user.click(screen.getByRole("button", { name: "전체 보기" }));
    expect(await screen.findByRole("listitem")).toBeInTheDocument();
  });

  it("워크로드 이름으로 찾으면 그 파드의 기록이 나오고, 없으면 전체로 돌아갈 수 있다", async () => {
    const user = setup([{ ...crash, root: { uid: "d", kind: "Deployment", namespace: "payments", name: "checkout" } }, change({})]);
    expect(await screen.findAllByRole("listitem")).toHaveLength(2);
    const box = screen.getByRole("searchbox", { name: "변화 기록 찾기" });
    await user.type(box, "payments checkout");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByTestId("where")).toHaveTextContent("q=payments+checkout");
    await user.type(box, "x");
    await user.click(await screen.findByRole("button", { name: "전체 보기" }));
    expect(await screen.findAllByRole("listitem")).toHaveLength(2);
    expect(box).toHaveValue("");
  });

  it("때가 바뀌는 줄에만 제목을 붙인다", () => {
    const now = new Date(2026, 11, 22, 12).getTime();
    const h = 3_600_000;
    expect(whenHeads([now - 60_000, now - 120_000, now - 2 * h, now - 13 * h, now - 50 * h, now - 51 * h], now)).toEqual(["최근 1시간", null, "오늘", "어제", "12월 20일", null]);
  });

  it("배포 과정은 개요의 지나간 경고에 넣지 않는다", () => {
    expect(mergeTrouble([], [change({ transient: true, phase: "rollout" }), change({ id: "2" })], 10).map((t) => t.key)).toEqual(["c:2"]);
  });
});
