import { afterEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { ResourceDetailResponse } from "../../api/types";
import { describeResource, describeText } from "../../lib/describe";
import { renderApp, renderGuarded, stubFetch } from "../../test/utils";
import { DetailPanel } from "../explorer/DetailPanel";
import InspectPage from "./InspectPage";
import { hasUnsaved, useUnsaved } from "../../lib/unsaved";
import Workspace, { LogsRedirect } from "./Workspace";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const pod = {
  uid: "p1", kind: "Pod", namespace: "shop", name: "web-1", status: "healthy", reason: "", observedAt: "2026-12-01T00:00:00Z", firstSeenAt: "2026-12-01T00:00:00Z",
  resourceVersion: "1", deleted: false, truncated: false,
  detail: { meta: { labels: { app: "web" } }, spec: { containers: [{ name: "app", image: "web:1" }], initContainers: [{ name: "migrate", image: "m:1" }] }, status: {} },
};
const detail = {
  at: "2026-12-01T00:00:00Z", resource: pod, owners: [], children: [], related: [], history: [],
  events: [{ id: "e1", ts: "2026-12-01T00:00:00Z", firstTs: null, count: 1, severity: "INFO", reason: "Started", message: "Started container\napp", component: "kubelet", object: pod }],
} as unknown as ResourceDetailResponse;

const stub = (live: boolean) =>
  stubFetch({
    "/api/v1/resources/p1": () => detail,
    "/api/v1/resources": () => ({ at: detail.at, items: [pod], total: 1, nextCursor: null }),
    "/api/v1/auth/me": () => ({ enabled: true, method: "local", user: { name: "u", groups: [], expiresAt: "2099-01-01T00:00:00Z" } }),
    "/api/v1/access/me": () => ({ id: "u", name: "u", root: true, grants: [], catalog: [], live }),
    "/api/v1/live/resources/yaml": () => ({ object: { kind: "Pod", spec: { args: ["<가림>"] } }, masked: 1, readAt: "2026-12-01T00:00:00Z" }),
    "/api/v1/live/pods/logs": () => ({ text: "hello log", truncated: false, readAt: "2026-12-01T00:00:00Z" }),
  });
const page = (entry: string) =>
  renderApp(
    <Routes>
      <Route path="/inspect" element={<Workspace />}>
        <Route path=":uid" element={<InspectPage />} />
      </Route>
      <Route path="/logs" element={<LogsRedirect />} />
      <Route path="/explore" element={<DetailPanel />} />
    </Routes>,
    entry,
  );

describe("자세히 보기", () => {
  it("정보를 다 펼쳐 보여 주고, 로그 탭은 누를 때만 읽는다", async () => {
    const { calls } = stub(true);
    const user = userEvent.setup();
    page("/inspect/p1");
    // 컨테이너는 표로 (init 은 꼬리표), 이름·종류처럼 머리에 있는 것은 기본 정보에서 뺀다
    const table = await screen.findByRole("region", { name: "컨테이너" });
    expect(within(table).getAllByRole("row").map((r) => r.textContent)).toEqual(expect.arrayContaining([expect.stringContaining("web:1"), expect.stringContaining("migrateinit")]));
    expect(within(screen.getByRole("region", { name: "기본 정보" })).queryByText("web-1")).toBeNull();
    expect(within(screen.getByRole("region", { name: "라벨" })).getByText("app=web")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "이벤트" })).getByText(/Started container/)).toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: "로그" }));
    expect(screen.getByTestId("location")).toHaveTextContent("view=logs");
    expect(within(screen.getByLabelText("컨테이너")).getAllByRole("option").map((o) => o.textContent)).toEqual(["app", "migrate"]);
    expect(calls.some((c) => c.includes("/live/"))).toBe(false);
    await user.click(screen.getByRole("button", { name: "로그 보기" }));
    expect(await screen.findByText("hello log")).toBeInTheDocument();
  });

  it("이 리소스를 대상으로 한 수정안이 있으면 머리에 한 줄로 보이고 수정안 화면으로 간다", async () => {
    const now = new Date().toISOString();
    const fix = { id: "f3a9c1aa00bb", state: "ready", label: "PR 을 올릴 수 있음", terminal: false, kind: "config", title: "web 설정 수정안", attempts: 1,
      targets: [{ kind: "Pod", namespace: "shop", name: "web-1" }], changes: [], impact: [], history: [], createdBy: "dev", createdVia: "kubescope", createdAt: now, updatedAt: now };
    const { calls } = stubFetch({
      "/api/v1/resources/p1": () => detail,
      "/api/v1/auth/me": () => ({ enabled: true, method: "local", user: { name: "u", groups: [], expiresAt: "2099-01-01T00:00:00Z" } }),
      "/api/v1/access/me": () => ({ id: "u", name: "u", root: true, grants: [], catalog: [], live: false }),
      "/api/v1/fixes": () => ({ items: [fix, { ...fix, id: "aaaabbbbcccc", title: "다른 것" }] }),
    });
    page("/inspect/p1");
    const strip = await screen.findByLabelText("이 리소스의 수정안");
    expect(within(strip).getByRole("link", { name: /web 설정 수정안/ })).toHaveAttribute("href", "/fixes/f3a9c1aa00bb");
    expect(within(strip).getByText("PR 을 올릴 수 있음")).toBeInTheDocument();
    expect(within(strip).getByRole("link", { name: "외 1개" })).toBeInTheDocument();
    expect(calls.find((c) => c.startsWith("/api/v1/fixes"))).toMatch(/kind=Pod/);
    expect(calls.find((c) => c.startsWith("/api/v1/fixes"))).toMatch(/name=web-1/);
  });

  it("수정안이 없으면 머리에 아무것도 더하지 않는다", async () => {
    stub(false);
    page("/inspect/p1");
    await screen.findByRole("region", { name: "이벤트" });
    expect(screen.queryByLabelText("이 리소스의 수정안")).toBeNull();
  });

  it("실시간 조회를 켜지 않은 설치에서는 로그 주소로 와도 정보만 보인다", async () => {
    stub(false);
    page("/inspect/p1?view=logs");
    expect(await screen.findByRole("region", { name: "이벤트" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "로그" })).toBeNull();
  });

  it("YAML 은 누를 때만 읽고, 가린 곳이 있으면 알리고, 숨기면 지운다", async () => {
    const { calls } = stub(true);
    const user = userEvent.setup();
    page("/inspect/p1?view=yaml");
    await screen.findByRole("button", { name: "YAML 보기" });
    expect(calls.some((c) => c.includes("/live/"))).toBe(false);
    await user.click(screen.getByRole("button", { name: "YAML 보기" }));
    const pre = await screen.findByLabelText("web-1 YAML");
    expect(pre).toHaveValue("kind: Pod\nspec:\n  args:\n    - <가림>\n");
    expect(screen.getByText(/그대로 적용하지 마세요/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "숨기기" }));
    expect(screen.queryByLabelText("web-1 YAML")).toBeNull();
  });

  it("예전 로그 주소는 Pod 목록으로 가고, 고르면 로그 탭이 열린다", async () => {
    stub(true);
    page("/logs?namespace=shop");
    const link = await screen.findByRole("link", { name: /web-1/ });
    expect(link).toHaveAttribute("href", "/inspect/p1?namespace=shop&kind=Pod&view=logs");
    await userEvent.setup().type(screen.getByRole("searchbox", { name: "리소스 찾기" }), "없는 것");
    expect(screen.queryByRole("link", { name: /web-1/ })).toBeNull();
  });

  it("관계 그래프 옆 상자의 자세히 보기로 들어가면 위치 줄이 들어온 곳을 보이고, 첫 칸으로 돌아온다", async () => {
    stub(true);
    const user = userEvent.setup();
    page("/explore?uid=p1&namespace=shop");
    await user.click(await screen.findByRole("link", { name: "자세히 보기" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/inspect/p1?namespace=shop&from=graph");
    const trail = await screen.findByRole("navigation", { name: "위치" });
    expect(trail).toHaveTextContent(/관계 그래프.*shop.*web-1/);
    await user.click(within(trail).getByRole("link", { name: "관계 그래프" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/explore?uid=p1&namespace=shop");
  });

  it("주소를 바로 열었으면 위치 줄의 첫 칸은 종류 묶음의 목록으로 간다", async () => {
    stub(true);
    page("/inspect/p1?namespace=shop");
    const trail = await screen.findByRole("navigation", { name: "위치" });
    expect(trail).toHaveTextContent(/리소스.*워크로드.*web-1/);
    expect(within(trail).getByRole("link", { name: "리소스" })).toHaveAttribute("href", expect.stringContaining("/resources/workloads?namespace=shop"));
  });

  it("기록 탭은 상태 변화와 이벤트를 한 시간 줄로 보여 준다", async () => {
    stub(true);
    const user = userEvent.setup();
    page("/inspect/p1");
    await user.click(await screen.findByRole("tab", { name: /^기록/ }));
    expect(screen.getByTestId("location")).toHaveTextContent("view=history");
    expect(within(screen.getByRole("list", { name: "상태와 이벤트" })).getByText(/Started container/)).toBeInTheDocument();
  });

  it("기록 탭에 그 워크로드의 장애와 수정안도 같은 줄에 끼운다", async () => {
    const owner = { uid: "rs1", kind: "Pod" as const, namespace: "shop", name: "web-1" };
    stubFetch({
      "/api/v1/resources/p1": () => detail,
      "/api/v1/resources": () => ({ at: detail.at, items: [pod], total: 1, nextCursor: null }),
      "/api/v1/auth/me": () => ({ enabled: true, method: "local", user: { name: "u", groups: [], expiresAt: "2099-01-01T00:00:00Z" } }),
      "/api/v1/access/me": () => ({ id: "u", name: "u", root: true, grants: [], catalog: [], live: false }),
      "/api/v1/incidents": () => ({ from: detail.at, to: detail.at, more: false, items: [{ id: "i1", root: owner, start: "2026-12-01T00:00:00Z", end: null, severe: true, reasons: [{ reason: "CrashLoopBackOff", resources: 1 }], restarts: 3, oomKills: 0, members: [{ resource: owner, start: "2026-12-01T00:00:00Z", end: null, reasons: ["CrashLoopBackOff"], restarts: 3, oomKills: 0 }], memberCount: 1, warnings: null }] }),
      "/api/v1/fixes": () => ({ items: [{ id: "f1", state: "ready", label: "준비됨", terminal: false, kind: "config", title: "메모리 한도 올리기", attempts: 0, targets: [], changes: [], impact: [], history: [], createdBy: "bot", createdVia: "", createdAt: "2026-12-01T00:05:00Z", updatedAt: "2026-12-01T00:05:00Z", count: 1, last: "" }] }),
    });
    const user = userEvent.setup();
    page("/inspect/p1");
    await user.click(await screen.findByRole("tab", { name: /^기록/ }));
    const line = screen.getByRole("list", { name: "상태와 이벤트" });
    expect(await within(line).findByRole("link", { name: "장애 시작" })).toHaveAttribute("href", expect.stringContaining("/incidents/i1"));
    expect(await within(line).findByRole("link", { name: "수정안 만듦" })).toHaveAttribute("href", expect.stringContaining("/fixes/f1"));
    expect(within(line).getByText(/메모리 한도 올리기/)).toBeInTheDocument();
  });

  it("고르기 화면은 찾기가 먼저이고, 종류를 바꾸면 그 종류를 읽는다. 리소스를 열면 목록 없이 전체 너비다", async () => {
    const { calls } = stub(true);
    page("/inspect");
    expect(await screen.findByRole("searchbox", { name: "리소스 찾기" })).toHaveFocus();
    await userEvent.setup().selectOptions(screen.getByLabelText("종류"), "Node");
    expect(screen.getByTestId("location").textContent).toBe("/inspect?kind=Node");
    expect(calls.some((c) => c.includes("kind=Node"))).toBe(true);
  });

  it("리소스를 열면 고르기 목록을 읽지 않는다", async () => {
    const { calls } = stub(true);
    page("/inspect/p1");
    await screen.findByRole("navigation", { name: "위치" });
    expect(screen.queryByRole("searchbox", { name: "리소스 찾기" })).toBeNull();
    expect(calls.some((c) => c.startsWith("/api/v1/resources?") && c.includes("kind=Pod"))).toBe(false);
  });

  it("고치던 글이 있으면 묻고, 머무르면 옮기지 않는다", async () => {
    stub(true);
    function Dirty() {
      useUnsaved(true);
      return null;
    }
    const user = userEvent.setup();
    const { unmount, router } = renderGuarded(
      <>
        <Dirty />
        <Routes>
          <Route path="/inspect" element={<Workspace />}>
            <Route path=":uid" element={<InspectPage />} />
          </Route>
        </Routes>
      </>,
      ["/access", "/inspect/p1"],
    );
    const at = () => screen.getByTestId("location").textContent;
    const stay = async () => {
      const dialog = await screen.findByRole("dialog", { name: "이동 확인" });
      expect(dialog).toHaveTextContent("고치던 YAML이 사라집니다.");
      await user.click(within(dialog).getByRole("button", { name: "머무르기" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "이동 확인" })).toBeNull());
    };
    await user.click(await screen.findByRole("tab", { name: "YAML" }));
    await stay();
    await user.click(within(screen.getByRole("navigation", { name: "위치" })).getAllByRole("link")[0] as HTMLElement);
    await stay();
    // 왼쪽 메뉴, 브라우저의 뒤로 가기, 과거 시점으로 옮기기도 묻는다.
    for (const go of [() => router.navigate("/settings"), () => router.navigate(-1), () => router.navigate("/inspect/p1?at=2026-12-01T00:00:00Z")]) {
      await act(async () => void (await go()));
      await stay();
      await waitFor(() => expect(router.state.blockers.values().next().value?.state).toBe("unblocked"));
      expect(at()).toBe("/inspect/p1");
    }
    // 쓰던 것이 그대로인 이동은 묻지 않는다.
    await act(async () => void (await router.navigate("/inspect/p1?kind=Node")));
    expect(at()).toBe("/inspect/p1?kind=Node");
    expect(screen.queryByRole("dialog", { name: "이동 확인" })).toBeNull();
    // 버리기로 하면 옮긴다.
    await act(async () => void (await router.navigate("/settings")));
    await user.click(await screen.findByRole("button", { name: "버리고 이동" }));
    await waitFor(() => expect(at()).toBe("/settings"));
    unmount();
    expect(hasUnsaved()).toBe(false);
  });
});

it("복사할 글은 여러 줄인 값을 들여 쓴다", () => {
  const text = describeText(describeResource(detail, Date.parse(detail.at)));
  expect(text).toContain("기본 정보:\n  이름: web-1\n");
  expect(text).toContain("  app:\n    이미지: web:1\n");
  expect(text).toContain("Started:\n    Started container\n    app\n");
});

it("옆 상자는 요약 · 관계 · 기록 탭으로 나뉘고, 라벨 같은 긴 것은 자세히 보기로 보낸다", async () => {
  stub(false);
  const user = userEvent.setup();
  renderApp(<DetailPanel />, "/explore?uid=p1");
  const tabs = await screen.findByRole("tablist", { name: "상세" });
  expect(within(tabs).getAllByRole("tab").map((t) => t.textContent?.replace(/\d+$/, ""))).toEqual(["요약", "관계", "기록"]);
  expect(within(tabs).getByRole("tab", { name: "요약" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("heading", { name: /^라벨/ })).toBeNull();
  expect(screen.getByRole("link", { name: "자세히 보기" })).toBeInTheDocument();

  await user.click(within(tabs).getByRole("tab", { name: /^기록/ }));
  const line = screen.getByRole("list", { name: "상태와 이벤트" });
  expect(within(line).getByText(/Started container/)).toBeInTheDocument();
  expect(screen.getByTestId("location")).toHaveTextContent("panel=history");
});
