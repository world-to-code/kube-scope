import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { renderApp, stubFetch } from "../../test/utils";
import { Integrations } from "./Integrations";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("연동", () => {
  it("켜진 것, 설치됐지만 꺼진 것, 꺼진 것과 켜는 값", async () => {
    stubFetch({
      "/api/v1/integrations": () => ({
        builtin: ["파드 로그·이벤트·변경 이력"],
        items: [
          { id: "istio", name: "Istio", state: "off", detected: false, adds: "사이드카 접근 로그", setup: "integrations.istio.enabled" },
          { id: "hubble", name: "Hubble (Cilium)", state: "available", detected: true, adds: "네트워크 흐름", setup: "integrations.hubble.enabled" },
          { id: "tetragon", name: "Tetragon", state: "on", detected: true, adds: "실행과 차단", setup: "integrations.tetragon.enabled", detail: "" },
        ],
      }),
    });
    renderApp(<Integrations />);
    expect(await screen.findByText("도구 없이 늘 되는 것: 파드 로그·이벤트·변경 이력")).toBeInTheDocument();
    const rows = within(screen.getByRole("list", { name: "연동 목록" })).getAllByRole("listitem");
    expect(rows.map((r) => r.querySelector("span")?.textContent)).toEqual(["Tetragon", "Hubble (Cilium)", "Istio"]);
    expect(rows[0]).toHaveTextContent("켜짐");
    expect(rows[0]).not.toHaveTextContent("켜는 값");
    expect(rows[1]).toHaveTextContent("설치됨 · 꺼짐");
    expect(rows[1]).toHaveTextContent("integrations.hubble.enabled");
  });

  it("바깥 연결: 챗봇이 응답하지 않으면 받는 토큰으로, GitHub 앱 문제는 확인 필요로", async () => {
    stubFetch({
      "/api/v1/integrations": () => ({ builtin: [], items: [] }),
      "/api/v1/channels": () => ({ items: [], bot: { configured: true, seenAt: null, online: false } }),
      "/api/v1/access/github": () => ({
        available: true, reason: "", permissions: {},
        apps: [{ id: 1, slug: "a", name: "a", owner: "me", url: "", installUrl: "", createdAt: "", createdBy: "", installations: [{ id: 1, account: "me", selection: "selected", url: "", suspended: false, repos: ["me/x"] }], missing: ["issues"], userLink: true }],
      }),
    });
    renderApp(<Integrations />);
    const list = await screen.findByRole("list", { name: "바깥 연결 목록" });
    const [bot, gh] = within(list).getAllByRole("listitem");
    expect(await within(bot as HTMLElement).findByText("응답 없음")).toBeInTheDocument();
    expect(bot).toHaveTextContent("한 번도 가져가지 않음");
    expect(within(bot as HTMLElement).getByRole("link", { name: "받는 토큰" })).toHaveAttribute("href", "/channels/unsorted?tab=settings");
    expect(await within(gh as HTMLElement).findByText("확인 필요")).toBeInTheDocument();
  });

  it("연동 목록과 GitHub 답을 기다리는 동안에도 바깥 연결은 보인다", async () => {
    stubFetch({
      "/api/v1/integrations": () => new Promise(() => {}),
      "/api/v1/channels": () => ({ items: [], bot: { configured: true, seenAt: null, online: true } }),
      "/api/v1/access/github": () => ({
        available: true, reason: "", permissions: {},
        apps: [{ id: 1, slug: "a", name: "a", owner: "me", url: "", installUrl: "", createdAt: "", createdBy: "", installations: [], missing: [], userLink: true, checking: true }],
      }),
    });
    renderApp(<Integrations />);
    const [bot, gh] = within(screen.getByRole("list", { name: "바깥 연결 목록" })).getAllByRole("listitem");
    expect(await within(bot as HTMLElement).findByText("연결됨")).toBeInTheDocument();
    expect(await within(gh as HTMLElement).findByText("앱 1개")).toBeInTheDocument();
    expect(gh).toHaveTextContent("확인 중");
  });
});
