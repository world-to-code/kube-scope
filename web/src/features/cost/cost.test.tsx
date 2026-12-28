import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/utils";
import type { CostReport } from "../../api/types";
import CostPage from "./CostPage";
import { money } from "./format";

const GI = 1 << 30;
const REPORT: CostReport = {
  price: { mode: "rate", currency: "USD", cpuHour: 0.04048, memoryGbHour: 0.00543, storageGbMonth: 0.08, nodeMonth: 0, default: true },
  rates: { cpuHour: 0.04048, memoryGbHour: 0.00543, storageGbMonth: 0.08 },
  summary: { monthly: 1234.5, compute: 1200, storage: 34.5, savings: 410, idle: 520, efficiency: 0.31, measured: 8, unmeasured: 2, unknownSize: 1 },
  workloads: [
    { namespace: "shop", kind: "Deployment", name: "web", pods: 3, cpu: 1, memory: GI, cpuUsed: 0.1, memoryUsed: 200 * 2 ** 20, cpuWant: 0.12, memoryWant: 240 * 2 ** 20, monthly: 100, savings: 80, under: false },
    { namespace: "shop", kind: "Deployment", name: "api", pods: 1, cpu: 0.1, memory: GI, cpuUsed: 0.3, memoryUsed: GI, cpuWant: 0.36, memoryWant: GI, monthly: 10, savings: 0, under: true },
  ],
  namespaces: [{ namespace: "shop", cpu: 800, memory: 400, storage: 34.5, total: 1234.5, efficiency: 0.31 }],
  orphans: [{ kind: "PersistentVolumeClaim", namespace: "shop", name: "old-data", phase: "Bound", bytes: 20 * GI, monthly: 1.6 }],
  nodes: [{ name: "kube-worker", cpuShare: 0.05, memoryShare: 0.1, pods: 2, monthly: 150 }],
};

function setup(path: string, root = true, report: CostReport = REPORT, hold?: Promise<unknown>, broken = false) {
  const asked: string[] = [];
  const put: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), "http://x");
      if (init?.method === "POST" && u.pathname === "/api/v1/fixes/request") {
        put.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ id: 7, hypothesis: "x" }), { status: 200 });
      }
      if (init?.method === "PUT") {
        put.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ ...report.price, default: false }), { status: 200 });
      }
      asked.push(u.pathname + u.search);
      if (u.pathname === "/api/v1/cost") {
        if (u.searchParams.get("part") === "requests")
          return new Response(JSON.stringify({ ...report, partial: true, workloads: [], summary: { ...report.summary, savings: 0, idle: 0, efficiency: null } }), { status: 200 });
        await hold;
        if (broken) return new Response(JSON.stringify({ error: { code: "internal", message: "서버 오류" } }), { status: 500 });
      }
      const body: Record<string, unknown> = {
        "/api/v1/access/me": { root, user: "boss", catalog: [], live: true },
        "/api/v1/cost": report,
        "/api/v1/resources": { items: [{ uid: "uid-web", kind: "Deployment", namespace: "shop", name: "web" }, { uid: "uid-node", kind: "Node", namespace: "", name: "kube-worker" }] },
      };
      return new Response(JSON.stringify(body[u.pathname] ?? {}), { status: u.pathname in body ? 200 : 404 });
    }),
  );
  renderApp(<CostPage />, path);
  return { asked, put, user: userEvent.setup() };
}

afterEach(() => vi.unstubAllGlobals());

describe("비용 화면", () => {
  it("첫 줄 숫자와 줄일 곳을 보여 주고, 요청이 작은 워크로드는 절감액 대신 표시한다", async () => {
    setup("/cost");
    const cards = within(await screen.findByRole("list", { name: "비용 요약" }));
    expect(await cards.findByText("31%")).toBeInTheDocument();
    expect(cards.getByText(money(1234.5, "USD"))).toBeInTheDocument();
    expect(cards.getByText("사용량 모르는 Pod 2개 빼고")).toBeInTheDocument();
    expect(screen.getByText(/기본 단가\(AWS 일반\)/)).toBeInTheDocument();
    expect(screen.getByText(/크기를 모르는 PVC 1개/)).toBeInTheDocument();
    const rows = within(screen.getByRole("table", { name: "줄일 곳" })).getAllByRole("row");
    expect(rows[1]).toHaveTextContent("web");
    expect(rows[1]).toHaveTextContent("1 → 120m");
    expect(rows[1]).toHaveTextContent(money(80, "USD"));
    expect(within(rows[2] as HTMLElement).getByTitle(/요청이 사용보다 작음/)).toHaveTextContent(/^\+/);
    expect(within(rows[1] as HTMLElement).getByRole("link", { name: "shop/web" })).toHaveAttribute("href", "/resources?namespace=shop&q=web");
  });

  it("사용량을 세는 동안에도 틀과 월 비용이 보이고, 모르는 숫자는 0 으로 적지 않는다", async () => {
    let release = () => {};
    setup("/cost", true, REPORT, new Promise<void>((done) => (release = done)));
    expect(screen.getByRole("tab", { name: /^줄일 곳/ })).toBeInTheDocument();
    expect(await screen.findByText(money(1234.5, "USD"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "줄일 수 있는 금액 불러오는 중" })).toBeInTheDocument();
    expect(screen.queryByText("효율 모름")).toBeNull();
    expect(screen.queryByRole("table", { name: "줄일 곳" })).toBeNull();
    release();
    expect(await screen.findByRole("table", { name: "줄일 곳" })).toHaveTextContent("web");
    expect(screen.getByText(money(410, "USD"))).toBeInTheDocument();
  });

  it("사용량을 읽지 못해도 월 비용과 다른 탭은 보인다", async () => {
    const { user } = setup("/cost", true, REPORT, undefined, true);
    expect(await screen.findByText(money(1234.5, "USD"))).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /다시 시도/ })).toBeInTheDocument();
    expect(screen.getAllByText("사용량을 읽지 못함")).toHaveLength(3);
    await user.click(screen.getByRole("tab", { name: /^네임스페이스/ }));
    expect(screen.getByRole("table", { name: "네임스페이스별 비용" })).toHaveTextContent("shop");
  });

  it("탭: 네임스페이스, 버려진 저장소, 남는 노드", async () => {
    const { user } = setup("/cost");
    await screen.findByRole("list", { name: "비용 요약" });
    await user.click(screen.getByRole("tab", { name: /^버려진 저장소/ }));
    expect(screen.getByRole("table", { name: "버려진 저장소" })).toHaveTextContent("old-data");
    await user.click(screen.getByRole("tab", { name: /^남는 노드/ }));
    expect(screen.getByRole("table", { name: "남는 노드" })).toHaveTextContent("kube-worker");
    await user.click(screen.getByRole("tab", { name: /^네임스페이스/ }));
    expect(screen.getByRole("table", { name: "네임스페이스별 비용" })).toHaveTextContent("shop");
  });

  it("네임스페이스를 고르면 그 안만 묻고, 노드 목록이 없으면 그 탭도 없다", async () => {
    const { asked } = setup("/cost?namespace=shop", false, { ...REPORT, nodes: null });
    await screen.findByRole("list", { name: "비용 요약" });
    expect(asked).toContain("/api/v1/cost?namespace=shop");
    expect(screen.queryByRole("tab", { name: /^남는 노드/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "단가 바꾸기" })).toBeNull();
  });

  it("최고 관리자는 노드 방식 단가를 저장한다", async () => {
    const { put, user } = setup("/cost");
    await user.click(await screen.findByRole("button", { name: "단가 바꾸기" }));
    await user.click(screen.getByRole("radio", { name: /^노드 한 대 월 비용/ }));
    await user.selectOptions(screen.getByLabelText("통화"), "KRW");
    await user.clear(screen.getByRole("spinbutton", { name: "노드 한 대 월 비용" }));
    await user.type(screen.getByRole("spinbutton", { name: "노드 한 대 월 비용" }), "150000");
    await user.click(screen.getByRole("button", { name: "저장" }));
    await vi.waitFor(() => expect(put).toEqual([{ mode: "node", currency: "KRW", cpuHour: 0.04048, memoryGbHour: 0.00543, storageGbMonth: 0.08, nodeMonth: 150000 }]));
  });

  it("고치기: 옆 상자에 바뀌는 줄, 영향, kubectl 명령, YAML 편집으로 가는 길", async () => {
    const { user } = setup("/cost");
    const rows = within(await screen.findByRole("table", { name: "줄일 곳" })).getAllByRole("row");
    await user.click(within(rows[1] as HTMLElement).getByRole("button", { name: "고치기" }));
    const panel = screen.getByRole("dialog", { name: "고치기" });
    expect(within(panel).getByRole("region", { name: "바뀌는 줄" })).toHaveTextContent("requests: { cpu: 120m, memory: 240Mi }");
    expect(within(panel).getByRole("list", { name: "영향" })).toHaveTextContent(`월 ${money(80, "USD")} 줄어듦`);
    expect(panel).toHaveTextContent("kubectl -n shop set resources deploy/web --requests=cpu=120m,memory=240Mi");
    expect(await within(panel).findByRole("link", { name: "YAML 편집에서 고치기" })).toHaveAttribute("href", "/inspect/uid-web?tab=yaml");
  });

  it("고치기: 챗봇에 수정안(PR) 을 요청한다", async () => {
    const { put, user } = setup("/cost?fix=shop/Deployment/web");
    const panel = await screen.findByRole("dialog", { name: "고치기" });
    await user.click(within(panel).getByRole("button", { name: "수정안 만들기" }));
    expect(await within(panel).findByRole("status")).toHaveTextContent("요청했습니다");
    expect(within(panel).getByRole("link", { name: "수정안" })).toHaveAttribute("href", "/fixes");
    expect(put).toEqual([{ kind: "cost", target: { kind: "Deployment", namespace: "shop", name: "web" }, pods: 3, cpu: 1, cpuWant: 0.12, memory: GI, memoryWant: 240 * 2 ** 20, cpuUsed: 0.1, memoryUsed: 200 * 2 ** 20 }]);
  });

  it("Prometheus 최대에서 낸 추천이면 표 머리·안내·수정안 요청이 그 기간을 쓴다", async () => {
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const { put, user } = setup("/cost?fix=shop/Deployment/web", true, { ...REPORT, basis: { kind: "peak", since } });
    expect(await screen.findByRole("columnheader", { name: "7일 최대 사용" })).toBeInTheDocument();
    expect(screen.getByText(/추천은 최근 7일 최대 사용에 20% 여유/)).toBeInTheDocument();
    const panel = await screen.findByRole("dialog", { name: "고치기" });
    await user.click(within(panel).getByRole("button", { name: "수정안 만들기" }));
    await vi.waitFor(() => expect(put).toEqual([expect.objectContaining({ kind: "cost", peakDays: 7 })]));
  });

  it("기준이 없으면(옛 서버, Prometheus 없음) 24시간 p95", async () => {
    setup("/cost");
    expect(await screen.findByRole("columnheader", { name: "24시간 사용 (p95)" })).toBeInTheDocument();
    expect(screen.getByText(/추천은 24시간 사용 p95에 20% 여유/)).toBeInTheDocument();
  });

  it("단가 바꾸기: 저장 전에 월 비용이 어떻게 바뀌는지, 남는 노드는 비우기 미리 보기로", async () => {
    const { user } = setup("/cost");
    await user.click(await screen.findByRole("button", { name: "단가 바꾸기" }));
    const cpu = screen.getByLabelText("vCPU 시간당");
    await user.clear(cpu);
    await user.type(cpu, "0.08096");
    // CPU 몫 800 이 두 배가 된다
    expect(screen.getByRole("region", { name: "바꾸면" })).toHaveTextContent(`+${money(800, "USD")}`);
    await user.click(screen.getByRole("button", { name: "닫기" }));
    await user.click(screen.getByRole("tab", { name: /^남는 노드/ }));
    expect(await screen.findByRole("link", { name: "비우기 미리 보기" })).toHaveAttribute("href", "/inspect/uid-node?do=drain");
  });

  it("긴 표는 20줄만 먼저 그리고 단추로 더 편다", async () => {
    const [base] = REPORT.workloads;
    if (!base) throw new Error("워크로드가 없습니다");
    const { user } = setup("/cost", true, { ...REPORT, refining: true, workloads: Array.from({ length: 27 }, (_, i) => ({ ...base, name: `web-${i}` })) });
    const table = await screen.findByRole("table", { name: "줄일 곳" });
    expect(within(table).getAllByRole("row")).toHaveLength(21);
    expect(screen.getByText(/14일 최대 사용량을 읽는 중/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "7개 더 보기" }));
    expect(within(table).getAllByRole("row")).toHaveLength(28);
    expect(screen.queryByRole("button", { name: /더 보기/ })).toBeNull();
  });
});
