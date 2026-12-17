import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import type { BotState } from "../../api/types";
import { ErrorState } from "../../components/States";
import { renderApp } from "../../test/utils";
import { BotNotice } from "./BotNotice";

afterEach(() => vi.unstubAllGlobals());

function stub(bot: BotState | undefined, root: boolean) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://test.local").pathname.replace("/api/v1", "");
      const body = path === "/channels" ? { items: [], ...(bot ? { bot } : {}) } : { root, units: [] };
      return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    }),
  );
}

describe("챗봇 연결 안내", () => {
  it("토큰이 없으면 까닭과, 최고 관리자에게는 토큰 만들기", async () => {
    stub({ configured: false, seenAt: null, online: false }, true);
    renderApp(<BotNotice what="질문" />);
    expect(await screen.findByText(/챗봇이 연결돼 있지 않아 질문을 처리할 곳이 없습니다/)).toBeTruthy();
    expect(await screen.findByRole("link", { name: "받는 토큰 만들기" })).toHaveAttribute("href", "/channels/unsorted?tab=settings");
  });

  it("끊긴 지 오래면 언제부터인지, 관리자가 아니면 요청하라고", async () => {
    stub({ configured: true, seenAt: new Date(Date.now() - 20 * 60_000).toISOString(), online: false }, false);
    renderApp(<BotNotice what="질문" />);
    expect(await screen.findByText(/전부터 응답하지 않습니다/)).toBeTruthy();
    expect(screen.getByText(/관리자에게 챗봇 연결을 요청하세요/)).toBeTruthy();
  });

  it("연결돼 있거나 상태를 모르면 아무것도 보이지 않는다", async () => {
    stub({ configured: true, seenAt: new Date().toISOString(), online: true }, true);
    const first = renderApp(<BotNotice what="질문" />);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/챗봇이/)).toBeNull();
    first.unmount();
    stub(undefined, true);
    renderApp(<BotNotice what="질문" />);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/챗봇이/)).toBeNull();
  });
});

describe("오류 화면", () => {
  it("권한이 없으면 빨간 실패 대신 권한 안내, 다시 시도는 없다", () => {
    renderApp(<ErrorState error={new ApiError(403, "forbidden", "보안 화면을 볼 권한이 없습니다")} onRetry={() => undefined} />);
    expect(screen.getByText("볼 권한이 없습니다")).toBeTruthy();
    expect(screen.getByRole("link", { name: "내 권한 보기" })).toHaveAttribute("href", "/access?view=mine");
    expect(screen.queryByRole("button", { name: /다시 시도/ })).toBeNull();
  });

  it("그 밖의 오류는 그대로 실패와 다시 시도", () => {
    renderApp(<ErrorState error={new ApiError(500, "internal", "깨짐")} onRetry={() => undefined} />);
    expect(screen.getByText("불러오지 못했습니다")).toBeTruthy();
    expect(screen.getByRole("button", { name: /다시 시도/ })).toBeTruthy();
  });
});
