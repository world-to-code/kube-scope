import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../../test/utils";
import ChatLinkPage from "./ChatLinkPage";

afterEach(() => vi.unstubAllGlobals());

const ACCOUNT = { provider: "slack", team: "T123", user: "U456" };

function stub(known: boolean) {
  const sent: Array<{ method: string; path: string; body: unknown }> = [];
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "http://test.local");
      const path = url.pathname.replace("/api/v1", "");
      const method = init.method ?? "GET";
      asked.push(path + url.search);
      if (method !== "GET") {
        sent.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
        return new Response(JSON.stringify({ id: "c1", ...ACCOUNT, createdAt: "2026-12-13T00:00:00Z" }));
      }
      if (path === "/chat-links/code" && known) return new Response(JSON.stringify({ ...ACCOUNT, expiresAt: "2026-12-13T00:10:00Z" }));
      return new Response(JSON.stringify({ error: { code: "not_found", message: "없음" } }), { status: 404 });
    }),
  );
  return { sent, asked };
}

describe("대화 도구 계정 연결", () => {
  it("링크의 계정을 보여 주고, 연결을 눌러야 잇는다", async () => {
    const { sent, asked } = stub(true);
    const user = userEvent.setup();
    renderApp(<ChatLinkPage />, "/link/chat?code=abc_-1");
    expect(await screen.findByText("Slack 사용자 U456 (T123) 를 이 계정에 연결")).toBeInTheDocument();
    expect(asked).toContain("/chat-links/code?code=abc_-1");
    expect(sent).toEqual([]); // 열기만 해서는 잇지 않는다
    await user.click(screen.getByRole("button", { name: "연결" }));
    await waitFor(() => expect(sent).toEqual([{ method: "POST", path: "/chat-links/claim", body: { code: "abc_-1" } }]));
    expect(await screen.findByText(/를 이 계정에 연결했습니다/)).toBeInTheDocument();
  });

  it("취소하면 잇지 않고 첫 화면으로", async () => {
    const { sent } = stub(true);
    const user = userEvent.setup();
    renderApp(<ChatLinkPage />, "/link/chat?code=abc");
    await user.click(await screen.findByRole("button", { name: "취소" }));
    expect(screen.getByTestId("location")).toHaveTextContent(/^\/$/);
    expect(sent).toEqual([]);
  });

  it("만료됐거나 없는 링크", async () => {
    stub(false);
    renderApp(<ChatLinkPage />, "/link/chat?code=gone");
    expect(await screen.findByText("쓸 수 없는 연결 링크")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "연결" })).toBeNull();
  });

  it("값이 없는 주소", () => {
    stub(false);
    renderApp(<ChatLinkPage />, "/link/chat");
    expect(screen.getByText("연결 링크가 아닙니다")).toBeInTheDocument();
  });
});
