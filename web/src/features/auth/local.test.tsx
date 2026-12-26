import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { captureInvite, clearInvite } from "../../lib/invite";
import { renderApp } from "../../test/utils";
import { PasswordForm } from "./LocalAuth";
import { LoginGate } from "./LoginGate";

const PASSWORD = "긴 문장으로 만든 비밀번호 하나";
let sent: [string, unknown][] = [];

/** fail 을 주면 모든 변경 요청을 그 오류로 거부한다. */
function stub(fail?: [number, string, string]) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://x").pathname;
    if (init?.method !== "POST") return new Response(JSON.stringify({ enabled: true, method: "local", user: null }));
    sent.push([path, JSON.parse(String(init.body))]);
    return fail ? new Response(JSON.stringify({ error: { code: fail[1], message: fail[2] } }), { status: fail[0] }) : new Response(null, { status: 204 });
  }));
}

beforeEach(() => {
  sent = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
  clearInvite();
  window.history.replaceState(null, "", "/");
});

const gate = () =>
  renderApp(
    <LoginGate>
      <p>클러스터 화면</p>
    </LoginGate>,
  );

describe("자체 로그인", () => {
  it("아이디와 비밀번호로 로그인하고, 실패하면 이유를 알려 준다", async () => {
    stub([401, "bad_login", "아이디나 비밀번호가 맞지 않습니다"]);
    gate();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("아이디"), "kim");
    await user.type(screen.getByLabelText("비밀번호"), PASSWORD);
    await user.click(screen.getByRole("button", { name: "로그인" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("아이디나 비밀번호가 맞지 않습니다");
    expect(sent).toEqual([["/api/v1/auth/local/login", { login: "kim", password: PASSWORD }]]);
    expect(screen.queryByText("클러스터 화면")).toBeNull();
    expect(screen.getByRole("button", { name: "로그인" })).toBeEnabled();
  });

  it("눈 단추로 비밀번호를 보고 가린다", async () => {
    stub();
    gate();
    const user = userEvent.setup();
    const field = await screen.findByLabelText("비밀번호");
    expect(field).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "비밀번호 보기" }));
    expect(field).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "비밀번호 숨기기" }));
    expect(field).toHaveAttribute("type", "password");
  });

  it("초대받았으면 계정을 만들고, 잘못 적은 비밀번호는 보내지 않는다", async () => {
    window.history.replaceState(null, "", "/invite#tok");
    captureInvite();
    stub([404, "not_found", "없음"]);
    gate();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(/^아이디/), "kim");
    await user.type(screen.getByLabelText("새 비밀번호"), PASSWORD);
    await user.type(screen.getByLabelText("새 비밀번호 확인"), "x");
    await user.click(screen.getByRole("button", { name: "시작하기" }));
    expect(screen.getByRole("alert")).toHaveTextContent("두 비밀번호가 다릅니다");
    expect(sent).toEqual([]);
    await user.clear(screen.getByLabelText("새 비밀번호 확인"));
    await user.type(screen.getByLabelText("새 비밀번호 확인"), PASSWORD);
    await user.click(screen.getByRole("button", { name: "시작하기" }));
    expect(await screen.findByText(/새 링크를 요청하세요/)).toBeInTheDocument();
    expect(sent).toEqual([["/api/v1/auth/local/setup", { token: "tok", login: "kim", password: PASSWORD }]]);
    await user.click(screen.getByRole("button", { name: "이미 계정이 있습니다" }));
    expect(screen.getByRole("button", { name: "로그인" })).toBeInTheDocument();
  });

  it("비밀번호를 바꾼다", async () => {
    stub();
    const done = vi.fn();
    renderApp(<PasswordForm login="kim" onDone={done} onCancel={vi.fn()} />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("현재 비밀번호"), "old");
    await user.type(screen.getByLabelText("새 비밀번호"), PASSWORD);
    await user.type(screen.getByLabelText("새 비밀번호 확인"), PASSWORD);
    await user.click(screen.getByRole("button", { name: "바꾸기" }));
    await vi.waitFor(() => expect(done).toHaveBeenCalled());
    expect(sent).toEqual([["/api/v1/auth/local/password", { current: "old", password: PASSWORD }]]);
  });
});
