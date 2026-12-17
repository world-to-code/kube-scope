import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitHubMe } from "../../api/types";
import { renderApp } from "../../test/utils";
import { GitHubAccounts } from "./GitHubAccounts";

afterEach(() => vi.unstubAllGlobals());

function stub(me: GitHubMe) {
  const sent: Array<{ method: string; path: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = new URL(String(input), "http://test.local").pathname.replace("/api/v1", "");
      const method = init.method ?? "GET";
      if (method !== "GET") sent.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (path.endsWith("/link")) return new Response(JSON.stringify({ url: "https://github.com/login/oauth/authorize?state=s" }));
      if (method === "DELETE") return new Response(null, { status: 204 });
      return new Response(JSON.stringify(me), { headers: { "Content-Type": "application/json" } });
    }),
  );
  return sent;
}

const ME: GitHubMe = {
  available: true,
  callback: "https://scope.example/api/v1/access/me/github/callback",
  apps: [
    { id: 77, slug: "kubescope-me", owner: "me", ready: true, login: "octo", linkedAt: "2026-12-17T03:00:00Z" },
    { id: 78, slug: "kubescope-org", owner: "my-org", ready: true },
    { id: 79, slug: "kubescope-old", owner: "old-org", ready: false },
  ],
};

describe("GitHub 계정", () => {
  it("앱마다 이은 계정을 보이고, 잇기는 지금 화면으로 돌아오게 GitHub 로 간다", async () => {
    const sent = stub(ME);
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, href: "http://test.local/access?view=mine&github=denied", assign });
    const user = userEvent.setup();
    renderApp(<GitHubAccounts />, "/access?view=mine&github=denied");
    expect(await screen.findByText("GitHub 계정 1개")).toBeInTheDocument();
    expect(screen.getByText(/GitHub 에서 허락하지 않아/)).toBeInTheDocument();
    expect(within(screen.getByLabelText("me 의 GitHub App")).getByText("@octo")).toBeInTheDocument();
    expect(within(screen.getByLabelText("old-org 의 GitHub App")).getByText(/관리자가 이 앱의 계정 연결을 아직 켜지 않았습니다/)).toBeInTheDocument();
    expect(within(screen.getByLabelText("old-org 의 GitHub App")).queryByRole("button")).toBeNull();

    await user.click(within(screen.getByLabelText("my-org 의 GitHub App")).getByRole("button", { name: "GitHub 계정 잇기" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://github.com/login/oauth/authorize?state=s"));
    expect(sent[0]).toEqual({ method: "POST", path: "/access/me/github/78/link", body: { returnTo: "/access?view=mine" } });

    await user.click(screen.getByRole("button", { name: "@octo 연결 끊기" }));
    await user.click(screen.getByRole("button", { name: "연결 끊기" }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ method: "DELETE", path: "/access/me/github/77" }));
  });

  it("앱이 없으면 이을 계정이 없는 까닭을 보인다", async () => {
    stub({ available: true, callback: "", apps: [] });
    renderApp(<GitHubAccounts />, "/access?view=mine");
    expect(await screen.findByText(/아직 연결된 GitHub App 이 없어/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /잇기/ })).toBeNull();
  });
});
