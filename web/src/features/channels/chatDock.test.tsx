import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, Route, Routes } from "react-router";
import type { Channel, ChannelMessage } from "../../api/types";
import { renderApp } from "../../test/utils";
import { useChatDock } from "../../lib/chatDock";
import { ChatDock, ChatDockButton } from "./ChatDock";

const ch = (id: string, name: string, patch: Partial<Channel> = {}): Channel => ({ id, unit: "team", name, description: "", unread: 0, firing: 0, canManage: false, canAsk: true, routes: null, ...patch });
const CHANNELS = [ch("room-1", "demo/web 질문", { room: { uid: "u-web", kind: "Deployment", namespace: "demo", name: "web" }, unread: 1 }), ch("c1", "demo 알림")];
const msg = (id: number, title: string): ChannelMessage => ({ id, source: "chatops", kind: "bot", title, labels: {}, links: [], createdAt: "2026-12-03T00:00:00Z", updatedAt: "2026-12-03T00:00:00Z" });

/** 앱 틀처럼: 위 막대 단추, 본 화면, 열렸으면 대화 창 */
function Shell() {
  const dock = useChatDock();
  return (
    <>
      <ChatDockButton className="" />
      <Routes>
        <Route path="/explore" element={<Link to="/fixes">수정안으로</Link>} />
        <Route path="/fixes" element={<p>수정안 화면</p>} />
        <Route path="/channels/:id" element={<p>채널 화면</p>} />
      </Routes>
      {dock.open ? <ChatDock /> : null}
    </>
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const p = new URL(String(input), "http://x").pathname.replace("/api/v1", "");
    if (p === "/channels") return new Response(JSON.stringify({ items: CHANNELS }));
    if (p === "/channels/c1/messages") return new Response(JSON.stringify({ items: [msg(1, "demo 조사 보고서")], next: 0 }));
    if (p === "/channels/room-1/messages") return new Response(JSON.stringify({ items: [msg(2, "web 답")], next: 0 }));
    return new Response(JSON.stringify({ items: [] }));
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("대화 창", () => {
  it("위 막대 단추로 열고, 채널을 고르고, 화면을 옮겨도 열린 채로 남는다", async () => {
    const user = userEvent.setup();
    renderApp(<Shell />, "/explore");
    await user.click(await screen.findByRole("button", { name: "대화 창 열기" }));
    const dock = await screen.findByRole("region", { name: "대화 창" });
    // 채널이 먼저, 질문방은 뒤에. 고른 것이 없으면 첫 채널
    const select = within(dock).getByRole("combobox", { name: "대화할 채널" });
    expect([...select.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["demo 알림", "질문방 · demo/web 질문 (새 글 1)"]);
    expect(await within(dock).findByText("demo 조사 보고서")).toBeTruthy();

    await user.selectOptions(select, "room-1");
    expect(await within(dock).findByText("web 답")).toBeTruthy();
    expect(within(dock).getByRole("link", { name: "전체 화면으로 보기" }).getAttribute("href")).toBe("/channels/room-1");

    await user.click(screen.getByRole("link", { name: "수정안으로" }));
    expect(screen.getByText("수정안 화면")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "대화 창" })).getByText("web 답")).toBeTruthy();
    expect(localStorage.getItem("kubescope.dock.channel")).toBe("room-1");

    await user.click(within(screen.getByRole("region", { name: "대화 창" })).getByRole("button", { name: "대화 창 닫기" }));
    expect(screen.queryByRole("region", { name: "대화 창" })).toBeNull();
    expect(screen.getByRole("button", { name: "대화 창 열기" })).toBeTruthy();
  });

  it("채널 화면에서는 같은 대화가 겹치므로 단추를 숨긴다", async () => {
    renderApp(<Shell />, "/channels/c1");
    expect(await screen.findByText("채널 화면")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("button", { name: /대화 창/ })).toBeNull();
  });
});
