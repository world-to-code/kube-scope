import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { Channel, Fix, FixPull, FixReview, GitHubMe, FixTalk } from "../../api/types";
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
  ...FIX, diff: "--- a/values.yaml\n+++ b/values.yaml\n@@ -10,2 +10,2 @@\n resources:\n-  memory: 1Gi\n+  memory: 2Gi",
  actions: [
    { id: "act_fix_pr", value: FIX.id, label: "PR 올리기", style: "primary", confirm: { title: "PR 올리기", text: "이 수정안을 PR 로 올립니다.", ok: "확인" } },
    { id: "act_fix_discard", value: FIX.id, label: "버리기" },
  ],
  investigation: [
    { id: 3, source: "chatops", kind: "bot", title: "demo/loki 메모리 부족", body: "loki 가 OOMKilled 로 6번 다시 떴습니다", labels: {}, links: [], createdAt: now, updatedAt: now },
    { id: 4, source: "chatops", kind: "bot", title: "-", body: "상세 조사: 한도 1Gi 에서 최고 사용 990Mi", labels: {}, links: [], createdAt: now, updatedAt: now, parent: "200.1" },
  ],
};
/** 옛 챗봇: 수정안에 버튼이 없고 진행 글에만 있다 */
const LEGACY: Fix = {
  ...FIX, id: "111122223333", diff: "+a",
  message: { id: 7, source: "chatops", kind: "bot", title: "수정안", labels: {}, links: [], createdAt: now, updatedAt: now, actions: [{ id: "act_fix_pr", value: "111122223333", label: "PR 올리기" }] },
};
/** PR 을 올린 수정안: GitHub 의 실제 diff 와 줄 댓글, 차례를 읽는다 */
const PRFIX: Fix = { ...DETAIL, id: "pppp11112222", state: "pr_open", label: "PR 검토 중", pr: 57, actions: [] };
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const REVIEW: FixReview = {
  review: {
    repo: "world-to-code/homelab", number: 57, headSha: "abc1234def", readAt: now,
    files: [
      { path: "apps/loki/values.yaml", status: "modified", additions: 2, deletions: 1, patch: "@@ -10,3 +10,4 @@\n resources:\n-  memory: 1Gi\n+  memory: 2Gi\n+  cpu: 500m\n limits: {}" },
      { path: "apps/loki/big.json", status: "added", additions: 900, deletions: 0, truncated: true },
    ],
    threads: [
      { id: "T1", path: "apps/loki/values.yaml", line: 11, side: "RIGHT", resolved: false, outdated: false,
        comments: [{ id: 1, author: "kim", body: "limits 도 같이 올려 주세요", at: at(30), url: "https://github.com/c/1" }, { id: 2, author: "kube-bot", body: "올렸습니다", at: at(20), url: "" }] },
      { id: "T2", path: "apps/loki/values.yaml", line: 11, side: "LEFT", resolved: true, outdated: false, comments: [{ id: 3, author: "lee", body: "지운 줄 의견", at: at(25), url: "" }] },
      { id: "T3", path: "apps/loki/values.yaml", line: 0, side: "RIGHT", resolved: false, outdated: true, comments: [{ id: 4, author: "park", body: "예전 줄 의견", at: at(40), url: "" }] },
    ],
    events: [
      { kind: "opened", actor: "kube-bot", at: at(60), text: "본문" },
      { kind: "committed", actor: "kube-chatops", at: at(61), sha: "abc1234def", text: "memory 올리기" },
      { kind: "reviewed", actor: "kim", at: at(30), state: "COMMENTED", text: "" },
      { kind: "reviewed", actor: "kim", at: at(10), state: "CHANGES_REQUESTED", text: "cpu 도 봐 주세요", url: "https://github.com/r/1" },
      { kind: "merged", actor: "boss", at: at(1) },
    ],
  },
};

/** 반영했는데 나아지지 않은 두 번째 시도: 원인 분석과 다시 고치기·되돌리기·버리기 */
const RETRO: Fix = {
  ...DETAIL, id: "rrrr11112222", state: "not_improved", label: "반영했지만 나아지지 않음", pr: 58, previous: ["f3a9c1aa00bb"],
  retro: { cause: "hypothesis_wrong", causeLabel: "원인 가설이 틀림", summary: "한도를 두 배로 올렸지만 사용량도 함께 늘어 비율이 0.95 그대로입니다.",
    evidence: [{ source: "metric", summary: "0.97 → 0.95" }], recommend: "undo", recommendLabel: "지금 변경을 물리고 다르게 고치기",
    nextHypothesis: "누수가 있어 한도를 올려도 찬다", before: "최댓값 0.97", after: "최댓값 0.95", canRework: true, reworkLeft: 1 },
  actions: [
    { id: "act_fix_rework", value: "rrrr11112222", label: "다시 고치기", style: "primary", confirm: { title: "다시 고치기", text: "원인 분석을 바탕으로 새 수정안을 만듭니다.", ok: "확인" } },
    { id: "act_fix_revert", value: "rrrr11112222", label: "되돌리기" },
    { id: "act_fix_discard", value: "rrrr11112222", label: "버리기" },
  ],
};
const DONE: Fix = { ...FIX, id: "aaaabbbbcccc", state: "merged", label: "병합됨", terminal: true, pr: 57, title: "데모 앱 재시도 줄이기", createdBy: "Slack 사용자", createdVia: "slack" };

const REWRITE = { id: "act_fix_revise", value: FIX.id, label: "댓글로 다시 쓰기", confirm: { title: "댓글로 다시 쓰기", text: "고른 댓글로 초안을 다시 씁니다.", ok: "확인" } };
const TALK: FixTalk = {
  draft: "d1", open: true, manage: true,
  members: [{ id: "u-kim", name: "kim", by: "boss", at: now }],
  comments: [
    { id: 1, line: 1, path: "v.yaml", quote: "+  memory: 2Gi", body: "3Gi 로 해 주세요", author: "kim", mine: false, createdAt: now, resolved: false },
    { id: 2, parent: 1, body: "저도 같은 생각입니다", author: "lee", mine: false, createdAt: now, resolved: false },
    { id: 3, path: "v.yaml", quote: "+  cpu: 1", body: "지난 초안의 의견", author: "lee", mine: true, createdAt: now, resolved: false,
      reply: { done: false, text: "허용 범위 밖입니다", round: 1, at: new Date(Date.now() + 1000).toISOString() } },
  ],
};
let talk: FixTalk | null = null;
let shown: Fix = DETAIL;
let asked: string[] = [];
let posted: { path: string; body: unknown }[] = [];
let pull: FixPull = { pull: null, reason: "no_pr" };
let review: FixReview = REVIEW;
let githubMe: GitHubMe | null = null;
function setup(path: string) {
  asked = [];
  posted = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input), "http://x");
    const p = u.pathname.replace("/api/v1", "");
    asked.push(p + u.search);
    if (init?.method && init.method !== "GET") {
      posted.push({ path: init.method === "POST" ? p : `${init.method} ${p}`, body: JSON.parse(String(init.body ?? "{}")) });
      return new Response(null, { status: 204 });
    }
    if (p === "/fixes") return new Response(JSON.stringify({ items: u.searchParams.get("open") === "true" ? [FIX] : [FIX, DONE] }));
    if (p === `/fixes/${FIX.id}`) return new Response(JSON.stringify(shown));
    if (p === `/fixes/${FIX.id}/talk` && talk) return new Response(JSON.stringify(talk));
    if (p === `/fixes/${FIX.id}/people`) return new Response(JSON.stringify({ items: [{ id: "u-park", name: "park" }] }));
    if (p === `/fixes/${LEGACY.id}`) return new Response(JSON.stringify(LEGACY));
    if (p === `/fixes/${PRFIX.id}`) return new Response(JSON.stringify(PRFIX));
    if (p === `/fixes/${RETRO.id}`) return new Response(JSON.stringify(RETRO));
    if (p.endsWith("/pull")) return new Response(JSON.stringify(pull));
    if (p === `/fixes/${PRFIX.id}/review`) return new Response(JSON.stringify(review));
    if (p === "/channels") return new Response(JSON.stringify({ items: [DEMO] }));
    if (p === "/access/me/github" && githubMe) return new Response(JSON.stringify(githubMe));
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

afterEach(() => {
  vi.unstubAllGlobals();
  talk = null;
  shown = DETAIL;
});

describe("수정안", () => {
  it("목록은 진행 중인 것부터, 보기마다 개수를 보이고, 전체로 넓히면 끝난 것과 PR 번호도 보인다", async () => {
    const user = setup("/fixes");
    const list = await screen.findByRole("list", { name: "수정안 목록" });
    expect(within(list).getByText(FIX.title)).toBeInTheDocument();
    expect(within(list).getByTitle("dev (KubeScope 에서)")).toHaveTextContent("dev");
    expect(within(list).getAllByText("KubeScope 에서").length).toBeGreaterThan(0);
    expect(within(list).getByText("내 차례")).toBeInTheDocument();
    expect(within(list).getByRole("img", { name: "6단계 중 3단계 결정" })).toBeInTheDocument();
    expect(within(list).queryByText(DONE.title)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "내 차례 1" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "끝남 1" }));
    expect(await screen.findByText(DONE.title)).toBeInTheDocument();
    expect(screen.queryByText(FIX.title)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "전체 2" }));
    expect(screen.getByText(FIX.title)).toBeInTheDocument();
    expect(screen.getByText("#57")).toBeInTheDocument();
    expect(screen.getByText("Slack 사용자")).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: "수정안 찾기" }), "재시도");
    expect(screen.queryByText(FIX.title)).not.toBeInTheDocument();
    expect(screen.getByText(DONE.title)).toBeInTheDocument();
  });

  it("상세에서 할 일과 버튼을 보이고, 확인 창을 거쳐 수정안 버튼을 누른다", async () => {
    const user = setup(`/fixes/${FIX.id}`);
    const todo = await screen.findByRole("region", { name: "할 일" });
    expect(within(todo).getByText(/PR 을 올릴지 정해 주세요/)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "진행 단계" })).toBeInTheDocument();
    await user.click(await within(screen.getByRole("group", { name: "수정안 버튼" })).findByRole("button", { name: "PR 올리기" }));
    const dialog = screen.getByRole("dialog", { name: "PR 올리기" });
    expect(within(dialog).getByText("이 수정안을 PR 로 올립니다.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "확인" }));
    expect(posted).toEqual([{ path: `/fixes/${FIX.id}/act`, body: { action: "act_fix_pr" } }]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("나아지지 않았으면 원인 분석과 이어진 시도를 보이고, 확인 창을 거쳐 다시 고친다", async () => {
    const user = setup(`/fixes/${RETRO.id}`);
    const box = await screen.findByRole("region", { name: "원인 분석" });
    expect(within(box).getByText("원인 가설이 틀림")).toBeInTheDocument();
    expect(within(box).getByText("최댓값 0.97")).toBeInTheDocument();
    expect(within(box).getByText(/누수가 있어/)).toBeInTheDocument();
    expect(within(box).getByText(/남은 횟수 1/)).toBeInTheDocument();
    const chain = screen.getByRole("list", { name: "이어진 시도" });
    expect(within(chain).getByRole("link", { name: "f3a9c1aa" })).toHaveAttribute("href", "/fixes/f3a9c1aa00bb");
    expect(within(chain).getByText(/2번째 시도 · 이 수정안/)).toBeInTheDocument();
    const todo = screen.getByRole("region", { name: "할 일" });
    expect(within(todo).getByText(/다시 고칠지, 되돌릴지/)).toBeInTheDocument();
    await user.click(await within(screen.getByRole("group", { name: "수정안 버튼" })).findByRole("button", { name: "다시 고치기" }));
    await user.click(within(screen.getByRole("dialog", { name: "다시 고치기" })).getByRole("button", { name: "확인" }));
    expect(posted).toEqual([{ path: `/fixes/${RETRO.id}/act`, body: { action: "act_fix_rework" } }]);
  });

  it("채널의 챗봇 조치 승인이 없으면 버튼을 잠그고 까닭을 알려 준다", async () => {
    DEMO.canAct = false;
    try {
      setup(`/fixes/${FIX.id}`);
      const todo = await screen.findByRole("region", { name: "할 일" });
      expect(await within(todo).findByText(/‘demo 알림’ 채널의 ‘챗봇 조치 승인’ 권한이 있어야/)).toBeInTheDocument();
      expect(within(screen.getByRole("group", { name: "수정안 버튼" })).getByRole("button", { name: "버리기" })).toBeDisabled();
    } finally {
      DEMO.canAct = true;
    }
  });

  it("옛 챗봇의 수정안은 진행 글의 버튼을 쓴다", async () => {
    setup(`/fixes/${LEGACY.id}`);
    const todo = await screen.findByRole("region", { name: "할 일" });
    expect(await within(todo).findByRole("button", { name: "PR 올리기" })).toBeEnabled();
  });

  it("요약과 탭: 바뀐 파일(PR 전 초안), 조사와 검사(반영 전 조사 · 검사 · 반영 뒤 확인), 기록 · 댓글", async () => {
    const user = setup(`/fixes/${FIX.id}`);
    expect(await screen.findByRole("heading", { name: FIX.title })).toBeInTheDocument();
    expect(screen.getByText(/dev \(KubeScope 에서\)/)).toBeInTheDocument();
    expect(screen.getAllByRole("tab").map((t) => t.textContent?.trim())).toEqual(["요약", "바뀐 파일 +1 −1", expect.stringMatching(/^조사와 검사( \d+)?$/), expect.stringMatching(/^기록 · 댓글( \d+)?$/)]);
    const summary = screen.getByRole("region", { name: "요약" });
    expect(within(summary).getByText("OOMKilled 가 6번 났습니다")).toBeInTheDocument();
    expect(within(summary).getByText("Pod 가 하나씩 다시 뜹니다")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /demo 알림 에서 보기/ })).toHaveAttribute("href", "/channels/c1?message=3");
    const side = screen.getByRole("complementary", { name: "수정안 정보" });
    expect(within(side).getByText("demo/loki")).toBeInTheDocument();
    // PR 이 없으면 PR 칸을 두지 않는다 (할 일 칸이 다음 걸음을 말한다)
    expect(screen.queryByRole("region", { name: "PR · 리뷰와 검사" })).toBeNull();

    // 요약의 한 줄을 누르면 조사와 검사로 간다
    await user.click(within(summary).getByRole("button", { name: /검사 챗봇 1개 통과/ }));
    // 근거 요약이 없는 옛 수정안: 기록의 메모로 챗봇 검사를, 조사 보고서는 펼쳐서
    expect(within(screen.getByRole("region", { name: "반영 전 조사" })).getByText(/근거 요약이 없는 수정안/)).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "검사" })).getByText("dry-run 통과")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "검사" })).getByText(/PR 을 올리면 저장소 CI 와 리뷰가/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "조사 보고서 2개 보기" }));
    expect(screen.getByRole("heading", { name: "demo/loki 메모리 부족" })).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "상세 조사" })).getByText("상세 조사: 한도 1Gi 에서 최고 사용 990Mi")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /바뀐 파일/ }));
    expect(asked.some((a) => a.endsWith("/review"))).toBe(false); // PR 이 없으면 읽지 않는다
    expect(screen.getByText(/PR 을 올리기 전 챗봇이 만든 초안입니다/)).toBeInTheDocument();
    const diff = screen.getByLabelText("바뀌는 줄");
    const added = diff.querySelector('[data-diff="add"]');
    expect(added?.textContent).toBe("+  memory: 2Gi");
    // 초안도 문법 색 (values.yaml)
    await vi.waitFor(() => expect(within(diff).getAllByText("memory")[0]).toHaveClass("text-accent"));

    await user.click(screen.getByRole("tab", { name: /^기록 · 댓글/ }));
    const log = screen.getByRole("list", { name: "진행 기록" });
    expect(within(log).getByText("dry-run 통과")).toBeInTheDocument();
    expect(within(log).getByText("boss")).toBeInTheDocument();
  });

  it("PR 을 올린 뒤: GitHub 의 실제 diff 에 줄 댓글 스레드, 타임라인에 PR 의 일. 스레드를 누르면 그 줄로", async () => {
    const user = setup(`/fixes/${PRFIX.id}?tab=log`);
    const log = await screen.findByRole("list", { name: "진행 기록" });
    expect(await within(log).findByText("님이 수정을 요청했습니다")).toBeInTheDocument();
    expect(within(log).getByText("cpu 도 봐 주세요")).toBeInTheDocument();
    expect(within(log).getByText("님이 병합했습니다")).toBeInTheDocument();
    expect(within(log).getByText("memory 올리기")).toBeInTheDocument();
    // 줄 댓글만 단 빈 리뷰는 스레드로 보이므로 따로 두지 않는다
    expect(within(log).queryByText("님이 리뷰 의견을 남겼습니다")).not.toBeInTheDocument();
    expect(within(log).getAllByText("님이 줄 댓글을 달았습니다")).toHaveLength(3);
    expect(screen.getByRole("tab", { name: "바뀐 파일 2 · +902 −1" })).toBeInTheDocument();

    const [jump] = within(log).getAllByRole("button", { name: "apps/loki/values.yaml:11" });
    if (!jump) throw new Error("스레드 단추 없음");
    await user.click(jump);
    expect(screen.getByRole("tab", { name: /바뀐 파일/ })).toHaveAttribute("aria-selected", "true");
    const table = screen.getByRole("table", { name: "apps/loki/values.yaml 바뀐 줄" });
    // 새 쪽 11줄(memory: 2Gi) 아래에 kim 의 스레드, 지운 쪽 11줄(memory: 1Gi) 아래에 해결된 스레드
    const rows = within(table).getAllByRole("row");
    const added = rows.findIndex((r) => r.textContent?.includes("memory: 2Gi"));
    expect(rows[added + 1]?.textContent).toContain("limits 도 같이 올려 주세요");
    expect(rows[added + 1]?.textContent).toContain("올렸습니다");
    const removed = rows.findIndex((r) => r.textContent?.includes("memory: 1Gi"));
    expect(rows[removed + 1]?.textContent).toContain("해결됨");
    expect(rows[removed + 1]?.querySelector("ol")).toBeNull(); // 해결된 것은 접는다 (한 줄 요약만)
    expect(screen.getByText("지금 diff 에 없는 줄의 댓글")).toBeInTheDocument();
    expect(screen.getByText("예전 줄 의견")).toBeInTheDocument();
    expect(screen.getByText(/GitHub 이 이 파일의 바뀐 줄을 주지 않았습니다/)).toBeInTheDocument();

    // 봤음으로 표시하면 접고, 기억한다
    const file = screen.getByRole("region", { name: "apps/loki/values.yaml" });
    await user.click(within(file).getByRole("checkbox", { name: "봤음" }));
    expect(within(file).queryByRole("table")).not.toBeInTheDocument();
    expect(localStorage.getItem(`kubescope.fix.viewed.${PRFIX.id}`)).toContain("apps/loki/values.yaml@abc1234def");
    expect(screen.getByText("봤음 1/2")).toBeInTheDocument();
    localStorage.clear();
  });

  it("검사 칸은 챗봇 검사와 PR 의 CI(같은 이름은 하나로)·리뷰를 보여 준다", async () => {
    pull = {
      pull: {
        repo: "world-to-code/homelab", number: 57, title: "loki 메모리 한도 올리기", url: "https://github.com/world-to-code/homelab/pull/57", state: "open", draft: false, author: "kube-bot",
        reviews: [{ author: "boss", state: "APPROVED" }, { author: "dev", state: "CHANGES_REQUESTED" }],
        checks: [
          { name: "lint", status: "completed", conclusion: "success", url: "https://github.com/x/runs/1" },
          { name: "test", status: "in_progress", conclusion: "", url: "" },
          { name: "build", status: "completed", conclusion: "failure", url: "" },
          { name: "lint", status: "completed", conclusion: "success", url: "" },
        ],
        readAt: now,
      },
    };
    setup(`/fixes/${PRFIX.id}?tab=checks`);
    const checks = await screen.findByRole("region", { name: "검사" });
    expect(await within(checks).findByText("CI 3개 중 1개 실패")).toBeInTheDocument();
    // 통과한 것은 접고, 실패·도는 중만 먼저
    expect(within(checks).getByText("도는 중")).toBeInTheDocument();
    expect(within(checks).getByText("실패")).toBeInTheDocument();
    expect(within(checks).queryByRole("link", { name: "lint" })).toBeNull();
    await userEvent.setup().click(within(checks).getByRole("button", { name: "검사 3개 모두 보기" }));
    expect(within(checks).getByRole("link", { name: "lint" })).toHaveAttribute("href", "https://github.com/x/runs/1");
    expect(within(checks).getByText("boss 승인 · dev 수정 요청")).toBeInTheDocument();
  });

  it("옆 칸은 저장소 주인의 앱으로 이은 GitHub 계정을 보이고, 없으면 잇기 버튼을 둔다", async () => {
    githubMe = { available: true, callback: "", apps: [{ id: 1, slug: "mine", owner: "someone", ready: true, login: "me-personal" }, { id: 2, slug: "org", owner: "World-To-Code", ready: true, login: "octo" }] };
    try {
      setup(`/fixes/${PRFIX.id}`);
      const side = await screen.findByRole("complementary", { name: "수정안 정보" });
      expect(await within(side).findByText("@octo")).toBeInTheDocument();
      githubMe = { available: true, callback: "", apps: [{ id: 2, slug: "org", owner: "world-to-code", ready: true }] };
      cleanup();
      setup(`/fixes/${PRFIX.id}`);
      expect(await within(await screen.findByRole("complementary", { name: "수정안 정보" })).findByRole("button", { name: "GitHub 계정 잇기" })).toBeInTheDocument();
    } finally {
      githubMe = null;
    }
  });

  it("GitHub 계정을 이었으면 줄 댓글·리뷰·답글·해결·전체 댓글을 내 이름으로 보낸다", async () => {
    localStorage.clear();
    githubMe = { available: true, callback: "", apps: [{ id: 2, slug: "org", owner: "world-to-code", ready: true, login: "octo" }] };
    const user = userEvent.setup();
    try {
      setup(`/fixes/${PRFIX.id}?tab=files`);
      // c: 지금 파일의 첫 바뀐 줄(옛 11번)에 댓글 칸, Esc 로 닫기
      await screen.findByRole("button", { name: "새 12번 줄에 댓글" });
      await user.keyboard("c");
      expect(screen.getByRole("textbox", { name: "apps/loki/values.yaml 11번 줄 댓글" })).toHaveFocus();
      await user.keyboard("{Escape}");
      // 새 12번 줄(cpu)에 바로 달기
      await user.click(await screen.findByRole("button", { name: "새 12번 줄에 댓글" }));
      await user.type(screen.getByRole("textbox", { name: "apps/loki/values.yaml 12번 줄 댓글" }), "cpu 는 왜?");
      await user.click(screen.getByRole("button", { name: "바로 달기" }));
      await vi.waitFor(() => expect(posted.at(-1)).toEqual({ path: `/fixes/${PRFIX.id}/review/comment`, body: { head: "abc1234def", comment: { path: "apps/loki/values.yaml", line: 12, side: "RIGHT", body: "cpu 는 왜?" } } }));

      // 지운 줄(옛 11번)은 리뷰에 넣어 두었다가 판정과 함께
      await user.click(screen.getByRole("button", { name: "옛 11번 줄에 댓글" }));
      await user.type(screen.getByRole("textbox", { name: "apps/loki/values.yaml 11번 줄 댓글" }), "1Gi 는 부족");
      await user.click(screen.getByRole("button", { name: "리뷰에 넣기" }));
      expect(screen.getByText("보내기 전")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "리뷰 마치기 (1)" }));
      const panel = screen.getByRole("region", { name: "리뷰 마치기" });
      await user.click(within(panel).getByRole("radio", { name: /수정 요청/ }));
      await user.type(within(panel).getByRole("textbox", { name: "리뷰 의견" }), "한도를 다시 보세요");
      await user.click(within(panel).getByRole("button", { name: "리뷰 보내기" }));
      await vi.waitFor(() =>
        expect(posted.at(-1)).toEqual({
          path: `/fixes/${PRFIX.id}/review/submit`,
          body: { head: "abc1234def", event: "REQUEST_CHANGES", body: "한도를 다시 보세요", comments: [{ path: "apps/loki/values.yaml", line: 11, side: "LEFT", body: "1Gi 는 부족" }] },
        }),
      );
      expect(screen.queryByText("보내기 전")).toBeNull();

      // 스레드: 답글은 첫 댓글에, 해결은 스레드에
      const thread = document.getElementById("thread-T1") as HTMLElement;
      await user.click(within(thread).getByRole("button", { name: "답글 달기…" }));
      await user.type(within(thread).getByRole("textbox", { name: "답글" }), "확인했습니다");
      await user.click(within(thread).getByRole("button", { name: "답글 달기" }));
      await vi.waitFor(() => expect(posted.at(-1)).toEqual({ path: `/fixes/${PRFIX.id}/review/reply`, body: { replyTo: 1, body: "확인했습니다" } }));
      await user.click(within(thread).getByRole("button", { name: "해결로 표시" }));
      await vi.waitFor(() => expect(posted.at(-1)).toEqual({ path: `/fixes/${PRFIX.id}/review/resolve`, body: { thread: "T1" } }));

      // 대화 탭의 전체 댓글
      await user.click(screen.getByRole("tab", { name: /^기록 · 댓글/ }));
      await user.type(await screen.findByRole("textbox", { name: "PR 에 댓글" }), "좋습니다");
      await user.click(screen.getByRole("button", { name: "댓글 남기기" }));
      await vi.waitFor(() => expect(posted.at(-1)).toEqual({ path: `/fixes/${PRFIX.id}/review/note`, body: { body: "좋습니다" } }));
    } finally {
      githubMe = null;
      localStorage.clear();
    }
  });

  it("바뀐 파일: 문법 색, 단축키로 파일·스레드 옮기기와 봤음, ? 로 단축키 표", async () => {
    localStorage.clear();
    const user = setup(`/fixes/${PRFIX.id}?tab=files`);
    const table = await screen.findByRole("table", { name: "apps/loki/values.yaml 바뀐 줄" });
    // YAML 열쇠는 편집기와 같은 색
    await vi.waitFor(() => expect(within(table).getAllByText("memory")[0]).toHaveClass("text-accent"));

    await user.keyboard("?");
    const keys = screen.getByRole("dialog", { name: "단축키" });
    expect(within(keys).getByText("다음 · 이전 파일")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "단축키" })).toBeNull();

    const first = screen.getByRole("region", { name: "apps/loki/values.yaml" });
    const second = screen.getByRole("region", { name: "apps/loki/big.json" });
    expect(first).toHaveAttribute("aria-current", "true");
    await user.keyboard("j");
    expect(second).toHaveAttribute("aria-current", "true");
    await user.keyboard("v");
    expect(screen.getByText("봤음 1/2")).toBeInTheDocument();
    await user.keyboard("k");
    expect(first).toHaveAttribute("aria-current", "true");

    // n: 안 풀린 줄 댓글로 (해결된 T2 는 건너뜀)
    await user.keyboard("n");
    await user.keyboard("n");
    expect(first).toHaveAttribute("aria-current", "true");
    // 계정을 잇지 않았으면 c 는 안내만
    await user.keyboard("c");
    expect(screen.getByText("GitHub 계정을 이으면 댓글을 쓸 수 있습니다.")).toBeInTheDocument();
    localStorage.clear();
  });

  it("GitHub 계정을 잇지 않았으면 쓰는 칸이 없다", async () => {
    setup(`/fixes/${PRFIX.id}?tab=files`);
    await screen.findByRole("table", { name: "apps/loki/values.yaml 바뀐 줄" });
    expect(screen.queryByRole("button", { name: /줄에 댓글/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /리뷰 마치기/ })).toBeNull();
  });

  it("PR 을 읽지 못하면 까닭을 알리고 초안을 보인다", async () => {
    pull = { pull: null, reason: "not_linked" };
    review = { review: null, reason: "not_linked" };
    try {
      const user = setup(`/fixes/${PRFIX.id}?tab=checks`);
      expect(await screen.findByText(/GitHub App 을 연결하지 않아 CI 와 리뷰를/)).toBeInTheDocument();
      await user.click(screen.getByRole("tab", { name: "요약" }));
      expect(within(screen.getByRole("region", { name: "요약" })).getByText(/CI 읽지 못함/)).toBeInTheDocument();
      await user.click(screen.getByRole("tab", { name: /바뀐 파일/ }));
      expect(await screen.findByText(/PR 의 바뀐 줄과 리뷰를 읽지 못했습니다/)).toBeInTheDocument();
      expect(screen.getByLabelText("바뀌는 줄")).toBeInTheDocument();
    } finally {
      review = REVIEW;
    }
  });

  it("볼 수 없는 수정안은 목록으로 돌아갈 길을 준다", async () => {
    setup("/fixes/000000000000");
    expect(await screen.findByText("수정안을 볼 수 없습니다")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /수정안 목록/ })).toHaveAttribute("href", "/fixes");
  });

  it("상세에 다녀와도 보던 목록 그대로이고, 대상과 채널 글로 이어진다", async () => {
    const user = setup("/fixes?view=all&namespace=demo&q=loki");
    await user.click(await screen.findByRole("link", { name: FIX.title }));
    expect(await screen.findByRole("link", { name: "demo/loki" })).toHaveAttribute("href", "/find?kind=StatefulSet&namespace=demo&name=loki");
    expect(screen.getByRole("link", { name: "loki 장애 기록" })).toHaveAttribute("href", "/incidents?namespace=demo&q=loki&span=7d");
    expect(screen.getByRole("link", { name: /demo 알림 에서 보기/ })).toHaveAttribute("href", "/channels/c1?message=3");
    await user.click(screen.getByRole("tab", { name: /기록/ }));
    await user.click(screen.getByRole("link", { name: "수정안 목록" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/fixes?view=all&namespace=demo&q=loki");
    expect(await screen.findByRole("searchbox", { name: "수정안 찾기" })).toHaveValue("loki");
  });

  it("초안의 줄에 댓글을 달고, 고른 댓글로 다시 쓰게 한다", async () => {
    talk = TALK;
    shown = { ...DETAIL, diff: "-  memory: 1Gi\n+  memory: 2Gi", actions: [...(DETAIL.actions ?? []), REWRITE] };
    const user = setup(`/fixes/${FIX.id}?tab=files`);
    await screen.findByRole("region", { name: "논의" });
    const diff = screen.getByRole("group", { name: "바뀌는 줄" });
    expect(within(diff).getByText("3Gi 로 해 주세요")).toBeInTheDocument();
    await user.click(within(diff).getByRole("button", { name: "1번째 줄에 댓글" }));
    await user.type(within(diff).getByRole("textbox", { name: "줄 댓글" }), "지금 값은 왜 1Gi 인가요");
    await user.click(within(diff).getByRole("button", { name: "댓글 달기" }));
    expect(posted).toEqual([{ path: `/fixes/${FIX.id}/comments`, body: { body: "지금 값은 왜 1Gi 인가요", line: 0, draft: "d1" } }]);

    // 할 일 칸에는 없다: 댓글을 골라야 하므로 논의 칸에서 누른다
    expect(within(screen.getByRole("group", { name: "수정안 버튼" })).queryByRole("button", { name: "댓글로 다시 쓰기" })).not.toBeInTheDocument();
    const box = screen.getByRole("region", { name: "논의" });
    expect(within(box).getByText("반영하지 않음")).toBeInTheDocument();
    // 챗봇이 이미 답한 댓글은 저절로 고르지 않는다
    expect(within(box).getByRole("checkbox", { name: /3Gi 로/ })).toBeChecked();
    expect(within(box).getByRole("checkbox", { name: /지난 초안/ })).not.toBeChecked();
    await user.click(within(box).getByRole("checkbox", { name: /지난 초안/ }));
    await user.click(within(box).getByRole("button", { name: "댓글 2개로 다시 쓰기" }));
    await user.click(within(screen.getByRole("dialog", { name: "댓글로 다시 쓰기" })).getByRole("button", { name: "확인" }));
    expect(posted[1]).toEqual({ path: `/fixes/${FIX.id}/revise`, body: { comments: [1, 3] } });
  });

  it("이름으로 찾아 초대하고 뺀다", async () => {
    talk = TALK;
    const user = setup(`/fixes/${FIX.id}`);
    const side = await screen.findByRole("region", { name: "함께 보는 사람" });
    await user.click(within(side).getByRole("button", { name: "사람 초대" }));
    await user.type(within(side).getByRole("searchbox"), "p");
    expect(asked.some((a) => a.includes("/people"))).toBe(false);
    await user.type(within(side).getByRole("searchbox"), "ark");
    await user.click(await within(side).findByRole("button", { name: "park 님 초대" }));
    await user.click(within(side).getByRole("button", { name: "kim 님 빼기" }));
    expect(posted.map((x) => x.path)).toEqual([`PUT /fixes/${FIX.id}/members/u-park`, `DELETE /fixes/${FIX.id}/members/u-kim`]);
  });

  it("새 글이 있으면 논의가 보일 때 거기까지 읽은 것으로 한 번 적는다", async () => {
    talk = TALK;
    shown = { ...DETAIL, news: 2 };
    const user = setup(`/fixes/${FIX.id}?tab=log`);
    await user.click(await screen.findByRole("tab", { name: /바뀐 파일/ }));
    const last = Math.max(...TALK.comments.map((c) => c.id));
    const round = Math.max(0, ...TALK.comments.map((c) => c.reply?.round ?? 0));
    await vi.waitFor(() => expect(posted).toEqual([{ path: `PUT /fixes/${FIX.id}/seen`, body: { comment: last, round } }]));
    await user.click(screen.getByRole("tab", { name: /^기록 · 댓글/ }));
    await user.click(screen.getByRole("tab", { name: /바뀐 파일/ }));
    expect(posted).toHaveLength(1);
  });

  it("초대만 받은 사람은 보고 댓글을 달지만 결정하지 못하고, PR 뒤에는 읽기만 한다", async () => {
    talk = { ...TALK, manage: false, members: [{ id: "me", name: "나", by: "boss", me: true, at: now }] };
    shown = { ...DETAIL, invited: true, channel: "", channelName: "", actions: [...(DETAIL.actions ?? []), REWRITE] };
    setup(`/fixes/${FIX.id}?tab=files`);
    const box = await screen.findByRole("region", { name: "논의" });
    expect(within(box).getByRole("textbox", { name: "수정안에 댓글" })).toBeInTheDocument();
    expect(within(box).queryByRole("button", { name: /다시 쓰기/ })).not.toBeInTheDocument();
    expect(await screen.findByText(/초대받은 수정안입니다/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "PR 올리기" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "논의에서 나가기" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "사람 초대" })).not.toBeInTheDocument();
  });

  it("닫힌 논의에는 쓰는 칸이 없다", async () => {
    talk = { ...TALK, open: false };
    setup(`/fixes/${FIX.id}?tab=files`);
    const box = await screen.findByRole("region", { name: "논의" });
    expect(within(box).getByText("지난 초안의 의견")).toBeInTheDocument();
    expect(within(box).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(box).queryByRole("button", { name: "답글" })).not.toBeInTheDocument();
  });
});
