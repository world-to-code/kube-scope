import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/utils";
import SIEMPage from "./SIEMPage";

const ME = { root: true, user: "boss", catalog: [], live: true };
const ALERT = {
  id: 7,
  rule: "node-shell",
  key: "kube-master",
  severity: "high",
  title: "노드 셸 · kube-master",
  status: "open",
  firstAt: "2026-12-23T01:00:00Z",
  lastAt: "2026-12-23T01:00:00Z",
  count: 1,
  actor: "kim",
};
const EVENT = {
  seq: 31,
  at: "2026-12-23T01:00:00Z",
  source: "kubescope",
  ref: "audit_log:9",
  category: "exec",
  action: "node.shell",
  actor: "kim",
  actorKind: "user",
  node: "kube-master",
  outcome: "allowed",
  severity: "high",
  summary: "node.shell kube-master",
  detail: { phase: "started" },
};
const CMD = {
  ...EVENT,
  seq: 32,
  action: "node.shell.command",
  severity: "info",
  summary: "node.shell.command kube-master",
  detail: { command: "crictl ps" },
};
const RULES = [
  {
    id: "login-failures",
    title: "로그인 실패 반복",
    description: "같은 IP 의 실패",
    severity: "high",
    threshold: 5,
    windowSeconds: 600,
    enabled: true,
    recent: 2,
  },
  {
    id: "terminal-flagged",
    title: "터미널 이상 판단",
    description: "이상 판단",
    severity: "",
    threshold: 1,
    windowSeconds: 60,
    enabled: true,
    recent: 0,
  },
];

function setup(path: string, me = ME) {
  const asked: string[] = [];
  const posted: { path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), "http://x");
      if (init?.method === "POST") {
        posted.push({ path: u.pathname, body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify({ ...ALERT, status: "closed" }), {
          status: 200,
        });
      }
      asked.push(u.pathname + u.search);
      const body: Record<string, unknown> = {
        "/api/v1/access/me": me,
        "/api/v1/siem/alerts": { items: [ALERT], next: 0 },
        "/api/v1/siem/alerts/7": { alert: ALERT, events: [EVENT, CMD] },
        "/api/v1/siem/events": { items: [CMD], next: 0 },
        "/api/v1/siem/rules": { items: RULES },
        "/api/v1/siem/summary": { open: 2, acked: 1, high: 1, events: 40, denied: 10 },
      };
      return new Response(JSON.stringify(body[u.pathname] ?? {}), {
        status: u.pathname in body ? 200 : 404,
      });
    }),
  );
  renderApp(<SIEMPage />, path);
  return { asked, posted, user: userEvent.setup() };
}

afterEach(() => vi.unstubAllGlobals());

describe("SIEMPage", () => {
  it("경보: 링크의 경보가 펼쳐져 근거가 보이고, 메모와 함께 닫는다", async () => {
    const { asked, posted, user } = setup("/siem?alert=7");
    const table = await screen.findByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent)
        .slice(1),
    ).toEqual(["심각도", "경보", "마지막", "횟수", "상태"]);
    expect(table.textContent).toContain("노드 셸 · kube-master");
    expect(table.textContent).toContain("높음");
    // 경보 아래에 누가 · 어디서, 펼침 머리에 처음 시각
    expect(table.textContent).toContain("kim");
    const evidence = await screen.findByRole("region", { name: "근거 이벤트" });
    expect(evidence.textContent).toContain("crictl ps");
    expect(evidence.textContent).toContain("처음");
    await user.type(screen.getByLabelText("처리 메모"), "점검 작업");
    await user.click(screen.getByRole("button", { name: "닫기" }));
    await vi.waitFor(() =>
      expect(posted).toEqual([
        {
          path: "/api/v1/siem/alerts/7",
          body: { status: "closed", note: "점검 작업" },
        },
      ]),
    );
    // 링크로 열면 닫힌 경보도 보이도록 상태로 거르지 않는다
    expect(
      asked.some(
        (u) => u.startsWith("/api/v1/siem/alerts?") && u.includes("status="),
      ),
    ).toBe(false);
  });

  it("첫 줄 요약: 숫자를 누르면 그 조건으로 거른 탭이 열린다", async () => {
    const { asked, user } = setup("/siem");
    const cards = within(await screen.findByRole("list", { name: "보안 관제 요약" }));
    expect(cards.getByRole("link", { name: "열린 경보 3, 확인 전 2 · 확인함 1" })).toHaveAttribute("href", "/siem?view=alerts");
    expect(cards.getByRole("link", { name: "거부 · 24시간 10, 이벤트의 25%" })).toHaveAttribute("href", "/siem?view=events&outcome=denied&days=1");
    await user.click(cards.getByRole("link", { name: /^높음 이상 1/ }));
    await vi.waitFor(() =>
      expect(asked.some((u) => u.startsWith("/api/v1/siem/alerts?") && u.includes("severity=high") && u.includes("status=active"))).toBe(true),
    );
    await user.click(cards.getByRole("link", { name: /^거부 · 24시간/ }));
    await vi.waitFor(() =>
      expect(asked.some((u) => u.startsWith("/api/v1/siem/events?") && u.includes("outcome=denied") && u.includes("from="))).toBe(true),
    );
    expect((screen.getByLabelText("결과") as HTMLSelectElement).value).toBe("denied");
  });

  it("경보: 기본은 처리 중인 것만", async () => {
    const { asked } = setup("/siem");
    await screen.findByRole("table");
    expect(asked.some((u) => u === "/api/v1/siem/alerts?status=active")).toBe(
      true,
    );
  });

  it("경보: 상태와 심각도는 알약 단추로 고르고 바로 다시 묻는다", async () => {
    const { asked } = setup("/siem");
    await screen.findByRole("table");
    const status = screen.getByRole("radiogroup", { name: "경보 상태" });
    expect(within(status).getByRole("radio", { name: "처리 중" })).toHaveAttribute("aria-checked", "true");
    await userEvent.setup().click(within(status).getByRole("radio", { name: "닫음" }));
    await userEvent.setup().click(within(screen.getByRole("radiogroup", { name: "경보 심각도" })).getByRole("radio", { name: /높음 이상/ }));
    await waitFor(() => expect(asked.some((u) => u.startsWith("/api/v1/siem/alerts?") && u.includes("status=closed") && u.includes("severity=high"))).toBe(true));
  });

  it("이벤트: 조건을 그대로 보내고 명령을 보인다", async () => {
    const { asked, user } = setup("/siem?view=events");
    await screen.findByRole("table");
    await user.type(screen.getByLabelText("사람"), "kim");
    await user.selectOptions(screen.getByLabelText("원천"), "kubescope");
    await user.click(within(screen.getByRole("radiogroup", { name: "분류" })).getByRole("radio", { name: "터미널·셸" }));
    await user.selectOptions(screen.getByLabelText("심각도"), "high");
    await user.click(screen.getByRole("button", { name: "찾기" }));
    await vi.waitFor(() =>
      expect(
        asked.some(
          (u) =>
            u.startsWith("/api/v1/siem/events?") &&
            u.includes("actor=kim") &&
            u.includes("source=kubescope") &&
            u.includes("category=exec") &&
            u.includes("severity=high"),
        ),
      ).toBe(true),
    );
    const table = screen.getByRole("table");
    expect(table.textContent).toContain("crictl ps");
    expect(table.textContent).toContain("노드 kube-master");
    expect(table.textContent).toContain("터미널·셸");
  });

  it("규칙: 조건을 읽기 쉽게 보이고, 끄면 enabled false 를 보낸다", async () => {
    const { posted, user } = setup("/siem?view=rules");
    const table = await screen.findByRole("table");
    expect(table.textContent).toContain("10분에 5번 이상");
    expect(table.textContent).toContain("한 번");
    expect(table.textContent).toContain("판단대로");
    await user.click(
      screen.getByRole("switch", { name: "로그인 실패 반복 켜기" }),
    );
    await vi.waitFor(() =>
      expect(posted).toEqual([
        { path: "/api/v1/siem/rules/login-failures", body: { enabled: false } },
      ]),
    );
  });

  it("최고 관리자가 아니면 보이지 않는다", async () => {
    setup("/siem", { ...ME, root: false });
    expect(
      await screen.findByText("보안 관제는 최고 관리자만 봅니다"),
    ).toBeTruthy();
  });
});
