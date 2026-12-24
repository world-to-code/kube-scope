import { afterEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderApp, stubFetch } from "../../test/utils";
import userEvent from "@testing-library/user-event";
import { captureInvite, clearInvite } from "../../lib/invite";
import { loginHref } from "../../lib/login";
import { LoginGate } from "./LoginGate";

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const show = (me?: unknown) => {
  stubFetch(me === undefined ? {} : { "/api/v1/auth/me": () => me });
  renderApp(
    <LoginGate>
      <p>클러스터 화면</p>
    </LoginGate>,
  );
};

describe("LoginGate", () => {
  it("로그인하지 않았으면 로그인 화면만 보이고, 실패한 이유를 알려 준다", async () => {
    window.history.replaceState(null, "", "/?login=denied");
    show({ enabled: true, user: null });
    expect(await screen.findByRole("link", { name: "SSO 로 로그인" })).toHaveAttribute("href", "/api/v1/auth/login?next=%2F");
    expect(screen.getByRole("alert")).toHaveTextContent("볼 수 있는 그룹이 아닙니다");
    expect(screen.queryByText("클러스터 화면")).toBeNull();
  });

  it.each([
    ["로그인을 쓰지 않음", { enabled: false, user: null }],
    ["로그인함", { enabled: true, user: { name: "kim", groups: [], expiresAt: "2026-12-01T00:00:00Z" } }],
    ["상태를 묻지 못함", undefined],
  ])("%s: 화면을 연다", async (_, me) => {
    show(me);
    expect(await screen.findByText("클러스터 화면")).toBeInTheDocument();
  });

  it("보던 화면과 조건으로 돌아온다", () => {
    expect(new URL(loginHref("/browse", "?q=web&login=failed"), "http://x").searchParams.get("next")).toBe("/browse?q=web");
  });

  it("등록되지 않은 계정은 초대를 확인한 뒤 연결하고, 주소에 초대 값을 남기지 않는다", async () => {
    window.history.replaceState(null, "", "/invite#tok");
    captureInvite();
    expect(window.location.pathname + window.location.hash).toBe("/");
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://x").pathname;
      if (path === "/api/v1/auth/me") return new Response(JSON.stringify({ enabled: true, user: { name: "kim", groups: [], expiresAt: "2026-12-01T00:00:00Z" } }));
      if (init?.method === "POST") {
        sent.push([path, JSON.parse(String(init.body))]);
        return new Response(JSON.stringify({ error: { code: "not_found", message: "없음" } }), { status: 404 });
      }
      return new Response(JSON.stringify({ error: { code: "not_registered", message: "등록되지 않음" } }), { status: 403 });
    }));
    renderApp(
      <LoginGate>
        <p>클러스터 화면</p>
      </LoginGate>,
    );
    const button = await screen.findByRole("button", { name: "이 계정 연결하기" });
    expect(sent).toEqual([]);
    expect(screen.queryByText("클러스터 화면")).toBeNull();
    await userEvent.setup().click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("쓸 수 없는 초대입니다");
    expect(sent).toEqual([["/api/v1/access/accept", { token: "tok" }]]);
    clearInvite();
  });
});
