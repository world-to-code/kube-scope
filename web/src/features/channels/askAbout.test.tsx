import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { renderApp } from "../../test/utils";
import { AskAbout } from "./AskAbout";

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function setup(canAsk: boolean, namespace = "demo") {
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input), "http://x").pathname;
    if (init?.method === "POST") {
      sent.push({ path: p, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ channel: "room-1", id: 7 }));
    }
    if (p === "/api/v1/rooms/access") return new Response(JSON.stringify({ canAsk }));
    return new Response(JSON.stringify({ items: [] }));
  }));
  renderApp(
    <Routes>
      <Route path="/explore" element={<AskAbout resource={{ uid: "u1", kind: "Pod", namespace, name: "web-x" }} at="2026-12-03T15:50:00Z" />} />
      <Route path="/channels/:id" element={<Where />} />
    </Routes>,
    "/explore",
  );
  return { sent, user: userEvent.setup() };
}

afterEach(() => vi.unstubAllGlobals());

describe("AskAbout", () => {
  it("채널을 고르지 않고, 보던 리소스와 시점을 붙여 그 리소스의 질문방에 묻고 그 방으로 간다", async () => {
    const { sent, user } = setup(true);
    await user.click(await screen.findByRole("button", { name: "챗봇에게 묻기" }));
    expect(screen.getByText(/Pod demo\/web-x 를 .* 시점으로 함께 넘깁니다/)).toBeTruthy();
    expect(screen.getByText(/질문방\(나만 봄\).*내 권한으로 demo 네임스페이스 안에서만/)).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    await user.click(screen.getByRole("button", { name: "최근에 무엇이 바뀌었나요?" }));
    await user.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/channels/room-1"));
    expect(sent).toEqual([{ path: "/api/v1/rooms/ask", body: { text: "최근에 무엇이 바뀌었나요?", about: { uid: "u1", kind: "Pod", namespace: "demo", name: "web-x", at: "2026-12-03T15:50:00Z" } } }]);
  });

  it("챗봇을 쓸 수 없거나 클러스터 범위 리소스면 보이지 않는다", async () => {
    setup(false);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "챗봇에게 묻기" })).toBeNull();
  });
});
