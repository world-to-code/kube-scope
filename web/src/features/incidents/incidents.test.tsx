import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { Incident, IncidentEvidence, IncidentsResponse, ResourceRef } from "../../api/types";
import { renderApp } from "../../test/utils";
import IncidentsPage from "./IncidentsPage";

const api: ResourceRef = { uid: "d", kind: "Deployment", namespace: "demo", name: "api" };
const pod: ResourceRef = { uid: "p", kind: "Pod", namespace: "demo", name: "api-7d9-x" };
const OOM: Incident = {
  id: "d@1",
  root: api,
  start: new Date(Date.now() - 47 * 60_000).toISOString(),
  end: null,
  severe: true,
  reasons: [
    { reason: "OOMKilled", resources: 1 },
    { reason: "CrashLoopBackOff", resources: 1 },
  ],
  restarts: 3,
  oomKills: 3,
  members: [{ resource: pod, start: new Date(Date.now() - 47 * 60_000).toISOString(), end: null, reasons: ["OOMKilled", "CrashLoopBackOff"], restarts: 3, oomKills: 3 }],
  memberCount: 1,
  warnings: [{ resource: pod, reason: "BackOff", message: "Back-off restarting failed container", count: 9, last: new Date().toISOString() }],
};
const VOLUME: Incident = {
  ...OOM,
  id: "s@1",
  root: { uid: "s", kind: "StatefulSet", namespace: "db", name: "pg" },
  start: "2026-12-04T03:05:00Z",
  end: "2026-12-04T03:31:00Z",
  severe: false,
  reasons: [{ reason: "ContainersNotReady", resources: 1 }],
  restarts: 0,
  oomKills: 0,
  warnings: [{ resource: pod, reason: "FailedAttachVolume", message: "Multi-Attach error for volume", count: 4, last: "2026-12-04T03:10:00Z" }],
};

const EVIDENCE: IncidentEvidence = {
  from: "",
  to: "",
  truncated: false,
  usage: null,
  containers: [{ name: "agent", image: "agent:1", limits: { memory: "768Mi" }, memoryLimitBytes: 768 * 2 ** 20 }],
  restarts: [{ at: OOM.start, pod, container: "agent", reason: "OOMKilled", exitCode: 137, count: 1 }],
  findings: [
    { code: "oom", level: "cause", resource: pod, container: "agent", data: { count: 3, limit: "768Mi", limitBytes: 768 * 2 ** 20 } },
    { code: "manual", level: "likely", at: new Date(Date.now() - 60 * 60_000).toISOString(), data: { manager: "kubectl-edit", operation: "Update" } },
  ],
};

let asked: URL[] = [];
function setup(body: IncidentsResponse, path = "/incidents", evidence: IncidentEvidence = EVIDENCE) {
  asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), "http://x");
      if (u.pathname.endsWith("/incidents/evidence")) {
        return new Response(JSON.stringify(evidence));
      }
      if (u.pathname.endsWith("/quarantine")) {
        return new Response(JSON.stringify({ items: [] }));
      }
      if (u.pathname.endsWith("/incidents")) {
        asked.push(u);
        return new Response(JSON.stringify(body));
      }
      return new Response(JSON.stringify({ namespaces: [], kinds: [] }));
    }),
  );
  renderApp(
    <Routes>
      <Route path="/incidents" element={<IncidentsPage />} />
    </Routes>,
    path,
  );
  return userEvent.setup();
}

afterEach(() => vi.unstubAllGlobals());

describe("장애", () => {
  it("진행 중인 OOM: 결론, 걸린 시간, 재시작, 재연 링크", async () => {
    const user = setup({ from: "", to: "", items: [OOM, VOLUME], more: false });
    const list = await screen.findByRole("list", { name: "장애" });
    const rows = within(list).getAllByRole("listitem").filter((li) => li.parentElement === list);
    expect(rows).toHaveLength(2);
    const [oom, volume] = rows as [HTMLElement, HTMLElement];
    expect(within(oom).getByText("메모리 한도를 넘어 강제 종료됨 (OOMKilled 3회)")).toBeTruthy();
    expect(within(oom).getByText(/진행 중 · 4[67]분/)).toBeTruthy();
    expect(within(oom).getByText("재시작 3회 (그중 OOM 3회)")).toBeTruthy();
    const replay = within(oom).getByRole("link", { name: /재연/ });
    expect(replay.getAttribute("href")).toMatch(/^\/replay\/d\?/);
    // 증상(준비 안 됨)뿐인 장애는 경고의 원인을 앞세운다
    expect(within(volume).getByText("볼륨을 노드에 붙이지 못함 (FailedAttachVolume)")).toBeTruthy();
    expect(within(volume).getByText(/끝남 · 26분 동안/)).toBeTruthy();
    await user.click(within(oom).getByRole("button", { name: /근거와 관련 리소스 1개/ }));
    expect(await within(oom).findByText("api-7d9-x / agent: 메모리 한도 768Mi 를 다 써서 강제 종료 3회 (OOMKilled)")).toBeTruthy();
    expect(within(oom).getByText(/kubectl-edit 로 직접 수정/)).toBeTruthy();
    expect(within(oom).getByText("재시작 1번")).toBeTruthy();
    expect(screen.getByText("(진행 중 1건)")).toBeTruthy();
  });

  it("격리 장애: 보안 사건 경과를 맨 앞에, 질문형 제목 없이. 근거에 보안 경고가 없어도 장애 이유로 안다", async () => {
    const jailed: ResourceRef = { uid: "pj", kind: "Pod", namespace: "demo", name: "demo-app-958dm" };
    const JAIL: Incident = { ...OOM, id: "d@2", reasons: [{ reason: "Quarantined", resources: 1 }], restarts: 0, oomKills: 0,
      members: [{ resource: jailed, start: OOM.start, end: null, reasons: ["Quarantined"], restarts: 0, oomKills: 0 }], warnings: [] };
    const user = setup({ from: "", to: "", items: [JAIL], more: false });
    const row = within(await screen.findByRole("list", { name: "장애" })).getAllByRole("listitem")[0] as HTMLElement;
    await user.click(within(row).getByRole("button", { name: /근거와 관련 리소스/ }));
    const evidence = await within(row).findByRole("region", { name: "근거" });
    const heads = within(evidence).getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(heads[0]).toBe("보안 사건 경과");
    expect(heads).toContain("그 밖에 규칙으로 찾은 단서");
    expect(heads.join(" ")).not.toMatch(/무엇이 있었나/);
  });

  it("같은 컨테이너의 재시작은 한 줄로 묶고, 시각별 목록은 펼쳐 본다", async () => {
    const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    const restarts = [3, 2, 1].map((m) => ({ at: at(m), pod, container: "app", reason: "Completed", exitCode: 0, count: 1 }));
    const user = setup({ from: "", to: "", items: [OOM], more: false }, "/incidents", { ...EVIDENCE, restarts });
    const row = within(await screen.findByRole("list", { name: "장애" })).getAllByRole("listitem")[0] as HTMLElement;
    await user.click(within(row).getByRole("button", { name: /근거와 관련 리소스/ }));
    const table = await within(row).findByRole("table", { name: "재시작 3번" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("api-7d9-x / app");
    expect(rows[0]).toHaveTextContent("Completed (0) ×3");
    expect(within(row).getByRole("list", { name: "재시작 시각" }).children).toHaveLength(3);
  });

  it("기본은 지난 24시간, 구간을 바꾸면 다시 묻는다", async () => {
    const user = setup({ from: "", to: "", items: [], more: false });
    expect(await screen.findByText(/24시간 동안 장애가 없습니다/)).toBeTruthy();
    const first = asked[0];
    expect(Date.parse(first?.searchParams.get("from") ?? "")).toBeGreaterThan(Date.now() - 24 * 3_600_000 - 60_000);
    await user.click(screen.getByRole("button", { name: "7일" }));
    expect(await screen.findByText(/7일 동안 장애가 없습니다/)).toBeTruthy();
  });

  it("이름으로 좁혀 열리고, 이름은 자세히 보기로 간다", async () => {
    const user = setup({ from: "", to: "", items: [OOM, { ...VOLUME, members: [] }], more: false }, "/incidents?q=api&span=7d");
    expect(await screen.findByRole("link", { name: "api" })).toHaveAttribute("href", "/inspect/d");
    expect(screen.queryByRole("link", { name: "pg" })).toBeNull();
    expect(screen.getByText(/‘api’ 장애 1건/)).toBeInTheDocument();
    const box = screen.getByRole("searchbox", { name: "장애 찾기" });
    await user.clear(box);
    await user.type(box, "없는이름");
    expect(screen.getByTestId("location").textContent).toContain("span=7d");
    await user.click(await screen.findByRole("button", { name: "전체 장애 보기" }));
    expect(await screen.findByRole("link", { name: "pg" })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent("/incidents?span=7d");
  });
});
