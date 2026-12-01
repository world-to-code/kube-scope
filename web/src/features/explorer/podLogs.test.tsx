import { afterEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/utils";
import { PodLogsView } from "./PodLogs";

afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const pod = { namespace: "shop", name: "web-1", uid: "p1" };
const view = () => renderApp(<PodLogsView pod={pod} containers={["app", "proxy"]} />);

describe("PodLogsView", () => {
  it("누르기 전에는 읽지 않고, 고른 조건으로 읽고, 조건을 바꾸면 지운다", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json({ text: "hello log", truncated: false, readAt: "2026-12-01T00:00:00Z" }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    view();
    await user.selectOptions(screen.getByLabelText("컨테이너"), "proxy");
    await user.click(screen.getByLabelText("재시작 전 로그"));
    expect(fetch).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "로그 보기" }));
    expect(await screen.findByText("hello log")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      "/api/v1/live/pods/logs",
      expect.objectContaining({ method: "POST", cache: "no-store", body: JSON.stringify({ ...pod, container: "proxy", previous: true, lines: 500 }) }),
    );

    await user.selectOptions(screen.getByLabelText("컨테이너"), "app");
    expect(screen.queryByText("hello log")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("잘린 로그와 빈 로그를 알린다", async () => {
    vi.stubGlobal("fetch", async () => json({ text: "", truncated: true, readAt: "2026-12-01T00:00:00Z" }));
    view();
    await userEvent.setup().click(screen.getByRole("button", { name: "로그 보기" }));
    expect(await screen.findByText("(로그가 없습니다)")).toBeInTheDocument();
    expect(screen.getByText(/1MiB를 넘어/)).toBeInTheDocument();
  });

  it("거부한 이유를 보여 준다", async () => {
    vi.stubGlobal("fetch", async () => json({ error: { code: "kubernetes_forbidden", message: "RBAC 이 막았습니다" } }, 403));
    view();
    await userEvent.setup().click(screen.getByRole("button", { name: "로그 보기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("RBAC 이 막았습니다");
  });

  it("취소한 뒤에 온 로그는 보여 주지 않는다", async () => {
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (answer = resolve)));
    const user = userEvent.setup();
    view();
    await user.click(screen.getByRole("button", { name: "로그 보기" }));
    await user.click(screen.getByRole("button", { name: "읽는 중, 취소" }));
    answer(json({ text: "late", truncated: false, readAt: "2026-12-01T00:00:00Z" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("late")).toBeNull();
  });
});
