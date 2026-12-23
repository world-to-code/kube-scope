import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/utils";
import { TopActions } from "./TopActions";

const CH = (id: string, name: string, unread: number, firing = 0, room?: object) => ({ id, unit: "u", name, description: "", routes: [], unread, firing, canManage: false, canAsk: true, ...(room ? { room } : {}) });

function setup(user: boolean) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const p = new URL(String(input), "http://x").pathname;
    if (p === "/api/v1/auth/me") return new Response(JSON.stringify(user ? { user: { id: "1", name: "김서연" }, method: "oidc" } : { user: null }));
    if (p === "/api/v1/channels")
      return new Response(JSON.stringify({ items: [CH("a", "demo 알림", 3, 1), CH("b", "보안", 0), CH("r", "Deployment web", 1, 0, { uid: "d", kind: "Deployment", namespace: "demo", name: "web" })] }));
    return new Response("{}");
  }));
  renderApp(<TopActions />, "/explore");
  return userEvent.setup();
}

afterEach(() => vi.unstubAllGlobals());

describe("TopActions", () => {
  it("새 글: 합계 배지, 펼치면 새 글이 있는 채널·질문방만 발생 중 먼저, Esc 로 닫힌다", async () => {
    const u = setup(true);
    const bell = await screen.findByRole("button", { name: "새 글 4개, 발생 중인 알림 있음" });
    await u.click(bell);
    const panel = screen.getByRole("dialog", { name: /새 글 4개/ });
    const links = within(panel).getAllByRole("link").map((a) => a.textContent);
    expect(links).toEqual(["demo 알림발생 중 1새 글 3", "Deployment web새 글 1", "모든 채널 보기"]);
    await u.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("계정 메뉴에 내 권한·설정·테마·자동 갱신·로그아웃", async () => {
    const u = setup(true);
    await u.click(await screen.findByRole("button", { name: "계정: 김서연" }));
    const panel = screen.getByRole("dialog", { name: "계정: 김서연" });
    expect(within(panel).getByRole("link", { name: "내 권한" }).getAttribute("href")).toBe("/access?view=mine");
    expect(within(panel).getByRole("link", { name: "설정" }).getAttribute("href")).toBe("/settings");
    await u.click(within(panel).getByRole("radio", { name: "어둡게" }));
    expect(within(panel).getByRole("radio", { name: "어둡게" }).getAttribute("aria-checked")).toBe("true");
    expect(within(panel).getByRole("combobox", { name: "자동 갱신 주기" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "로그아웃" })).toBeTruthy();
  });

  it("로그인 전에는 새 글과 계정이 없고 설정 단추만 있다", async () => {
    setup(false);
    expect((await screen.findByRole("link", { name: "설정" })).getAttribute("href")).toBe("/settings");
    expect(screen.queryByRole("button", { name: /새 글/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /계정/ })).toBeNull();
  });
});
