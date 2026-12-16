import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { Channel, Fix } from "../../api/types";
import { renderApp } from "../../test/utils";
import FixesPage from "./FixesPage";

const DEMO: Channel = { id: "c1", unit: "team", name: "demo 알림", description: "", unread: 0, firing: 0, canManage: false, canAsk: true, canAct: true, routes: null };
const now = new Date().toISOString();
const FIX: Fix = {
  id: "f3a9c1aa00bb", state: "ready", label: "PR 을 올릴 수 있음", terminal: false, kind: "config", incident: 812, title: "loki 메모리 한도 1Gi → 2Gi",
  reason: "OOMKilled 가 6번 났습니다", hypothesis: "메모리 한도가 작다", repo: "world-to-code/homelab", path: "apps/loki/values.yaml", branch: "fix/f3a9c1aa00bb", attempts: 1,
  targets: [{ kind: "StatefulSet", namespace: "demo", name: "loki" }], changes: ["StatefulSet demo/loki · limits.memory 1Gi → 2Gi"], impact: ["Pod 가 하나씩 다시 뜹니다"],
  history: [{ at: now, from: "", to: "queued", by: "dev" }, { at: now, from: "checking", to: "ready", note: "dry-run 통과" }, { at: now, from: "ready", to: "pr_open", note: "PR 올리기", by: "boss" }],
  createdBy: "dev", createdVia: "kubescope", createdAt: now, updatedAt: now, channel: "c1", channelName: "demo 알림",
};
const DETAIL: Fix = {
  ...FIX, diff: "--- a/values.yaml\n+++ b/values.yaml\n-  memory: 1Gi\n+  memory: 2Gi",
  message: { id: 7, source: "chatops", kind: "bot", title: "수정안", labels: {}, links: [], createdAt: now, updatedAt: now, actions: [{ id: "act_fix_pr", value: FIX.id, label: "PR 올리기" }] },
};
const DONE: Fix = { ...FIX, id: "aaaabbbbcccc", state: "merged", label: "병합됨", terminal: true, pr: 57, title: "데모 앱 재시도 줄이기", createdBy: "Slack 사용자", createdVia: "slack" };

let asked: string[] = [];
function setup(path: string) {
  asked = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const u = new URL(String(input), "http://x");
    const p = u.pathname.replace("/api/v1", "");
    asked.push(p + u.search);
    if (p === "/fixes") return new Response(JSON.stringify({ items: u.searchParams.get("open") === "true" ? [FIX] : [FIX, DONE] }));
    if (p === `/fixes/${FIX.id}`) return new Response(JSON.stringify(DETAIL));
    if (p === "/channels") return new Response(JSON.stringify({ items: [DEMO] }));
    return new Response("{}", { status: 404 });
  }));
  renderApp(
    <Routes>
      <Route path="/fixes/:id?" element={<FixesPage />} />
    </Routes>,
    path,
  );
  return userEvent.setup();
}

afterEach(() => vi.unstubAllGlobals());

describe("수정안", () => {
  it("목록은 진행 중인 것부터, 전체로 넓히면 끝난 것과 PR 번호도 보인다", async () => {
    const user = setup("/fixes");
    const list = await screen.findByRole("list", { name: "수정안 목록" });
    expect(within(list).getByText(FIX.title)).toBeInTheDocument();
    expect(within(list).getByText("dev · KubeScope")).toBeInTheDocument();
    expect(within(list).queryByText(DONE.title)).not.toBeInTheDocument();
    expect(asked).toContain("/fixes?open=true");
    await user.click(screen.getByRole("button", { name: "전체" }));
    expect(await screen.findByText(DONE.title)).toBeInTheDocument();
    expect(screen.getByText("#57")).toBeInTheDocument();
    expect(screen.getByText("Slack 사용자")).toBeInTheDocument();
  });

  it("상세는 누가 언제 만들었는지, 바뀌는 줄, 기록, 진행 글의 버튼을 보여 준다", async () => {
    const user = setup(`/fixes/${FIX.id}`);
    expect(await screen.findByRole("heading", { name: FIX.title })).toBeInTheDocument();
    expect(screen.getByText("dev · KubeScope")).toBeInTheDocument();
    expect(screen.getByText("OOMKilled 가 6번 났습니다")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /demo 알림 에서 보기/ })).toHaveAttribute("href", "/channels/c1");
    expect(await screen.findByRole("button", { name: "PR 올리기" })).toBeEnabled();

    await user.click(screen.getByRole("tab", { name: "Diff" }));
    const diff = screen.getByLabelText("바뀌는 줄");
    expect(within(diff).getByText("+  memory: 2Gi", { normalizer: (s) => s })).toHaveAttribute("data-diff", "add");
    expect(within(diff).getByText("-  memory: 1Gi", { normalizer: (s) => s })).toHaveAttribute("data-diff", "del");

    await user.click(screen.getByRole("tab", { name: "기록" }));
    const history = screen.getByRole("list", { name: "수정안 기록" });
    expect(within(history).getByText("dry-run 통과")).toBeInTheDocument();
    expect(within(history).getByText("PR 올리기 · boss 님")).toBeInTheDocument();
    expect(within(history).getByText("dev 님")).toBeInTheDocument();
  });

  it("볼 수 없는 수정안은 목록으로 돌아갈 길을 준다", async () => {
    setup("/fixes/000000000000");
    expect(await screen.findByText("수정안을 볼 수 없습니다")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /수정안 목록/ })).toHaveAttribute("href", "/fixes");
  });
});
