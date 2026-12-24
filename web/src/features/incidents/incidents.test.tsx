import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { Incident, IncidentEvidence, IncidentsResponse, ResourceRef } from "../../api/types";
import { renderApp } from "../../test/utils";
import IncidentPage from "./IncidentPage";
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
function setup(body: IncidentsResponse, path = "/incidents", evidence: IncidentEvidence = EVIDENCE, extra: (u: URL) => unknown = () => undefined) {
  asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), "http://x");
      const more = extra(u);
      if (more !== undefined) return new Response(JSON.stringify(more));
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
      <Route path="/incidents/:id" element={<IncidentPage />} />
    </Routes>,
    path,
  );
  return userEvent.setup();
}

afterEach(() => vi.unstubAllGlobals());

describe("장애", () => {
  it("목록은 결론과 걸린 시간만 보이고, 진행 중과 끝난 것을 나눈다", async () => {
    setup({ from: "", to: "", items: [VOLUME, OOM], more: false });
    const ongoing = await screen.findByRole("region", { name: "진행 중" });
    expect(within(ongoing).getByText("메모리 한도를 넘어 강제 종료됨 (OOMKilled 3회)")).toBeTruthy();
    expect(within(ongoing).getAllByText(/^4[67]분째/).length).toBeGreaterThan(0);
    const ended = screen.getByRole("region", { name: "끝남" });
    // 증상(준비 안 됨)뿐인 장애는 경고의 원인을 앞세운다
    expect(within(ended).getByText("볼륨을 노드에 붙이지 못함 (FailedAttachVolume)")).toBeTruthy();
    expect(within(ended).getAllByText(/^26분 동안/).length).toBeGreaterThan(0);
    // 자세한 것은 상세에만
    expect(screen.queryByText(/Multi-Attach|Back-off/)).toBeNull();
  });

  it("줄을 누르면 상세로: 경과가 먼저, 나머지는 탭으로 하나씩, 돌아가면 찾던 이름과 구간 그대로", async () => {
    const user = setup({ from: "", to: "", items: [OOM], more: false }, "/incidents?q=api&span=7d");
    await user.click(await screen.findByRole("link", { name: /메모리 한도를 넘어/ }));
    expect((await screen.findAllByRole("tab")).map((t) => t.textContent?.replace(/(\d+|없음)$/, ""))).toEqual(["경과", "원인", "리소스", "사용량", "경고", "보안 사건"]);
    const course = await screen.findByRole("list", { name: "경과" });
    expect(within(course).getAllByRole("listitem").map((li) => li.textContent).join("|")).toMatch(/kubectl edit 로 직접 수정.*장애 시작.*컨테이너 재시작.*이어지는 중/);
    // 머리: 오늘이어도 날짜가 붙고, 원인이 된 변경이 명령 이름으로 나온다
    expect(screen.getByRole("article").querySelector("header")?.textContent).toMatch(/\d\d-\d\d \d\d:\d\d:\d\d/);
    expect(screen.getByRole("region", { name: "원인이 된 변경" }).textContent).toMatch(/직접 수정.*kubectl edit 로 직접 바꿈/);
    expect(screen.getByRole("link", { name: "재연으로 보기" }).getAttribute("href")).toMatch(/^\/replay\/d\?/);
    expect(screen.getByRole("link", { name: "로그 보기" }).getAttribute("href")).toMatch(/^\/inspect\/p\?.*view=logs/);
    await user.click(screen.getByRole("tab", { name: /원인/ }));
    const cause = await screen.findByRole("region", { name: "원인" });
    expect(await within(cause).findByText("메모리 한도 768Mi 를 다 써서 강제 종료 3회 (OOMKilled)")).toBeTruthy();
    expect(within(cause).getByText("api-7d9-x / agent")).toBeTruthy();
    // 변경은 원인이 따로 있으면 경과에만 적는다
    expect(within(cause).queryByText(/kubectl-edit/)).toBeNull();
    expect(screen.queryByText("Back-off restarting failed container")).toBeNull();
    await user.click(screen.getByRole("tab", { name: /경고/ }));
    expect(screen.getByText("Back-off restarting failed container")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "경과" })).toBeNull();
    await user.click(screen.getByRole("link", { name: "장애 목록" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/incidents?q=api&span=7d");
  });

  it("경고 탭에 장애 Pod 이 있던 노드의 경고도 함께, 시각은 그 앞뒤 재연으로", async () => {
    const node = { uid: "n1", kind: "Node" as const, namespace: "", name: "worker-1" };
    const user = setup({ from: "", to: "", items: [OOM], more: false }, `/incidents/${encodeURIComponent(OOM.id)}`, EVIDENCE, (u) => {
      if (u.pathname.endsWith(`/resources/${pod.uid}`)) return { resource: { ...pod, status: "error", reason: "", observedAt: OOM.start, firstSeenAt: OOM.start, owner: null, summary: { node: "worker-1" } } };
      if (u.pathname.endsWith("/cluster/info")) return { at: "", nodes: [{ node, kubelet: "", runtime: "", os: "", kernel: "", arch: "" }], components: [], charts: [], installs: [] };
      if (u.pathname.endsWith("/events") && u.searchParams.get("uid") === "n1")
        return { items: [{ id: "e1", ts: new Date().toISOString(), firstTs: null, count: 2, severity: "WARN", reason: "MemoryPressure", message: "노드 메모리 부족", component: "kubelet", object: node }], nextCursor: null };
      return undefined;
    });
    await user.click(await screen.findByRole("tab", { name: /경고/ }));
    const table = await screen.findByRole("table", { name: "장애 동안의 경고" });
    expect(await within(table).findByText("노드 메모리 부족")).toBeTruthy();
    expect(within(table).getByText("노드 worker-1")).toBeTruthy();
    expect(within(table).getAllByRole("link", { name: /\d/ })[0]?.getAttribute("href")).toMatch(/^\/replay\/d\?.*via=incidents/);
  });

  it("링크로 열어 고른 구간에 없으면 7일에서 찾고, 그래도 없으면 목록으로 보낸다", async () => {
    setup({ from: "", to: "", items: [], more: false }, "/incidents/x%402026-12-01T00:00:00Z");
    expect(await screen.findByText("이 장애를 찾지 못했습니다")).toBeTruthy();
    expect(asked).toHaveLength(2);
    expect(Date.parse(asked[1]?.searchParams.get("from") ?? "")).toBeLessThan(Date.now() - 6 * 24 * 3_600_000);
  });

  it("기록에서 원인을 찾지 못하면 가장 가까운 경고를 보인다", async () => {
    const user = setup({ from: "", to: "", items: [VOLUME], more: false }, "/incidents/s%401", { ...EVIDENCE, findings: [], restarts: [] });
    await user.click(await screen.findByRole("tab", { name: /원인/ }));
    const cause = await screen.findByRole("region", { name: "원인" });
    expect(await within(cause).findByText("기록에서 원인을 찾지 못함")).toBeTruthy();
    expect(within(cause).getByText("Multi-Attach error for volume")).toBeTruthy();
  });

  it("격리 장애는 머리에 격리 알약, 보안 사건 탭에 수를 둔다. 근거에 보안 경고가 없어도 장애 이유로 안다", async () => {
    const jailed: ResourceRef = { uid: "pj", kind: "Pod", namespace: "demo", name: "demo-app-958dm" };
    const JAIL: Incident = { ...OOM, id: "d@2", reasons: [{ reason: "Quarantined", resources: 1 }], restarts: 0, oomKills: 0,
      members: [{ resource: jailed, start: OOM.start, end: null, reasons: ["Quarantined"], restarts: 0, oomKills: 0 }], warnings: [] };
    setup({ from: "", to: "", items: [JAIL], more: false }, "/incidents/d%402");
    expect((await screen.findAllByRole("tab"))[0]).toHaveTextContent("경과");
    expect(screen.getByRole("tab", { name: /보안 사건/ })).toHaveTextContent("보안 사건1");
    expect(screen.getByRole("article").querySelector("header")?.textContent).toContain("격리 1");
  });

  it("같은 컨테이너의 재시작은 한 줄로 묶고, 시각별 목록은 펼쳐 본다", async () => {
    const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    const restarts = [3, 2, 1].map((m) => ({ at: at(m), pod, container: "app", reason: "Completed", exitCode: 0, count: 1 }));
    setup({ from: "", to: "", items: [OOM], more: false }, "/incidents/d%401?view=members", { ...EVIDENCE, restarts });
    const table = await screen.findByRole("table", { name: "재시작 3번" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("api-7d9-x / app");
    expect(rows[0]).toHaveTextContent("Completed (0) ×3");
    expect(screen.getByRole("list", { name: "재시작 시각" }).children).toHaveLength(3);
  });

  it("기본은 지난 24시간, 구간을 바꾸면 다시 묻는다", async () => {
    const user = setup({ from: "", to: "", items: [], more: false });
    expect(await screen.findByText(/24시간 동안 장애가 없습니다/)).toBeTruthy();
    const first = asked[0];
    expect(Date.parse(first?.searchParams.get("from") ?? "")).toBeGreaterThan(Date.now() - 24 * 3_600_000 - 60_000);
    await user.click(screen.getByRole("button", { name: "7일" }));
    expect(await screen.findByText(/7일 동안 장애가 없습니다/)).toBeTruthy();
  });

  it("이름으로 좁혀 열린다", async () => {
    const user = setup({ from: "", to: "", items: [OOM, { ...VOLUME, members: [] }], more: false }, "/incidents?q=api&span=7d");
    expect(await screen.findByRole("link", { name: /^api/ })).toHaveAttribute("href", "/incidents/d%401?q=api&span=7d");
    expect(screen.queryByRole("link", { name: /^pg/ })).toBeNull();
    expect(screen.getByText(/‘api’ 장애 1건/)).toBeInTheDocument();
    const box = screen.getByRole("searchbox", { name: "장애 찾기" });
    await user.clear(box);
    await user.type(box, "없는이름");
    expect(screen.getByTestId("location").textContent).toContain("span=7d");
    await user.click(await screen.findByRole("button", { name: "전체 장애 보기" }));
    expect(await screen.findByRole("link", { name: /^pg/ })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent("/incidents?span=7d");
  });
});
