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

  const answers = (...list: Response[]) => {
    const sent: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init?.body)) });
      return list[sent.length - 1] ?? json({}, 500);
    });
    return sent;
  };

  it("고친 값은 확인한 뒤 한 번 더 눌러야 바꾸고, 읽었을 때의 버전을 보낸다", async () => {
    const sent = answers(json(VALUE), json({ argocd: true, applied: false, at: "" }), json({ error: { code: "changed", message: "다시 확인하세요" } }, 409), json({ argocd: true, applied: false, at: "" }), json({ argocd: true, applied: true, at: "" }));
    const user = userEvent.setup();
    view();
    await user.click(screen.getByRole("button", { name: "app.yaml 지금 값 보기" }));
    await user.click(await screen.findByRole("button", { name: "app.yaml 값 수정" }));
    await user.click(screen.getByRole("button", { name: "확인하기" }));
    expect(screen.getByRole("alert")).toHaveTextContent("바뀐 내용이 없습니다");
    expect(sent).toHaveLength(1);

    await user.type(screen.getByLabelText("app.yaml 새 값"), "2");
    await user.click(screen.getByRole("button", { name: "확인하기" }));
    expect((await screen.findByLabelText("바꾸기 전")).textContent).toBe("level: debug");
    expect(screen.getByLabelText("바꾼 후").textContent).toBe("level: debug2");
    expect(screen.getByText(/Argo CD가 관리합니다/)).toBeInTheDocument();
    const edit = { namespace: "shop", name: "conf", key: "app.yaml", value: "level: debug2", resourceVersion: "7" };
    expect(sent[1]).toEqual({ url: "/api/v1/live/configmaps/edit", body: { ...edit, preview: true } });

    // 실패해도 고치던 값은 남는다.
    await user.click(screen.getByRole("button", { name: "값 바꾸기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("다시 확인하세요");
    expect(sent[2]?.body).toEqual(edit);
    expect(screen.getByLabelText("app.yaml 새 값")).toHaveValue("level: debug2");

    await user.click(screen.getByRole("button", { name: "확인하기" }));
    await user.click(await screen.findByRole("button", { name: "값 바꾸기" }));
    expect(await screen.findByText(/값을 바꿨습니다/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "닫기" }));
    expect(screen.queryByText(/level: debug/)).toBeNull();
    expect(sent).toHaveLength(5);
  });

  it("바이너리와 CR 줄바꿈은 고칠 수 없다", async () => {
    for (const value of [{ ...VALUE, binary: true }, { ...VALUE, value: "a\r\nb" }]) {
      answers(json(value));
      const { unmount } = view();
      await userEvent.setup().click(screen.getByRole("button", { name: "app.yaml 지금 값 보기" }));
      await screen.findByLabelText("app.yaml 값");
      expect(screen.queryByRole("button", { name: "app.yaml 값 수정" })).toBeNull();
      unmount();
    }
  });
});
