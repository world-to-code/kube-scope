import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ChangedConfig, Resource, ResourceRef, SharedProblem } from "../../api/types";
import { ClockProvider } from "../../lib/clock";
import { renderApp, stubFetch } from "../../test/utils";
import OverviewPage from "./OverviewPage";

afterEach(() => vi.unstubAllGlobals());

const deploy: ResourceRef = { uid: "d-cart", kind: "Deployment", namespace: "shop", name: "cart" };
const rs: ResourceRef = { uid: "rs-cart", kind: "ReplicaSet", namespace: "shop", name: "cart-7d9" };
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

function pod(name: string): Resource {
  return { uid: `p-${name}`, kind: "Pod", namespace: "shop", name, status: "error", reason: "CrashLoopBackOff", observedAt: iso(1), firstSeenAt: iso(90), owner: rs };
}

function stub(problems: Resource[], shared: SharedProblem[] = [], changed: ChangedConfig[] = [], extra: Record<string, (url: URL) => unknown> = {}) {
  return stubFetch({
    ...extra,
    "/api/v1/problems/context": () => ({ at: iso(0), since: Object.fromEntries(problems.map((p) => [p.uid, iso(35.5)])), shared, changed }),
    "/api/v1/meta": () => ({ clusterId: "test", oldest: iso(600), newest: iso(0), retentionDays: 14, kinds: [], namespaces: ["shop"] }),
    "/api/v1/resources": () => ({ at: iso(0), items: problems, nextCursor: null, total: problems.length }),
    "/api/v1/resources/rs-cart": () => ({
      at: iso(0),
      resource: { ...rs, status: "healthy", reason: "", observedAt: iso(90), firstSeenAt: iso(90), owner: deploy, resourceVersion: "1", deleted: false, truncated: false, detail: null },
      owners: [{ ...deploy, status: "healthy", reason: "", observedAt: iso(90), firstSeenAt: iso(90), owner: null }],
      children: [],
      related: [],
      history: [],
      events: [],
    }),
    "/api/v1/events": () => ({
      items: problems.length
        ? [{ id: "e1", ts: iso(2), firstTs: null, count: 8, severity: "WARN", reason: "BackOff", message: "Back-off restarting failed container cart", component: "kubelet", object: problems[0] }]
        : [],
      nextCursor: null,
    }),
    "/api/v1/changes": () => ({ items: [], nextCursor: null }),
    "/api/v1/namespaces": () => ({
      at: iso(0),
      items: [{ namespace: "shop", total: 12, byStatus: { healthy: 10, degraded: 0, error: problems.length, pending: 0, terminating: 0, unknown: 2 }, worst: problems.length ? "error" : "healthy", warnings: 3 }],
    }),
    "/api/v1/timeline": (url) => ({ from: url.searchParams.get("from"), to: url.searchParams.get("to"), bucketSeconds: 30, buckets: [] }),
  });
}

const page = (
  <ClockProvider frozen={false}>
    <OverviewPage />
  </ClockProvider>
);

describe("OverviewPage", () => {
  it("사람이 정할 수정안이 있으면 맨 위에 알리고 내 차례 목록으로 잇는다", async () => {
    const now = new Date().toISOString();
    const fix = (id: string, state: string, title: string) => ({ id, state, label: state === "ready" ? "PR 을 올릴 수 있음" : "검사 중", terminal: false, kind: "config", title, attempts: 1,
      targets: [], changes: [], impact: [], history: [], createdBy: "dev", createdVia: "kubescope", createdAt: now, updatedAt: now });
    stub([], [], [], {
      "/api/v1/auth/me": () => ({ enabled: true, method: "local", user: { name: "u", groups: [], expiresAt: "2099-01-01T00:00:00Z" } }),
      "/api/v1/fixes": () => ({ items: [fix("f3a9c1aa00bb", "ready", "loki 설정 수정안"), fix("aaaabbbbcccc", "checking", "web 설정 수정안")] }),
    });
    renderApp(page, "/");
    const strip = await screen.findByRole("region", { name: "정할 수정안" });
    expect(within(strip).getByText("정할 수정안 1개")).toBeInTheDocument();
    expect(within(strip).getByText("loki 설정 수정안")).toBeInTheDocument();
    expect(within(strip).getByRole("link")).toHaveAttribute("href", "/fixes?view=turn");
  });

  it("로그인하지 않았으면 수정안을 묻지 않는다", async () => {
    const { calls } = stub([]);
    renderApp(page, "/");
    await screen.findByRole("heading", { name: "모든 리소스가 정상입니다" });
    expect(calls.some((c) => c.startsWith("/api/v1/fixes"))).toBe(false);
    expect(screen.queryByRole("region", { name: "정할 수정안" })).toBeNull();
  });

  it("문제를 최상위 워크로드로 묶어 한 문장과 목록으로 말한다", async () => {
    const { calls } = stub([pod("cart-7d9-a"), pod("cart-7d9-b")]);
    renderApp(page, "/");
    expect(await screen.findByRole("heading", { name: /지금 문제 1건/ })).toBeInTheDocument();
    // 멀쩡한 ReplicaSet 의 조상을 물어서 Deployment 이름으로 보여 준다
    expect(calls.some((c) => c.startsWith("/api/v1/resources/rs-cart"))).toBe(true);
    // 문제 목록은 문제 상태만 묻는다 (클러스터 칸이 따로 노드·종류 수를 묻는다)
    expect(calls.some((c) => c.startsWith("/api/v1/resources?") && c.includes("status=error%2Cdegraded%2Cpending") && !c.includes("kind="))).toBe(true);
    const list = screen.getByRole("list", { name: "문제" });
    expect(within(list).getByRole("link", { name: "cart" })).toHaveAttribute("href", "/inspect/d-cart");
    expect(within(list).getByText("시작 직후 종료 반복")).toBeInTheDocument();
    expect(within(list).getByText("Pod 2개 CrashLoopBackOff")).toBeInTheDocument();
    expect(within(list).getByText("35분째")).toBeInTheDocument();
    // 줄을 펼치면 경고 원문과 다른 화면으로 가는 길
    expect(within(list).queryByText("Back-off restarting failed container cart")).toBeNull();
    await userEvent.setup().click(within(list).getByRole("button", { name: "cart 펼치기" }));
    expect(within(list).getByText("Back-off restarting failed container cart")).toBeInTheDocument();
    expect(within(list).getByRole("link", { name: "관계 그래프" })).toHaveAttribute("href", "/explore?namespace=shop&uid=p-cart-7d9-a");
    expect(within(list).getByRole("link", { name: "장애 기록" })).toHaveAttribute("href", "/incidents?namespace=shop&q=cart&span=7d");
    // 묶인 워크로드의 재연으로: 문제가 시작되기 5분 전부터 지금까지
    const replay = new URL(within(list).getByRole("link", { name: "재연" }).getAttribute("href") ?? "", "http://x");
    expect(replay.pathname).toBe("/replay/d-cart");
    expect(replay.searchParams.get("to")).toBeNull();
    const from = Date.parse(replay.searchParams.get("from") ?? "");
    expect(Date.now() - from).toBeGreaterThan(39 * 60_000);
    expect(Date.now() - from).toBeLessThan(41.5 * 60_000);
  });

  it("Node 와 PV 는 네임스페이스 목록과 개수에 넣지 않고 따로 보여 준다", async () => {
    const { fn } = stub([]);
    const inner = fn.getMockImplementation();
    const zero = { healthy: 0, degraded: 0, error: 0, pending: 0, terminating: 0, unknown: 0 };
    fn.mockImplementation(async (input) => {
      const url = new URL(String(input), "http://test.local");
      const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
      if (url.pathname === "/api/v1/namespaces")
        return json({
          at: iso(0),
          items: [
            { namespace: "", total: 28, byStatus: { ...zero, healthy: 28 }, worst: "healthy", warnings: 7 },
            { namespace: "shop", total: 12, byStatus: { ...zero, healthy: 12 }, worst: "healthy", warnings: 3 },
          ],
        });
      if (url.pathname === "/api/v1/resources" && !url.searchParams.has("status")) return json({ at: iso(0), items: [], nextCursor: null, total: url.searchParams.get("kind") === "Node" ? 2 : 26 });
      return inner ? inner(input) : json({});
    });
    renderApp(page, "/");
    expect(await screen.findByText(/^1개, 리소스 12개/)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /관계 그래프로 열기/ })).toHaveLength(1);
    expect(await screen.findByRole("link", { name: "Node 2개" })).toHaveAttribute("href", "/resources/cluster?kind=Node");
    expect(screen.getByRole("link", { name: "PV 26개" })).toHaveAttribute("href", "/resources/storage?kind=PersistentVolume");
    expect(screen.getByRole("link", { name: "네임스페이스 없는 경고 7건" })).toHaveAttribute("href", "/explore?namespace=_cluster&tab=events");
  });

  it("문제가 있는 노드와 거기서 실행되는 워크로드를 원인이라고 하지 않고 잇는다", async () => {
    const node: Resource = { uid: "n1", kind: "Node", namespace: "", name: "worker-1", status: "error", reason: "NodeStatusUnknown", observedAt: iso(1), firstSeenAt: iso(500), owner: null };
    stub([pod("cart-7d9-a")], [{ resource: node, since: iso(40), affected: [{ root: deploy, status: "error", pods: 1, since: null }] }]);
    renderApp(page, "/");
    const hint = await screen.findByRole("link", { name: "노드 문제 worker-1" });
    expect(hint.getAttribute("href")).toContain("uid=n1");
    expect(hint.title).toContain("노드 응답 없음");
    expect(hint.title).toContain("원인 판정이 아닙니다");
  });

  it("문제가 시작되기 전에 바뀐 ConfigMap 을 잇고, 시작 시각을 모르는 것은 잇지 않는다", async () => {
    const conf: ResourceRef = { uid: "cm", kind: "ConfigMap", namespace: "shop", name: "shared-config" };
    const other: ResourceRef = { ...deploy, uid: "d-old", name: "since-start" };
    const affected = (since: number) => [
      { root: deploy, status: "error" as const, pods: 2, since: iso(since) },
      { root: other, status: "error" as const, pods: 1, since: iso(600) }, // 수집을 시작할 때 이미 문제였다
    ];
    const change = { resource: conf, at: iso(40), keys: ["app.yaml"], keysMore: true, keysHidden: true };
    stub([pod("cart-7d9-a")], [], [{ ...change, affected: affected(35) }, { ...change, resource: { ...conf, uid: "cm2", name: "unlinked" }, affected: affected(0).slice(1) }]);
    renderApp(page, "/");
    const hint = await screen.findByRole("link", { name: /설정 변경 shared-config/ });
    expect(hint.getAttribute("href")).toContain("uid=cm");
    expect(hint.title).toMatch(/바뀐 키: app.yaml 외 더 있음 \(볼 권한이 없는 키는 빠져 있습니다\)/);
    expect(hint.title).toContain("원인 판정이 아닙니다");
    expect(screen.queryByText("unlinked")).toBeNull();
  });

  it("앞뒤 보기: 기록된 관계로 이어진 일을 시간 순서로 놓고, 원인이라고 하지 않는다", async () => {
    const app: ResourceRef = { uid: "app", kind: "Application", namespace: "argocd", name: "shop" };
    const conf: ResourceRef = { uid: "cm", kind: "ConfigMap", namespace: "shop", name: "cart-config" };
    const other: ResourceRef = { ...deploy, uid: "d-pay", name: "payments" };
    const step = (minutesAgo: number, s: object) => ({ at: iso(minutesAgo), source: "", reason: "", ...s });
    const { calls } = stub([pod("cart-7d9-a")], [], [{ resource: conf, at: iso(38), keys: ["app.yaml"], keysMore: false, keysHidden: false, affected: [
      { root: deploy, status: "error", pods: 1, since: iso(35.5) },
      { root: other, status: "degraded", pods: 2, since: iso(30) },
    ] }], {
      "/api/v1/resources/d-cart/story": () => ({
        from: iso(95.5), to: iso(0), truncated: false, workload: { ...deploy, owner: "", createdAt: null, deletedAt: null, phases: [], points: [] }, members: [],
        steps: [
          step(45, { type: "deploy", object: app, message: "0123456789abc" }),
          step(38, { type: "config", object: conf, keys: ["app.yaml"] }),
          step(34, { type: "event", object: { uid: "p-cart-7d9-a", kind: "Pod", namespace: "shop", name: "cart-7d9-a" }, reason: "BackOff", severity: "WARN", message: "Back-off restarting failed container cart" }),
        ],
      }),
    });
    const user = userEvent.setup();
    renderApp(page, "/");
    await user.click(await screen.findByRole("button", { name: "cart 펼치기" }));
    const box = await screen.findByRole("region", { name: "cart 의 앞뒤" });
    await within(box).findByText("Argo CD 가 배포했습니다");
    expect(within(box).getByText(/원인 판정이 아닙니다/)).toBeInTheDocument();
    const titles = [...box.querySelectorAll("li")].map((e) => e.textContent);
    expect(titles).toEqual([
      "Argo CD 가 배포했습니다",
      "ConfigMap cart-config 의 값이 바뀌었습니다",
      "이 워크로드의 문제가 시작됐습니다",
      "첫 경고: BackOff",
      "payments 도 문제가 시작됐습니다",
    ].map((t) => expect.stringContaining(t)));
    expect(within(box).getByText("같은 ConfigMap(cart-config)을 쓰는 워크로드")).toBeInTheDocument();
    expect(within(box).getByText("커밋 0123456")).toBeInTheDocument();
    // 문제가 시작되기 1시간 전부터 읽는다
    const asked = calls.find((c) => c.startsWith("/api/v1/resources/d-cart/story")) ?? "";
    const from = Date.parse(new URL(asked, "http://x").searchParams.get("from") ?? "");
    expect(Math.round((Date.now() - from) / 60_000)).toBe(96);
  });

  it("문제가 없으면 그렇다고 말한다", async () => {
    stub([]);
    renderApp(page, "/");
    expect(await screen.findByRole("heading", { name: "모든 리소스가 정상입니다" })).toBeInTheDocument();
    expect(await screen.findByText("최근 1시간: 경고 이벤트가 없었습니다")).toBeInTheDocument();
  });

  it("격리된 채 남은 파드가 있으면 맨 위에 알리고 경과로 잇는다", async () => {
    stub([], [], [], {
      "/api/v1/quarantine": () => ({ from: iso(600), to: iso(0), items: [
        { pod: { uid: "q", kind: "Pod", namespace: "shop", name: "cart-x" }, workload: null, app: "cart", reason: "DemoCompromiseBlocked", quarantinedAt: iso(3), state: "held", stateAt: iso(0), phase: "Running", node: "" },
        { pod: { uid: "g", kind: "Pod", namespace: "shop", name: "cart-old" }, workload: null, app: "cart", reason: "", quarantinedAt: iso(300), state: "gone", stateAt: iso(200), phase: "", node: "" },
      ] }),
    });
    renderApp(page, "/");
    const banner = await screen.findByRole("region", { name: "격리된 파드" });
    expect(banner).toHaveTextContent("격리된 파드 1개");
    expect(banner).toHaveTextContent("shop/cart-x · DemoCompromiseBlocked");
    expect(within(banner).getByRole("link").getAttribute("href")).toContain("view=quarantine");
  });

  it("지나간 경고에는 지금 문제인 것을 빼고, 숨기면 되돌릴 수 있다", async () => {
    localStorage.clear();
    const ev = (id: string, object: ResourceRef, minutesAgo: number) => ({ id, ts: iso(minutesAgo), firstTs: null, count: 1, severity: "WARN", reason: "Unhealthy", message: "probe", component: "kubelet", object });
    const web: ResourceRef = { uid: "d-web", kind: "Deployment", namespace: "shop", name: "web" };
    const { fn } = stub([pod("cart-7d9-a")]);
    const inner = fn.getMockImplementation();
    fn.mockImplementation(async (input) =>
      String(input).includes("/events") ? new Response(JSON.stringify({ items: [ev("1", web, 2), ev("2", pod("cart-7d9-a"), 3), ev("3", web, 50)], nextCursor: null })) : inner ? inner(input) : new Response("{}"),
    );
    renderApp(page, "/");
    const list = await screen.findByRole("list", { name: "지나간 경고" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    const user = userEvent.setup();
    await user.click(within(list).getByRole("button", { name: "web 숨기기" }));
    expect(screen.queryByRole("button", { name: "web 숨기기" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "숨긴 1건 다시 보기" }));
    expect(screen.getByRole("button", { name: "web 숨기기" })).toBeInTheDocument();
  });
});
