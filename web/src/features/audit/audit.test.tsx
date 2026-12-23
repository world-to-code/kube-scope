import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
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
    const { user } = setup("/audit");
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
    renderApp(<AuditPage />, "/audit");
    expect(await screen.findByText("예전 기록 (내역 없음)")).toBeTruthy();
    expect(screen.queryByText("답 없음")).toBeNull();
  });

  it("최고 관리자가 아니면 보이지 않는다", async () => {
    ME.root = false;
    setup("/audit");
    expect(
      await screen.findByText("감사 기록은 최고 관리자만 봅니다"),
    ).toBeTruthy();
    ME.root = true;
  });
});
