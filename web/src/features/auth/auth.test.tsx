import { afterEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderApp, stubFetch } from "../../test/utils";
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
    expect(await screen.findByRole("link", { name: "로그인" })).toHaveAttribute("href", "/api/v1/auth/login?next=%2F");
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
});
