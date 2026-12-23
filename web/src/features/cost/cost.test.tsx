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

function setup(path: string, root = true, report: CostReport = REPORT) {
  const asked: string[] = [];
  const put: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), "http://x");
      if (init?.method === "PUT") {
        put.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ ...report.price, default: false }), { status: 200 });
      }
      asked.push(u.pathname + u.search);
      const body: Record<string, unknown> = {
        "/api/v1/access/me": { root, user: "boss", catalog: [], live: true },
        "/api/v1/cost": report,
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
    expect(cards.getByText(money(1234.5, "USD"))).toBeInTheDocument();
    expect(cards.getByText("31%")).toBeInTheDocument();
    expect(cards.getByText("사용량 모르는 Pod 2개 빼고")).toBeInTheDocument();
    expect(screen.getByText(/기본 단가\(AWS 일반\)/)).toBeInTheDocument();
    expect(screen.getByText(/크기를 모르는 PVC 1개/)).toBeInTheDocument();
    const rows = within(screen.getByRole("table", { name: "줄일 곳" })).getAllByRole("row");
    expect(rows[1]).toHaveTextContent("web");
    expect(rows[1]).toHaveTextContent("1.00 → 0.12");
    expect(rows[1]).toHaveTextContent(money(80, "USD"));
    expect(rows[2]).toHaveTextContent("요청이 사용보다 작음");
    expect(within(rows[1] as HTMLElement).getByRole("link", { name: "web" })).toHaveAttribute("href", "/resources?namespace=shop&q=web");
  });

  it("탭: 네임스페이스, 버려진 저장소, 남는 노드", async () => {
    const { user } = setup("/cost");
    await screen.findByRole("list", { name: "비용 요약" });
    await user.click(screen.getByRole("tab", { name: "버려진 저장소" }));
    expect(screen.getByRole("table", { name: "버려진 저장소" })).toHaveTextContent("old-data");
    await user.click(screen.getByRole("tab", { name: "남는 노드" }));
    expect(screen.getByRole("table", { name: "남는 노드" })).toHaveTextContent("kube-worker");
    await user.click(screen.getByRole("tab", { name: "네임스페이스" }));
    expect(screen.getByRole("table", { name: "네임스페이스별 비용" })).toHaveTextContent("shop");
  });

  it("네임스페이스를 고르면 그 안만 묻고, 노드 목록이 없으면 그 탭도 없다", async () => {
    const { asked } = setup("/cost?namespace=shop", false, { ...REPORT, nodes: null });
    await screen.findByRole("list", { name: "비용 요약" });
    expect(asked).toContain("/api/v1/cost?namespace=shop");
    expect(screen.queryByRole("tab", { name: "남는 노드" })).toBeNull();
    expect(screen.queryByRole("button", { name: "단가 바꾸기" })).toBeNull();
  });

  it("최고 관리자는 노드 방식 단가를 저장한다", async () => {
    const { put, user } = setup("/cost");
    await user.click(await screen.findByRole("button", { name: "단가 바꾸기" }));
    await user.selectOptions(screen.getByLabelText("정하는 방식"), "node");
    await user.selectOptions(screen.getByLabelText("통화"), "KRW");
    await user.clear(screen.getByLabelText("노드 한 대 월 비용"));
    await user.type(screen.getByLabelText("노드 한 대 월 비용"), "150000");
    await user.click(screen.getByRole("button", { name: "저장" }));
    await vi.waitFor(() => expect(put).toEqual([{ mode: "node", currency: "KRW", cpuHour: 0.04048, memoryGbHour: 0.00543, storageGbMonth: 0.08, nodeMonth: 150000 }]));
  });
});
