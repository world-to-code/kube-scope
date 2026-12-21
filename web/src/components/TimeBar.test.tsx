import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp, stubFetch } from "../test/utils";
import { TimeBar } from "./TimeBar";

// 기본은 접힌 상태다. 조작을 보는 시험은 펼쳐 둔 상태에서 시작한다.
beforeEach(() => {
  localStorage.setItem("kubescope.timebar.open", "1");
  localStorage.setItem("kubescope.moments.expanded", "1");
});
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
    expect(screen.queryByRole("button", { name: "지금" })).toBeNull();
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
    expect(screen.getByRole("button", { name: "지금" })).toBeInTheDocument();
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

  it("URL 에 at 이 있으면 과거 시점으로 시작하고, 축 끝의 '지금' 이 at 을 지운다", async () => {
    stubTimeline();
    const at = new Date(Math.floor((Date.now() - 20 * 60_000) / 1000) * 1000).toISOString().replace(".000Z", "Z");
    const user = userEvent.setup();
    renderApp(<TimeBar />, `/explore?at=${at}`);
    const slider = screen.getByRole("slider", { name: "시점 선택" });
    expect(Number(slider.getAttribute("aria-valuenow"))).toBe(Date.parse(at) / 1000);
    expect(screen.getByRole("heading", { name: "시점 이동" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "지금" }));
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
    expect(screen.getByText(/막대를 누르면 그때의 화면을/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "시점 이동 접기" }));
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("과거를 보는 중에도 접을 수 있고, 접은 줄에서 문제 시점을 오간다", async () => {
    stubTimeline();
    const user = userEvent.setup();
    renderApp(<TimeBar />, "/explore");
    const prev = screen.getByRole("button", { name: "이전 문제 시점" });
    await waitFor(() => expect(prev).toBeEnabled());
    await user.click(prev);
    await waitFor(() => expect(atOf()).not.toBeNull());
    const first = atOf();
    await user.click(screen.getByRole("button", { name: "시점 이동 접기" }));
    expect(screen.queryByRole("slider")).toBeNull();
    await user.click(screen.getByRole("button", { name: "이전 문제 시점" }));
    await waitFor(() => expect(atOf()).not.toBe(first));
    await user.click(screen.getByRole("button", { name: "막대 펼치기" }));
    expect(screen.getByRole("slider", { name: "시점 선택" })).toBeInTheDocument();
  });

  it("그 무렵의 일은 건수만 보이고, 누르면 목록이 펼쳐진다", async () => {
    localStorage.removeItem("kubescope.moments.expanded");
    stubTimeline();
    renderApp(<TimeBar />, `/explore?at=${new Date(Date.now() - 600_000).toISOString()}`);
    const more = await screen.findByRole("button", { name: "이 무렵 일어난 일" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("checkbox", { name: "생성·삭제도 보기" })).toBeNull();
    await userEvent.setup().click(more);
    expect(screen.getByRole("checkbox", { name: "생성·삭제도 보기" })).toBeInTheDocument();
  });

  it("'이전 문제 시점' 은 경고가 있었거나 리소스가 나빠진 가장 가까운 과거 구간으로 옮긴다", async () => {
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
    expect(first - Date.parse(atOf() ?? "")).toBeLessThanOrEqual(7 * 30_000); // 경고는 7칸마다 하나
    await waitFor(() => expect(next).toBeEnabled());
  });

  describe("구간", () => {
    const base = Math.floor((Date.now() - 20 * 60_000) / 1000) * 1000;
    const iso = (ms: number) => new Date(base + ms).toISOString();
    const short = (ms: number) => iso(ms).replace(".000Z", "Z");
    const pod = { uid: "p1", kind: "Pod", namespace: "shop", name: "web-1" };

    function stubMoments() {
      const meta = { clusterId: "test", oldest: new Date(Date.now() - 26 * 3_600_000).toISOString(), newest: new Date().toISOString(), retentionDays: 14, kinds: [], namespaces: ["shop"] };
      return stubFetch({
        "/api/v1/meta": () => meta,
        "/api/v1/timeline": (url) => ({ from: url.searchParams.get("from"), to: url.searchParams.get("to"), bucketSeconds: 30, buckets: [] }),
        "/api/v1/events": () => ({ items: [{ id: "1", ts: iso(60_000), firstTs: null, count: 3, severity: "WARN", reason: "Unhealthy", message: "Readiness probe failed", component: "kubelet", object: pod }], nextCursor: null }),
        "/api/v1/changes": () => ({ items: [{ id: "9", observedAt: iso(120_400), change: "Updated", resource: pod, status: "healthy", reason: "", prevStatus: "degraded" }], nextCursor: null }),
      });
    }
    const track = () => {
      const el = screen.getByRole("slider", { name: "시점 선택" });
      el.getBoundingClientRect = () => ({ left: 0, right: 1000, width: 1000, top: 0, bottom: 74, height: 74, x: 0, y: 0, toJSON: () => ({}) });
      return el;
    };
    const clipOf = () => new URLSearchParams((screen.getByTestId("location").textContent ?? "").split("?")[1] ?? "").get("clip");

    it("빈 곳을 끌면 구간이 되고 시점은 구간의 처음으로 간다. 클릭은 시점만 옮기고 구간 밖이면 구간을 놓는다", async () => {
      stubMoments();
      renderApp(<TimeBar />, "/explore");
      const el = track();
      fireEvent.pointerDown(el, { button: 0, clientX: 600, pointerId: 1 });
      fireEvent.pointerMove(el, { clientX: 400, pointerId: 1 });
      fireEvent.pointerUp(el, { clientX: 400, pointerId: 1 });
      await waitFor(() => expect(clipOf()).not.toBeNull());
      const [from, to] = (clipOf() ?? "").split("~").map((v) => Date.parse(v));
      expect((to ?? 0) - (from ?? 0)).toBe(720_000); // 1시간의 20%
      expect(Date.parse(atOf() ?? "")).toBe(from);
      expect(await screen.findByRole("button", { name: "구간 재생" })).toBeInTheDocument();

      fireEvent.pointerDown(track(), { button: 0, clientX: 100, pointerId: 2 });
      fireEvent.pointerUp(track(), { clientX: 101, pointerId: 2 });
      await waitFor(() => expect(clipOf()).toBeNull());
      expect(Date.parse(atOf() ?? "")).toBeLessThan(from ?? 0);
    });

    it("시점만 골라도 그 무렵의 일이 나오고, 누르면 그 시각과 리소스로 간다", async () => {
      const { calls } = stubMoments();
      const user = userEvent.setup();
      renderApp(<TimeBar />, `/explore?namespace=shop&at=${short(90_000)}`);
      const row = await screen.findByRole("button", { name: /Readiness probe failed/ });
      expect(screen.getByText("경고 1건, 나빠짐 0건, 회복 1건")).toBeInTheDocument();
      const q = new URLSearchParams(calls.find((c) => c.startsWith("/api/v1/events?"))?.split("?")[1]);
      expect([q.get("severity"), q.get("namespace"), q.get("from"), q.get("to")]).toEqual(["WARN", "shop", short(30_000), short(150_000)]);
      await user.click(row);
      await waitFor(() => expect(atOf()).toBe(short(60_000)));
      expect(screen.getByTestId("location")).toHaveTextContent("uid=p1");
    });

    it("구간 재생은 일이 있었던 시각을 차례로 따라가고 끝에서 멈춘다", async () => {
      stubMoments();
      const user = userEvent.setup();
      renderApp(<TimeBar />, `/explore?at=${short(0)}&clip=${short(0)}~${short(180_000)}`);
      await screen.findByRole("button", { name: /Readiness probe failed/ });
      await user.selectOptions(screen.getByRole("combobox", { name: "재생 속도" }), "빠르게");
      await user.click(screen.getByRole("button", { name: "구간 재생" }));
      await waitFor(() => expect(atOf()).toBe(short(60_000)), { timeout: 2000 });
      await waitFor(() => expect(atOf()).toBe(short(121_000)), { timeout: 2000 }); // 120.4초 → 반영된 다음 초
      expect(screen.getByRole("button", { name: "구간 재생" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "구간 해제" }));
      await waitFor(() => expect(clipOf()).toBeNull());
      expect(atOf()).toBe(short(121_000));
    });
  });
});
