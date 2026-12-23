import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createHandlers } from "../../mock/handlers";
import { buildWorld } from "../../mock/world";
import { answer } from "../demo/install";
import { renderApp } from "../test/utils";
import { ScopeBar } from "./ScopeBar";
import { SearchPalette } from "./SearchPalette";

beforeEach(() => {
  localStorage.clear();
  const handle = createHandlers(buildWorld(Date.now()));
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => Promise.resolve(answer(handle, new URL(input, "http://localhost"), init?.method ?? "GET", init?.body)));
});
afterEach(() => vi.unstubAllGlobals());

describe("보는 범위 줄", () => {
  it("네임스페이스를 쳐서 찾고, 문제가 있는 곳은 수를 붙이며, 고른 것은 최근에 남는다", async () => {
    const u = userEvent.setup();
    renderApp(<ScopeBar namespace time />, "/resources/workloads");
    await u.click(screen.getByRole("button", { name: "네임스페이스: 전체 네임스페이스" }));
    const panel = screen.getByRole("dialog", { name: "네임스페이스 고르기" });
    expect((await within(panel).findAllByText(/^오류 \d+$/)).length).toBeGreaterThan(0);
    await u.type(within(panel).getByRole("textbox", { name: "네임스페이스 찾기" }), "pay");
    await u.click(within(panel).getByRole("button", { name: /payments/ }));
    expect(screen.getByTestId("location").textContent).toContain("namespace=payments");
    expect(JSON.parse(localStorage.getItem("kubescope.namespace.recent") ?? "[]")).toEqual(["payments"]);
  });

  it("시점을 고르면 주소에 at 이 들어가고, 지금을 고르면 빠진다", async () => {
    const u = userEvent.setup();
    renderApp(<ScopeBar namespace time />, "/resources/workloads");
    await u.click(screen.getByRole("button", { name: "시점: 지금" }));
    await u.click(within(screen.getByRole("dialog", { name: "시점 고르기" })).getByRole("button", { name: "1시간 전" }));
    expect(screen.getByTestId("location").textContent).toMatch(/at=/);
    await u.click(screen.getByRole("button", { name: /^시점: / }));
    await u.click(within(screen.getByRole("dialog", { name: "시점 고르기" })).getByRole("button", { name: "지금" }));
    expect(screen.getByTestId("location").textContent).not.toMatch(/at=/);
  });
});

describe("찾기", () => {
  it("⌘K 로 열고 리소스와 화면을 찾아 Enter 로 간다", async () => {
    const u = userEvent.setup();
    renderApp(<SearchPalette />, "/");
    await u.keyboard("{Meta>}k{/Meta}");
    const box = screen.getByRole("combobox", { name: "찾을 이름" });
    await u.type(box, "cart");
    const list = screen.getByRole("listbox", { name: "찾은 것" });
    expect(await within(list).findByText("리소스")).toBeTruthy();
    await u.keyboard("{Enter}");
    expect(screen.getByTestId("location").textContent).toMatch(/^\/inspect\//);
    expect(screen.queryByRole("dialog", { name: "찾기" })).toBeNull();
  });

  it("/ 로 열고 화면 이름으로 간다, Esc 로 닫는다", async () => {
    const u = userEvent.setup();
    renderApp(<SearchPalette />, "/");
    await u.keyboard("/");
    await u.type(screen.getByRole("combobox", { name: "찾을 이름" }), "감사");
    expect(screen.getByRole("option", { name: "감사 기록" })).toBeTruthy();
    await u.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "찾기" })).toBeNull();
    await u.click(screen.getByRole("button", { name: "리소스·화면 찾기" }));
    await u.type(screen.getByRole("combobox", { name: "찾을 이름" }), "감사");
    await u.click(screen.getByRole("option", { name: "감사 기록" }));
    expect(screen.getByTestId("location").textContent).toBe("/audit");
  });
});
