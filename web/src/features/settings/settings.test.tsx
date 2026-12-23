import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getRefresh, resetRefreshForTest } from "../../lib/refresh";
import { renderApp, stubFetch } from "../../test/utils";
import SettingsPage from "./SettingsPage";

beforeEach(() => {
  localStorage.clear();
  resetRefreshForTest();
  stubFetch({ "/api/v1/meta": () => ({ clusterId: "home", kinds: ["Pod", "Node"], namespaces: [], oldest: null, newest: null }) });
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  resetRefreshForTest();
});

describe("설정", () => {
  it("테마, 갱신 주기, 그래프 옵션을 바꾸면 저장된다", async () => {
    const user = userEvent.setup();
    renderApp(<SettingsPage />, "/settings");
    await user.click(screen.getByRole("radio", { name: "어둡게" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "자동 갱신 주기" }), "30s");
    await user.click(screen.getByRole("checkbox", { name: "상자로 그리기" }));
    expect(localStorage.getItem("kubescope.theme")).toBe("dark");
    expect(getRefresh()).toBe("30s");
    expect(localStorage.getItem("kubescope.graph.byNode")).toBe("0");
    expect(await screen.findByText("home")).toBeInTheDocument();
    // 바꾼 항목 옆에 "바꿈 · 날짜" 와 되돌리기
    expect(screen.getAllByText(/^바꿈 · \d\d-\d\d$/).length).toBe(3);
    await user.click(screen.getByRole("button", { name: "테마 되돌리기" }));
    expect(localStorage.getItem("kubescope.theme") ?? "system").toBe("system");
    expect(screen.queryByRole("button", { name: "테마 되돌리기" })).toBeNull();
  });

  it("고른 묶음만 되돌리고, 저장된 것이 없으면 되돌리기가 없다", async () => {
    localStorage.setItem("kubescope.replay.layout.v1", "{}");
    localStorage.setItem("kubescope.panel.left", "400");
    const user = userEvent.setup();
    renderApp(<SettingsPage />, "/settings");
    expect(screen.queryByRole("button", { name: "접고 펼친 상태 되돌리기" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "재연 화면 배치 되돌리기" }));
    expect(localStorage.getItem("kubescope.replay.layout.v1")).toBeNull();
    expect(localStorage.getItem("kubescope.panel.left")).toBe("400");
    expect(screen.queryByRole("button", { name: "재연 화면 배치 되돌리기" })).toBeNull();
  });

  it("모두 되돌리기는 한 번 더 확인하고, 이 사이트 것만 지운다", async () => {
    localStorage.setItem("kubescope.panel.left", "400");
    localStorage.setItem("other", "x");
    const user = userEvent.setup();
    renderApp(<SettingsPage />, "/settings");
    await user.click(screen.getByRole("button", { name: "모두 기본값으로…" }));
    expect(localStorage.getItem("kubescope.panel.left")).toBe("400");
    await user.click(screen.getByRole("button", { name: "모두 되돌리기" }));
    expect(localStorage.getItem("kubescope.panel.left")).toBeNull();
    expect(localStorage.getItem("other")).toBe("x");
    expect(getRefresh()).toBe("10s");
  });
});
