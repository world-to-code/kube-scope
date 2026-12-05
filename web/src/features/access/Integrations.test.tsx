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
    expect(await screen.findByText("파드 로그·이벤트·변경 이력")).toBeInTheDocument();
    const rows = within(screen.getByRole("list", { name: "연동 목록" })).getAllByRole("listitem");
    expect(rows.map((r) => r.querySelector("span")?.textContent)).toEqual(["Tetragon", "Hubble (Cilium)", "Istio"]);
    expect(rows[0]).toHaveTextContent("켜짐");
    expect(rows[0]).not.toHaveTextContent("켜는 값");
    expect(rows[1]).toHaveTextContent("설치됨 · 꺼짐");
    expect(rows[1]).toHaveTextContent("integrations.hubble.enabled");
  });
});
