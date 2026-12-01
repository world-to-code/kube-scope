import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/utils";
import { ConfigValueView } from "./ConfigValue";

afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const VALUE = { value: "level: debug", binary: false, resourceVersion: "7", readAt: "2026-12-01T00:00:00Z" };
const view = () => renderApp(<ConfigValueView namespace="shop" name="conf" dataKey="app.yaml" />);

describe("ConfigValueView", () => {
  it("누르기 전에는 읽지 않고, 숨기면 값이 사라지고, 다시 열면 새로 읽는다", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json(VALUE));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    view();
    expect(fetch).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "app.yaml 지금 값 보기" }));
    expect(await screen.findByText("level: debug")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      "/api/v1/live/configmaps/value", // 키 이름은 주소에 넣지 않는다
      expect.objectContaining({ method: "POST", cache: "no-store", body: JSON.stringify({ namespace: "shop", name: "conf", key: "app.yaml" }) }),
    );

    await user.click(screen.getByRole("button", { name: "app.yaml 값 숨기기" }));
    expect(screen.queryByText("level: debug")).toBeNull();
    await user.click(screen.getByRole("button", { name: "app.yaml 지금 값 보기" }));
    await screen.findByText("level: debug");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("거부한 이유를 보여 준다", async () => {
    vi.stubGlobal("fetch", async () => json({ error: { code: "kubernetes_forbidden", message: "RBAC 이 막았습니다" } }, 403));
    view();
    await userEvent.setup().click(screen.getByRole("button"));
    expect(await screen.findByRole("alert")).toHaveTextContent("RBAC 이 막았습니다");
  });

  it("취소한 뒤에 온 값은 보여 주지 않는다", async () => {
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (answer = resolve)));
    const user = userEvent.setup();
    view();
    await user.click(screen.getByRole("button"));
    await user.click(screen.getByRole("button", { name: "app.yaml 읽기 취소" }));
    answer(json(VALUE));
    await waitFor(() => expect(screen.getByRole("button", { name: "app.yaml 지금 값 보기" })).toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("level: debug")).toBeNull();
  });
});
