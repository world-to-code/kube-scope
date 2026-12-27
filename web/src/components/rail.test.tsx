import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/utils";
import { AppShell } from "./AppShell";

function setup(path: string, access: Record<string, unknown>) {
  localStorage.setItem("kubescope.rail.open", "1");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), "http://x");
      const body: Record<string, unknown> = {
        "/api/v1/auth/me": { enabled: true, method: "local", user: { id: "u1", name: "kim", root: access.root } },
        "/api/v1/access/me": { user: "u1", catalog: [], live: true, ...access },
      };
      return new Response(JSON.stringify(body[pathname] ?? { items: [] }), { status: pathname in body ? 200 : 404 });
    }),
  );
  renderApp(<AppShell />, path);
  return userEvent.setup();
}
const names = (group: string) =>
  within(screen.getByRole("group", { name: group }))
    .getAllByRole("link")
    .map((a) => a.textContent);

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("왼쪽 메뉴", () => {
  it("자주 여는 순서로 묶고, 비용은 개요 바로 아래에 둔다", async () => {
    setup("/", { root: true });
    await screen.findByRole("link", { name: "보안 관제" });
    const nav = screen.getByRole("navigation", { name: "주 메뉴" });
    const all = within(nav).getAllByRole("link").map((a) => a.textContent);
    expect(all.slice(0, 2)).toEqual(["개요", "비용"]);
    expect(names("운영")).toEqual(["장애", "배포 기록", "변경·이벤트", "보안", "수정안"]);
    // 볼 수 있는 채널이 없으면 묶음 제목도 없다
    expect(screen.queryByRole("group", { name: "채널" })).toBeNull();
    expect(names("도구")).toEqual(["관계 그래프", "통신", "터미널", "자세히 보기"]);
    expect(names("관리")).toEqual(["보안 관제", "감사 기록", "권한", "연결"]);
  });

  it("받은 권한에 맞는 관리 메뉴만 보인다", async () => {
    setup("/", { root: false, features: ["siem.alert.view"] });
    await screen.findByRole("link", { name: "보안 관제" });
    expect(names("관리")).toEqual(["보안 관제", "권한"]);
  });

  it("묶음을 접고, 접은 것을 기억한다", async () => {
    const user = setup("/", { root: true });
    await screen.findByRole("link", { name: "보안 관제" });
    const head = screen.getByRole("button", { name: "도구" });
    expect(head).toHaveAttribute("aria-expanded", "true");
    await user.click(head);
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(localStorage.getItem("kubescope.rail.tools")).toBe("0");
  });
});
