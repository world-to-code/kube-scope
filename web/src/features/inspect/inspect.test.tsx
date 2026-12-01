import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { ResourceDetailResponse } from "../../api/types";
import { describeResource, describeText } from "../../lib/describe";
import { renderApp, stubFetch } from "../../test/utils";
import { DetailPanel } from "../explorer/DetailPanel";
import InspectPage from "./InspectPage";
import { confirmLeave, useUnsaved } from "../../lib/unsaved";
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
    const basic = await screen.findByRole("region", { name: "기본 정보" });
    expect(within(basic).getByText("web-1")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "이벤트" })).getByText(/Started container/)).toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: "로그" }));
    expect(screen.getByTestId("location")).toHaveTextContent("view=logs");
    expect(within(screen.getByLabelText("컨테이너")).getAllByRole("option").map((o) => o.textContent)).toEqual(["app", "migrate"]);
    expect(calls.some((c) => c.includes("/live/"))).toBe(false);
    await user.click(screen.getByRole("button", { name: "로그 보기" }));
    expect(await screen.findByText("hello log")).toBeInTheDocument();
  });

  it("실시간 조회를 켜지 않은 설치에서는 로그 주소로 와도 정보만 보인다", async () => {
    stub(false);
    page("/inspect/p1?view=logs");
    expect(await screen.findByRole("region", { name: "기본 정보" })).toBeInTheDocument();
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

  it("오른쪽 탭의 자세히 보기로 들어갔다가 뒤로 돌아온다", async () => {
    stub(true);
    const user = userEvent.setup();
    page("/explore?uid=p1&namespace=shop");
    await user.click(await screen.findByRole("link", { name: "자세히 보기" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/inspect/p1?namespace=shop");
    expect(await screen.findByRole("link", { name: /web-1/, current: "page" })).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "뒤로" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/explore?uid=p1&namespace=shop");
  });

  it("주소를 바로 열었으면 뒤로는 목록으로 간다", async () => {
    stub(true);
    page("/inspect/p1?namespace=shop");
    await userEvent.setup().click(await screen.findByRole("button", { name: "뒤로" }));
    expect(screen.getByTestId("location").textContent).toBe("/inspect?namespace=shop");
    expect(screen.getByText("리소스를 고르세요")).toBeInTheDocument();
  });

  it("종류를 정하지 않으면 열어 둔 리소스의 종류를 보여 주고, 바꿔도 보던 것은 그대로다", async () => {
    const { calls } = stub(true);
    page("/inspect/p1?view=yaml");
    await screen.findByRole("link", { name: /web-1/, current: "page" });
    await userEvent.setup().selectOptions(screen.getByLabelText("종류"), "Node");
    expect(screen.getByTestId("location").textContent).toBe("/inspect/p1?view=yaml&kind=Node");
    expect(calls.some((c) => c.includes("kind=Node"))).toBe(true);
  });

  it("고치던 글이 있으면 묻고, 취소하면 옮기지 않는다", async () => {
    stub(true);
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    function Dirty() {
      useUnsaved(true);
      return null;
    }
    const user = userEvent.setup();
    const { unmount } = renderApp(
      <>
        <Dirty />
        <Routes>
          <Route path="/inspect" element={<Workspace />}>
            <Route path=":uid" element={<InspectPage />} />
          </Route>
        </Routes>
      </>,
      "/inspect/p1",
    );
    await user.click(await screen.findByRole("button", { name: "YAML" }));
    await user.click(screen.getByRole("button", { name: "뒤로" }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("location").textContent).toBe("/inspect/p1");
    unmount();
    expect(confirmLeave()).toBe(true);
  });
});

it("복사할 글은 여러 줄인 값을 들여 쓴다", () => {
  const text = describeText(describeResource(detail, Date.parse(detail.at)));
  expect(text).toContain("기본 정보:\n  이름: web-1\n");
  expect(text).toContain("  app:\n    이미지: web:1\n");
  expect(text).toContain("Started:\n    Started container\n    app\n");
});

it("상세에서 숨긴 항목은 다시 열어도 숨겨져 있고, 몇 개인지 보이고, 한 번에 되돌린다", async () => {
  stub(false);
  const user = userEvent.setup();
  const first = renderApp(<DetailPanel />, "/explore?uid=p1");
  await user.click(await screen.findByRole("button", { name: "보일 항목 고르기" }));
  await user.click(screen.getByRole("checkbox", { name: "라벨" }));
  expect(screen.queryByRole("heading", { name: /^라벨/ })).toBeNull();
  expect(screen.getByText("1개 숨김")).toBeInTheDocument();
  first.unmount();

  renderApp(<DetailPanel />, "/explore?uid=p1");
  expect(await screen.findByText("1개 숨김")).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: /^라벨/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "모두 보기" }));
  expect(screen.getByRole("heading", { name: /^라벨/ })).toBeInTheDocument();
});
