import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/utils";
import AuditPage from "./AuditPage";

const ME = { root: true, user: "boss", catalog: [], live: true };
const DIR = { units: [], users: [], groups: [], grants: [] };
const Q = {
  seq: 9,
  at: "2026-12-04T05:00:00Z",
  question: 41,
  actorId: "u1",
  actor: "김서연",
  actorLogin: "kim",
  actorNow: "김서연",
  channel: "r1",
  channelName: "Deployment web",
  room: true,
  text: "왜 재시작해?",
  about: { about_kind: "Pod", about_namespace: "demo", about_name: "web-x" },
  outcome: "allowed",
  reason: "",
  answeredAt: "2026-12-04T05:00:14Z",
  mcpCalls: 1,
  run: {
    result: "answer",
    seconds: 14.2,
    costUsd: 0.0123,
    llmCalls: 3,
    toolCalls: 2,
    model: "claude-sonnet",
    stoppedBy: "done",
    tools: [
      {
        tool: "k8s__get_events",
        args: { namespace: "demo" },
        status: "ok",
        ms: 80,
      },
      {
        tool: "loki__search_logs",
        args: { namespace: "kube-system" },
        status: "denied",
        ms: 0,
      },
    ],
    denied: ["loki__search_logs"],
  },
};
const MCP = {
  seq: 10,
  at: "2026-12-04T05:00:05Z",
  actorId: "u1",
  actor: "김서연",
  actorLogin: "chatbot:question/41",
  actorNow: "김서연",
  action: "mcp.tool",
  target: "list_resources",
  outcome: "allowed",
  detail: { namespace: "demo" },
  reason: "",
};

const SUMMARY = {
  from: "2026-12-17T00:00:00.000Z",
  bucketSeconds: 86400,
  total: 42,
  denied: 3,
  people: 2,
  types: [
    { key: "chatbot", total: 5, denied: 0 },
    { key: "access", total: 4, denied: 2 },
    { key: "terminal", total: 9, denied: 1 },
  ],
  buckets: [{ at: "2026-12-23T00:00:00.000Z", total: 30, denied: 3 }],
  actors: [{ id: "u1", name: "김서연", login: "kim", total: 30, denied: 2, last: "2026-12-23T05:00:00Z" }],
  notable: [{ ...MCP, seq: 11, action: "grant.create", target: "g1", outcome: "denied", reason: "forbidden", actorLogin: "kim" }],
};

function setup(path: string) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), "http://x");
      asked.push(u.pathname + u.search);
      const body: Record<string, unknown> = {
        "/api/v1/access/me": ME,
        "/api/v1/access/directory": DIR,
        "/api/v1/channels": { items: [] },
        "/api/v1/access/audit/questions": { items: [Q], next: 0 },
        "/api/v1/access/audit": { items: [MCP], next: 0 },
        "/api/v1/access/audit/summary": SUMMARY,
      };
      return new Response(JSON.stringify(body[u.pathname] ?? {}), {
        status: u.pathname in body ? 200 : 404,
      });
    }),
  );
  renderApp(<AuditPage />, path);
  return { asked, user: userEvent.setup() };
}

afterEach(() => vi.unstubAllGlobals());

describe("AuditPage", () => {
  it("챗봇 질문: 열 제목이 있는 표, 비용·시간·도구 호출, 펼치면 도구 호출 하나씩", async () => {
    const { user } = setup("/audit?kind=questions");
    const table = await screen.findByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent)
        .slice(1),
    ).toEqual(["시각", "사람", "질문", "도구 · 비용", "결과"]);
    const row = within(table).getAllByRole("row")[1] as HTMLElement;
    expect(row.textContent).toContain("왜 재시작해?");
    expect(row.textContent).toContain("Deployment web 질문방 · Pod demo/web-x 보던 중");
    expect(row.textContent).toContain("2회 · $0.0123막음 1");
    expect(row.textContent).toContain("답함");
    await user.click(within(row).getByRole("button", { name: "자세히 보기" }));
    expect(screen.getByText("LLM 호출").nextSibling?.textContent).toBe("3회");
    expect(screen.getByText("걸린 시간", { selector: "dt" }).nextSibling?.textContent).toBe("14초");
    expect(screen.getByText("권한 밖이라 막음")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "이 질문으로 부른 MCP 호출 보기" })
        .getAttribute("href"),
    ).toBe("/audit?kind=mcp&q=chatbot%3Aquestion%2F41");
  });

  it("MCP 호출: 질문 토큰으로 부른 것은 챗봇과 질문 번호, 묻는 사람으로 보인다", async () => {
    const { asked } = setup("/audit?kind=mcp&q=chatbot:question/41");
    const table = await screen.findByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent)
        .slice(1),
    ).toEqual(["시각", "부른 주체", "도구", "인자", "결과"]);
    expect(table.textContent).toContain("챗봇 · 질문 #41");
    expect(table.textContent).toContain("김서연 의 권한으로");
    expect(table.textContent).toContain("namespace=demo");
    expect(
      asked.some(
        (u) =>
          u.startsWith("/api/v1/access/audit?") &&
          u.includes("type=mcp") &&
          u.includes("q=chatbot"),
      ),
    ).toBe(true);
  });

  it("터미널: kubectl 줄, kubectl 요청, 노드 셸 명령이 어디서 무엇을 쳤는지와 함께 보인다", async () => {
    const base = {
      actorId: "u1",
      actor: "김서연",
      actorLogin: "kim",
      actorNow: "김서연",
      outcome: "allowed",
      reason: "",
      at: "2026-12-04T05:00:00Z",
    };
    const rows = [
      {
        ...base,
        seq: 1,
        action: "terminal.command",
        target: "kubectl",
        detail: { session: "s1", command: "kubectl delete pod web-1" },
      },
      {
        ...base,
        seq: 2,
        action: "terminal.api",
        target: "demo/pods/web-1",
        detail: {
          session: "s1",
          method: "DELETE",
          path: "/api/v1/namespaces/demo/pods/web-1",
          verb: "delete",
        },
      },
      {
        ...base,
        seq: 3,
        action: "node.shell.command",
        target: "kube-worker",
        detail: {
          kind: "Node",
          name: "kube-worker",
          session: "s2",
          command: "crictl ps",
        },
      },
      {
        ...base,
        seq: 2,
        action: "node.shell",
        target: "kube-worker",
        detail: { kind: "Node", name: "kube-worker", session: "s2", phase: "started", request: "r1", approvedBy: "lead" },
      },
    ];
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const u = new URL(String(input), "http://x");
        asked.push(u.pathname + u.search);
        const body: Record<string, unknown> = {
          "/api/v1/access/me": ME,
          "/api/v1/access/directory": DIR,
          "/api/v1/channels": { items: [] },
          "/api/v1/access/audit": { items: rows, next: 0 },
        };
        return new Response(JSON.stringify(body[u.pathname] ?? {}), {
          status: u.pathname in body ? 200 : 404,
        });
      }),
    );
    renderApp(<AuditPage />, "/audit?kind=terminal");
    const table = await screen.findByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent)
        .slice(1),
    ).toEqual(["시각", "사람", "어디", "한 일", "결과"]);
    expect(table.textContent).toContain("kubectl delete pod web-1");
    expect(table.textContent).toContain("kubectl → demo/pods/web-1");
    expect(table.textContent).toContain(
      "DELETE /api/v1/namespaces/demo/pods/web-1",
    );
    expect(table.textContent).toContain("노드 kube-worker");
    expect(table.textContent).toContain("crictl ps");
    // 세션마다 머리 줄: 친 명령과 바꾼 요청(DELETE) 수, 세션 기록으로 가는 링크
    expect(table.textContent).toContain("친 명령 1");
    expect(table.textContent).toContain("바꾼 요청 1");
    // 노드 셸 세션은 열게 한 승인을 함께
    expect(table.textContent).toContain("승인 lead");
    expect(within(table).getAllByRole("link", { name: "세션 기록 전체" })[0]).toHaveAttribute("href", "/audit?kind=all&session=s1");
    expect(
      asked.some(
        (u) =>
          u.startsWith("/api/v1/access/audit?") && u.includes("type=terminal"),
      ),
    ).toBe(true);
  });

  it("질문 번호가 없는 예전 질문은 '답 없음' 이 아니라 '예전 기록' 으로 보인다", async () => {
    const old = {
      ...Q,
      seq: 3,
      question: 0,
      run: null,
      answeredAt: null,
      mcpCalls: 0,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const p = new URL(String(input), "http://x").pathname;
        const body: Record<string, unknown> = {
          "/api/v1/access/me": ME,
          "/api/v1/access/directory": DIR,
          "/api/v1/access/audit/questions": { items: [old], next: 0 },
        };
        return new Response(JSON.stringify(body[p] ?? {}), {
          status: p in body ? 200 : 404,
        });
      }),
    );
    renderApp(<AuditPage />, "/audit?kind=questions");
    expect(await screen.findByText("예전 기록 (내역 없음)")).toBeTruthy();
    expect(screen.queryByText("답 없음")).toBeNull();
  });

  it("처음은 요약: 기간의 수, 종류별 수가 왼쪽 목록에, 많이 남긴 사람과 눈여겨볼 기록", async () => {
    const { asked, user } = setup("/audit");
    const cards = await screen.findByRole("list", { name: "감사 기록 요약" });
    expect(cards.textContent).toContain("42");
    expect(cards.textContent).toContain("지난 7일 · 2명");
    const kinds = screen.getByRole("tablist", { name: "감사 기록 종류" });
    expect(within(kinds).getByRole("tab", { name: "요약" })).toHaveAttribute("aria-selected", "true");
    expect(within(kinds).getByRole("tab", { name: "권한 변경" }).textContent).toBe("권한 변경24");
    const people = screen.getByRole("region", { name: "많이 남긴 사람" });
    expect(within(people).getByRole("link", { name: "김서연" })).toHaveAttribute("href", "/audit?kind=all&actor=u1");
    const notable = screen.getByRole("region", { name: "눈여겨볼 기록" });
    expect(notable.textContent).toContain("g1");
    expect(notable.textContent).toContain("거부됨");
    await user.click(screen.getByRole("radio", { name: "30일" }));
    await vi.waitFor(() =>
      expect(asked.filter((a) => a.startsWith("/api/v1/access/audit/summary"))).toHaveLength(2),
    );
    await user.click(within(kinds).getByRole("tab", { name: "터미널" }));
    expect(await screen.findByRole("region", { name: "터미널" })).toBeInTheDocument();
  });

  it("권한이 없으면 보이지 않고, 챗봇 질문 권한만 있으면 그 분류만 보인다", async () => {
    const me = ME as typeof ME & { features?: string[] };
    me.root = false;
    try {
      const first = setup("/audit");
      expect(await screen.findByText("감사 기록을 볼 권한이 없습니다")).toBeInTheDocument();
      expect(first.asked.some((u) => u.includes("/audit/summary"))).toBe(false);
      cleanup();
      me.features = ["audit.questions.view"];
      setup("/audit");
      await screen.findByRole("tablist", { name: "감사 기록 종류" });
      expect(await within(screen.getByRole("tablist", { name: "감사 기록 종류" })).findAllByRole("tab")).toHaveLength(1);
    } finally {
      me.root = true;
      delete me.features;
    }
  });
});
