import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import type { Channel } from "../../api/types";
import { renderApp } from "../../test/utils";
import { AskAbout } from "./AskAbout";

const ch = (id: string, name: string, canAsk: boolean): Channel => ({ id, unit: "t", name, description: "", routes: [], unread: 0, firing: 0, canManage: false, canAsk });

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function setup(channels: Channel[]) {
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input), "http://x").pathname;
    if (init?.method === "POST") {
      sent.push({ path: p, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ id: 7 }));
    }
    return new Response(JSON.stringify({ items: channels }));
  }));
  renderApp(
    <Routes>
      <Route path="/explore" element={<AskAbout resource={{ uid: "u1", kind: "Pod", namespace: "demo", name: "web-x" }} at="2026-12-03T15:50:00Z" />} />
      <Route path="/channels/:id" element={<Where />} />
    </Routes>,
    "/explore",
  );
  return { sent, user: userEvent.setup() };
}

afterEach(() => vi.unstubAllGlobals());

describe("AskAbout", () => {
  it("보던 리소스와 시점을 붙여 고른 채널에 묻고, 그 채널로 간다", async () => {
    const { sent, user } = setup([ch("c1", "보기만", false), ch("c2", "운영", true), ch("c3", "보안", true)]);
    await user.click(await screen.findByRole("button", { name: "챗봇에게 묻기" }));
    expect(screen.getByText(/Pod demo\/web-x 를 .* 시점으로 함께 넘깁니다/)).toBeTruthy();
    // 물을 수 있는 채널만 고른다
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["운영", "보안"]);
    await user.selectOptions(screen.getByLabelText("채널"), "c3");
    await user.click(screen.getByRole("button", { name: "최근에 무엇이 바뀌었나요?" }));
    await user.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/channels/c3"));
    expect(sent).toEqual([{ path: "/api/v1/channels/c3/ask", body: { text: "최근에 무엇이 바뀌었나요?", thread: "", about: { uid: "u1", kind: "Pod", namespace: "demo", name: "web-x", at: "2026-12-03T15:50:00Z" } } }]);
  });

  it("물을 수 있는 채널이 없으면 보이지 않는다", async () => {
    setup([ch("c1", "보기만", false)]);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "챗봇에게 묻기" })).toBeNull();
  });
});
