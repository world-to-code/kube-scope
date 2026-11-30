import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp, stubFetch } from "../test/utils";
import { TimeBar } from "./TimeBar";

// 기본은 접힌 상태다. 조작을 보는 시험은 펼쳐 둔 상태에서 시작한다.
beforeEach(() => localStorage.setItem("kubescope.timebar.open", "1"));
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function stubTimeline() {
  return stubFetch({
    "/api/v1/meta": () => ({
      clusterId: "test",
      oldest: new Date(Date.now() - 26 * 3_600_000).toISOString(),
      newest: new Date().toISOString(),
      retentionDays: 14,
      kinds: [],
      namespaces: ["shop"],
    }),
    "/api/v1/timeline": (url) => {
      const from = Date.parse(url.searchParams.get("from") ?? "");
      const to = Date.parse(url.searchParams.get("to") ?? "");
      const n = Number(url.searchParams.get("buckets"));
      const bucketSeconds = Math.ceil((to - from) / 1000 / n);
      return {
        from: url.searchParams.get("from"),
        to: url.searchParams.get("to"),
        bucketSeconds,
        buckets: Array.from({ length: n }, (_, i) => ({ t: new Date(from + i * bucketSeconds * 1000).toISOString(), warnings: i % 7 === 0 ? 2 : 0, events: 3, changes: 1, bad: i % 11 === 0 ? 1 : 0 })),
      };
    },
  });
}

const atOf = () => new URLSearchParams((screen.getByTestId("location").textContent ?? "").split("?")[1] ?? "").get("at");

describe("TimeBar", () => {
  it("LIVE 로 시작하고, /timeline 을 1시간·120칸으로 묻는다", async () => {
    const { calls } = stubTimeline();
    renderApp(<TimeBar />, "/explore?namespace=shop");
    const slider = screen.getByRole("slider", { name: "시점 선택" });
    expect(slider).toHaveAttribute("aria-valuetext", "지금 (LIVE)");
    expect(screen.getByRole("button", { name: /지금 \(LIVE\)/ })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(calls.some((c) => c.startsWith("/api/v1/timeline?"))).toBe(true));
    const q = new URLSearchParams(calls.find((c) => c.startsWith("/api/v1/timeline?"))?.split("?")[1]);
    expect(q.get("buckets")).toBe("120");
    expect(q.get("namespace")).toBe("shop");
    expect(Date.parse(q.get("to") ?? "") - Date.parse(q.get("from") ?? "")).toBe(3_600_000);
  });

  it("← 로 과거로 가고(한 칸 = 30초), 멈춘 뒤 URL 의 at 에 반영된다", async () => {
    stubTimeline();
    renderApp(<TimeBar />, "/explore");
    const slider = screen.getByRole("slider", { name: "시점 선택" });
    slider.focus();
    const liveValue = Number(slider.getAttribute("aria-valuenow"));
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(Number(slider.getAttribute("aria-valuenow"))).toBe(liveValue - 60);
    expect(slider.getAttribute("aria-valuetext")).not.toBe("지금 (LIVE)");
    expect(atOf()).toBeNull(); // 아직 반영 전 (디바운스)
    await waitFor(() => expect(atOf()).not.toBeNull());
    expect(Date.parse(atOf() ?? "") / 1000).toBe(liveValue - 60);
    expect(screen.getByRole("button", { name: /지금 \(LIVE\)/ })).toHaveAttribute("aria-pressed", "false");
  });

  it("Shift+← 는 열 칸, → 로 끝에 닿거나 End 를 누르면 LIVE 로 돌아온다", async () => {
    stubTimeline();
    renderApp(<TimeBar />, "/explore");
    const slider = screen.getByRole("slider", { name: "시점 선택" });
    const liveValue = Number(slider.getAttribute("aria-valuenow"));
    fireEvent.keyDown(slider, { key: "ArrowLeft", shiftKey: true });
    expect(Number(slider.getAttribute("aria-valuenow"))).toBe(liveValue - 300);
    await waitFor(() => expect(atOf()).not.toBeNull());
    fireEvent.keyDown(slider, { key: "End" });
    expect(slider).toHaveAttribute("aria-valuetext", "지금 (LIVE)");
    await waitFor(() => expect(atOf()).toBeNull());

    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(slider).toHaveAttribute("aria-valuetext", "지금 (LIVE)");
  });

  it("URL 에 at 이 있으면 과거 시점으로 시작하고, LIVE 버튼이 at 을 지운다", async () => {
    stubTimeline();
    const at = new Date(Math.floor((Date.now() - 20 * 60_000) / 1000) * 1000).toISOString().replace(".000Z", "Z");
    const user = userEvent.setup();
    renderApp(<TimeBar />, `/explore?at=${at}`);
    const slider = screen.getByRole("slider", { name: "시점 선택" });
    expect(Number(slider.getAttribute("aria-valuenow"))).toBe(Date.parse(at) / 1000);
    expect(screen.getByRole("heading", { name: "시점 이동" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "시점 이동 접기" })).toBeNull(); // 과거를 보는 중에는 접을 수 없다
    await user.click(screen.getByRole("button", { name: /지금 \(LIVE\)/ }));
    await waitFor(() => expect(atOf()).toBeNull());
    expect(slider).toHaveAttribute("aria-valuetext", "지금 (LIVE)");
  });

  it("범위 프리셋을 바꾸면 URL 의 range 가 바뀐다", async () => {
    stubTimeline();
    const user = userEvent.setup();
    renderApp(<TimeBar />, "/explore");
    await waitFor(() => expect(screen.getByRole("radio", { name: "7일" })).toBeInTheDocument());
    await user.click(screen.getByRole("radio", { name: "6시간" }));
    expect(screen.getByTestId("location")).toHaveTextContent("range=6h");
    expect(screen.getByRole("radio", { name: "6시간" })).toHaveAttribute("aria-checked", "true");
  });

  it("LIVE 에서는 접힌 한 줄로 시작하고, '과거 시점 보기' 로 펼친다", async () => {
    localStorage.clear();
    stubTimeline();
    const user = userEvent.setup();
    renderApp(<TimeBar />, "/explore");
    expect(screen.queryByRole("slider")).toBeNull();
    await waitFor(() => expect(screen.getByText(/최근 1시간: 경고 이벤트 \d+건, 나빠진 리소스 \d+건/)).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "과거 시점 보기" }));
    expect(screen.getByRole("slider", { name: "시점 선택" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "시점 이동" })).toBeInTheDocument();
    expect(screen.getByText(/막대를 끌거나 클릭하면 그 시각의 클러스터 상태를 봅니다/)).toBeInTheDocument();
    // 안내는 닫으면 다시 나오지 않는다
    await user.click(screen.getByRole("button", { name: "안내 닫기" }));
    expect(screen.queryByText(/막대를 끌거나 클릭하면/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "시점 이동 접기" }));
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("'이전 문제 시점' 은 리소스가 나빠진 가장 가까운 과거 구간으로 옮긴다", async () => {
    stubTimeline();
    const user = userEvent.setup();
    renderApp(<TimeBar />, "/explore");
    const prev = screen.getByRole("button", { name: /이전 문제 시점/ });
    const next = screen.getByRole("button", { name: /다음 문제 시점/ });
    await waitFor(() => expect(prev).toBeEnabled());
    expect(next).toBeDisabled(); // LIVE 에서는 더 나중이 없다
    await user.click(prev);
    await waitFor(() => expect(atOf()).not.toBeNull());
    const first = Date.parse(atOf() ?? "");
    expect(first).toBeLessThan(Date.now());
    expect(Date.now() - first).toBeLessThan(11 * 30_000 + 60_000); // bad 는 11칸마다 하나
    await user.click(prev);
    await waitFor(() => expect(Date.parse(atOf() ?? "")).toBeLessThan(first));
    expect(first - Date.parse(atOf() ?? "")).toBe(11 * 30_000);
    await waitFor(() => expect(next).toBeEnabled());
  });
});
