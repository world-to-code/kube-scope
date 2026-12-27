import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { Kind, Resource, ResourceRef, Status, Summary } from "../../api/types";
import { renderApp, stubFetch } from "../../test/utils";
import ResourcesPage from "./ResourcesPage";

afterEach(() => vi.unstubAllGlobals());

const rs: ResourceRef = { uid: "rs-cart", kind: "ReplicaSet", namespace: "shop", name: "cart-7d9" };
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

function pod(name: string, summary: Summary | null | undefined, status: Status = "healthy", reason = ""): Resource {
  return { uid: `p-${name}`, kind: "Pod", namespace: "shop", name, status, reason, observedAt: iso(30), firstSeenAt: iso(125), owner: rs, ...(summary === undefined ? {} : { summary }) };
}

const PODS = [
  pod("cart-7d9-zzz", { createdAt: iso(3 * 24 * 60 + 1), ready: 1, desired: 1, restarts: 0, node: "worker-1", ip: "10.42.0.7", images: ["registry.example/cart:1.2.3"], phase: "Running" }),
  pod("cart-7d9-aaa", { createdAt: iso(40.5), ready: 0, desired: 1, restarts: 22, node: "worker-2", ip: "10.42.1.9", images: ["registry.example/cart:1.2.3", "registry.example/envoy:1.33"], phase: "Running" }, "error", "CrashLoopBackOff"),
  pod("old-backend-pod", undefined), // summary 가 없는 옛 백엔드의 응답
];

function stub() {
  return stubFetch({
    "/api/v1/resources": (url) => {
      const kinds = (url.searchParams.get("kind") ?? "").split(",") as Kind[];
      const statuses = url.searchParams.get("status")?.split(",");
      let items = kinds.includes("Pod") ? PODS : [];
      if (statuses) items = items.filter((p) => statuses.includes(p.status));
      const limit = Number(url.searchParams.get("limit") ?? "100");
      return { at: iso(0), items: items.slice(0, limit), nextCursor: null, total: items.length };
    },
    "/api/v1/resources/counts": (url) => {
      const kinds = (url.searchParams.get("kind") ?? "").split(",");
      return { at: iso(0), items: Object.fromEntries(kinds.map((k) => [k, k === "Pod" ? { total: PODS.length, problems: 1 } : { total: 0, problems: 0 }])) };
    },
    "/api/v1/resources/p-cart-7d9-aaa": () => ({
      at: iso(0),
      resource: { ...PODS[1], resourceVersion: "42", deleted: false, truncated: false, detail: null },
      owners: [{ ...rs, status: "healthy", reason: "", observedAt: iso(90), firstSeenAt: iso(90), owner: null, summary: { ready: 1, desired: 2 } }],
      children: [],
      related: [],
      history: [],
      events: [],
    }),
  });
}

const page = (
  <Routes>
    <Route path="/resources/:group?" element={<ResourcesPage />} />
  </Routes>
);
const grid = () => screen.getByRole("grid", { name: "Pod 표" });
const rowNames = () =>
  within(grid())
    .getAllByRole("row")
    .slice(1)
    .map((r) => within(r).getAllByRole("gridcell")[1]?.textContent);
const param = (key: string) => new URLSearchParams((screen.getByTestId("location").textContent ?? "").split("?")[1] ?? "").get(key);

describe("ResourcesPage", () => {
  it("워크로드의 첫 종류(Pod)를 서버에서 걸러 받아, 문제 먼저 정렬한 표로 보여 준다", async () => {
    const { calls } = stub();
    renderApp(page, "/resources/workloads?namespace=shop");
    await waitFor(() => expect(rowNames()).toEqual(["cart-7d9-aaa", "cart-7d9-zzz", "old-backend-pod"]));
    expect(calls).toContain("/api/v1/resources?kind=Pod&limit=2000&namespace=shop");

    const headers = within(grid()).getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers).toEqual(["상태", "이름", "네임스페이스", "준비", "재시작", "CPU", "메모리", "노드", "나이"]);

    const bad = within(grid()).getAllByRole("row")[1] as HTMLElement;
    const cells = within(bad).getAllByRole("gridcell").map((c) => c.textContent);
    expect(cells).toEqual(["오류CrashLoopBackOff", "cart-7d9-aaa", "shop", "0/1", "22", "—", "—", "worker-2", "40분"]);
    // 강조는 색만이 아니라 아이콘으로도 한다
    expect(within(bad).getAllByRole("gridcell")[3]?.querySelector("svg")).not.toBeNull();
    expect(within(bad).getAllByRole("gridcell")[4]?.querySelector("svg")).not.toBeNull();

    // summary 가 없는 행: 빈 칸은 —, 나이는 firstSeenAt 으로
    const old = within(grid()).getAllByRole("row")[3] as HTMLElement;
    expect(within(old).getAllByRole("gridcell").map((c) => c.textContent)).toEqual(["정상", "old-backend-pod", "shop", "—", "—", "—", "—", "—", "2시간"]);

    // 종류 탭: 개수와 문제 수
    const tab = await screen.findByRole("tab", { name: /Pod\s*3\s*문제\s*1/ });
    expect(tab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /Deployment/ })).toBeInTheDocument();
  });

  it("머리글을 누르면 정렬이 URL 에 담기고, 한 번 더 누르면 방향이 바뀐다", async () => {
    stub();
    const user = userEvent.setup();
    renderApp(page, "/resources/workloads");
    await waitFor(() => expect(rowNames()).toHaveLength(3));
    const header = within(grid()).getByRole("button", { name: /재시작/ });
    await user.click(header);
    expect(param("sort")).toBe("restarts");
    expect(rowNames()).toEqual(["cart-7d9-zzz", "cart-7d9-aaa", "old-backend-pod"]); // 값 없는 행은 아래
    await user.click(header);
    expect(param("dir")).toBe("desc");
    expect(rowNames()).toEqual(["cart-7d9-aaa", "cart-7d9-zzz", "old-backend-pod"]);
    expect(within(grid()).getByRole("columnheader", { name: /재시작/ })).toHaveAttribute("aria-sort", "descending");
  });

  it("검색·상태 칩으로 거르고, ↓ 로 행을 옮긴다", async () => {
    stub();
    const user = userEvent.setup();
    renderApp(page, "/resources/workloads");
    await waitFor(() => expect(rowNames()).toHaveLength(3));
    fireEvent.keyDown(grid(), { key: "ArrowDown" });
    expect(param("uid")).toBe("p-cart-7d9-aaa");
    fireEvent.keyDown(grid(), { key: "ArrowDown" });
    expect(param("uid")).toBe("p-cart-7d9-zzz");

    await user.click(screen.getByRole("button", { name: /오류 1/ }));
    expect(param("status")).toBe("error");
    expect(rowNames()).toEqual(["cart-7d9-aaa"]);
    await user.click(screen.getByRole("button", { name: /오류 1/ }));
    await user.type(screen.getByRole("searchbox", { name: /찾기$/ }), "old");
    await waitFor(() => expect(param("q")).toBe("old"));
    expect(rowNames()).toEqual(["old-backend-pod"]);
    expect(screen.getByText(/1개 표시, 전체 3개/)).toBeInTheDocument();
  });

  it("행을 누르면 탐색기와 같은 상세 패널이 열리고, 이미지와 그래프 링크가 있다", async () => {
    stub();
    const user = userEvent.setup();
    renderApp(page, "/resources/workloads?namespace=shop");
    await waitFor(() => expect(rowNames()).toHaveLength(3));
    await user.click(within(grid()).getByText("cart-7d9-aaa"));
    expect(param("uid")).toBe("p-cart-7d9-aaa");
    const panel = await screen.findByRole("complementary", { name: "리소스 상세" });
    expect(await within(panel).findByText("컨테이너 이미지")).toBeInTheDocument();
    expect(within(panel).getByText("registry.example/envoy:1.33")).toBeInTheDocument();
    expect(within(panel).getByText("시작 직후 종료 반복")).toBeInTheDocument();
    const link = within(panel).getByRole("link", { name: "관계 그래프에서 보기" });
    expect(link.getAttribute("href")).toBe("/explore?namespace=shop&uid=p-cart-7d9-aaa&focus=p-cart-7d9-aaa");
    // 소유자는 관계 탭에 있다. 누르면 그 종류의 표로 옮겨 간다
    await user.click(within(panel).getByRole("tab", { name: "관계" }));
    await user.click(within(panel).getByRole("button", { name: /cart-7d9$/ }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/resources/workloads?namespace=shop&uid=rs-cart&kind=ReplicaSet"));
  });

  it("빈 종류를 가리는 탭은 개수를 기다리는 동안 지난번 목록으로 그려, 불러온 뒤에 늘어나지 않는다", async () => {
    localStorage.clear();
    stub();
    const first = renderApp(page, "/resources/storage");
    // 처음: 기억한 것이 없어 자리 표시를 두고, 개수가 오면 지운다 (StorageClass 는 0개라 가린다)
    expect(await screen.findByRole("tab", { name: /PersistentVolumeClaim|PVC/ })).toBeInTheDocument();
    expect(screen.getByTestId("kind-tabs-pending")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("kind-tabs-pending")).toBeNull());
    expect(screen.queryByRole("tab", { name: /StorageClass/ })).toBeNull();
    first.unmount();

    // 다음 방문: 기억한 목록이 있으면 첫 화면부터 그 목록이다
    localStorage.setItem("kubescope.kinds.storage", JSON.stringify(["PersistentVolumeClaim", "PersistentVolume", "StorageClass"]));
    stub();
    renderApp(page, "/resources/storage");
    expect(await screen.findByRole("tab", { name: /StorageClass/ })).toBeInTheDocument();
    expect(screen.queryByTestId("kind-tabs-pending")).toBeNull();
    // 개수가 오면 실제에 맞추고, 다음을 위해 기억을 고친다
    await waitFor(() => expect(screen.queryByRole("tab", { name: /StorageClass/ })).toBeNull());
    expect(JSON.parse(localStorage.getItem("kubescope.kinds.storage") ?? "[]")).not.toContain("StorageClass");
  });

  it("구성: 처음엔 ConfigMap 표, 종류 탭 뒤의 Secret 탭은 그때 읽는 화면을 연다", async () => {
    localStorage.clear();
    stub();
    const user = userEvent.setup();
    renderApp(page, "/resources/config");
    const tabs = await screen.findByRole("tablist", { name: "구성 종류" });
    expect(within(tabs).getByRole("tab", { name: /ConfigMap/ }).getAttribute("aria-selected")).toBe("true");
    const names = within(tabs).getAllByRole("tab").map((t) => t.textContent ?? "");
    expect(names.at(-1)).toBe("Secret");
    await user.click(within(tabs).getByRole("tab", { name: "Secret" }));
    expect(await screen.findByText("네임스페이스를 먼저 고르세요")).toBeInTheDocument();
    expect(param("view")).toBe("secrets");
  });

  it("모르는 묶음은 워크로드로 보낸다", async () => {
    stub();
    renderApp(page, "/resources/nope?namespace=shop");
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/resources/workloads?namespace=shop"));
  });
});
