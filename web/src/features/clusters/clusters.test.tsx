import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/utils";
import { ClusterPicker } from "../../components/ClusterPicker";
import { setCluster } from "../../lib/cluster";
import ClustersPage from "./ClustersPage";
import { pickedIds, totals } from "../../lib/clusterGlance";

const NOW = Date.now();
const CLUSTERS = [
  { id: "prod", local: true },
  { id: "stage", local: false, lastSeen: new Date(NOW - 30_000).toISOString() },
  {
    id: "edge",
    local: false,
    lastSeen: new Date(NOW - 3_600_000).toISOString(),
  },
];
const ns = (
  namespace: string,
  healthy: number,
  degraded: number,
  error: number,
  warnings = 0,
) => ({
  namespace,
  total: healthy + degraded + error,
  byStatus: {
    healthy,
    degraded,
    error,
    pending: 0,
    terminating: 0,
    unknown: 0,
  },
  worst: "healthy" as const,
  warnings,
});

function stub(root: boolean) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), "http://x");
      asked.push(u.pathname + u.search);
      const cluster = u.searchParams.get("cluster") ?? "";
      const body: Record<string, unknown> = {
        "/api/v1/auth/me": { user: { name: "김" } },
        "/api/v1/access/me": { root, user: "u1", catalog: [] },
        "/api/v1/access/clusters": { items: CLUSTERS },
        "/api/v1/meta": {
          clusterId: cluster || "prod",
          oldest: null,
          newest: new Date(NOW - 60_000).toISOString(),
          retentionDays: 7,
          kinds: [],
          namespaces: [],
        },
        "/api/v1/namespaces":
          cluster === "edge"
            ? null
            : {
                at: "",
                items:
                  cluster === "stage"
                    ? [ns("shop", 3, 1, 2, 4), ns("ops", 5, 0, 0)]
                    : [ns("web", 4, 0, 0)],
              },
      };
      if (u.pathname === "/api/v1/namespaces" && cluster === "edge")
        return new Response(
          JSON.stringify({
            error: { code: "unavailable", message: "닿지 않음" },
          }),
          { status: 502 },
        );
      return new Response(JSON.stringify(body[u.pathname] ?? {}), {
        status: u.pathname in body ? 200 : 404,
      });
    }),
  );
  return asked;
}

afterEach(() => {
  vi.unstubAllGlobals();
  setCluster("");
});

describe("클러스터", () => {
  it("pickedIds 와 totals", () => {
    expect(pickedIds("stage,bad name,stage", ["prod", "stage"])).toEqual([
      "stage",
    ]);
    expect(pickedIds(null, ["prod", "stage"])).toEqual(["prod", "stage"]);
    const t = totals([ns("a", 3, 1, 2, 4), ns("b", 1, 0, 0), ns("c", 0, 2, 0)]);
    expect([t.total, t.healthy, t.degraded, t.error, t.warnings]).toEqual([
      9, 4, 3, 2, 4,
    ]);
    expect(t.worst.map((n) => n.namespace)).toEqual(["a", "c"]);
  });

  it("상단 메뉴: 늘 보이고, 연결 상태와 함께 보기, 클러스터 추가가 있다", async () => {
    stub(true);
    const user = userEvent.setup();
    renderApp(<ClusterPicker />, "/");
    await user.click(
      await screen.findByRole("button", { name: "클러스터 prod" }),
    );
    const menu = await screen.findByRole("dialog", { name: "클러스터 고르기" });
    expect(await within(menu).findByText("stage")).toBeTruthy();
    expect(within(menu).getByText("연결됨")).toBeTruthy();
    expect(within(menu).getByText(/마지막 수신/)).toBeTruthy();
    const both = within(menu).getByRole("button", {
      name: "두 개 이상 고르면 함께 봅니다",
    });
    expect((both as HTMLButtonElement).disabled).toBe(true);
    await user.click(
      within(menu).getByRole("checkbox", { name: "prod 함께 보기에 넣기" }),
    );
    await user.click(
      within(menu).getByRole("checkbox", { name: "stage 함께 보기에 넣기" }),
    );
    await user.click(
      within(menu).getByRole("button", { name: "함께 보기 (2)" }),
    );
    expect(screen.getByTestId("location").textContent).toBe(
      "/clusters?ids=prod%2Cstage",
    );
  });

  it("최고 관리자가 아니면 자기 클러스터만 보이고 안내가 있다", async () => {
    stub(false);
    const user = userEvent.setup();
    renderApp(<ClusterPicker />, "/");
    await user.click(
      await screen.findByRole("button", { name: "클러스터 prod" }),
    );
    const menu = screen.getByRole("dialog", { name: "클러스터 고르기" });
    expect(within(menu).queryByRole("checkbox")).toBeNull();
    expect(within(menu).queryByText("클러스터 추가")).toBeNull();
    expect(
      within(menu).getByText("다른 클러스터는 최고 관리자가 봅니다."),
    ).toBeTruthy();
  });

  it("한눈에: 클러스터마다 따로 조회하고, 하나가 실패해도 그 카드에만 오류가 난다", async () => {
    const asked = stub(true);
    renderApp(<ClustersPage />, "/clusters?ids=prod,stage,edge");
    const stage = await screen.findByRole("region", { name: "클러스터 stage" });
    expect(await within(stage).findByText("shop")).toBeTruthy();
    expect(stage.textContent).toContain("경고가 있는 리소스 4개");
    expect(within(stage).getByText("오류 2 · 주의 1")).toBeTruthy();
    const prod = screen.getByRole("region", { name: "클러스터 prod" });
    expect(
      await within(prod).findByText("문제 있는 네임스페이스가 없습니다."),
    ).toBeTruthy();
    expect(
      within(prod).getByRole("button", { name: "지금 보는 클러스터" }),
    ).toBeTruthy();
    const edge = screen.getByRole("region", { name: "클러스터 edge" });
    expect(await within(edge).findByText("닿지 않음")).toBeTruthy();
    expect(asked.some((u) => u === "/api/v1/namespaces?cluster=stage")).toBe(
      true,
    );
    expect(asked.some((u) => u === "/api/v1/namespaces")).toBe(true);
  });

  it("다른 클러스터를 보는 중에도 한눈에는 각 클러스터를 그대로 묻는다", async () => {
    setCluster("stage");
    const asked = stub(true);
    renderApp(<ClustersPage />, "/clusters?ids=prod,stage");
    const prod = await screen.findByRole("region", { name: "클러스터 prod" });
    expect(
      await within(prod).findByText("문제 있는 네임스페이스가 없습니다."),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "클러스터 stage" })).getByRole(
        "button",
        { name: "지금 보는 클러스터" },
      ),
    ).toBeTruthy();
    expect(
      asked.filter((u) => u.startsWith("/api/v1/namespaces")).sort(),
    ).toEqual(["/api/v1/namespaces", "/api/v1/namespaces?cluster=stage"]);
  });
});
