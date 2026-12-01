import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { ResourceDetailResponse } from "../../api/types";
import { describeResource, describeText } from "../../lib/describe";
import { renderApp, stubFetch } from "../../test/utils";
import { DetailPanel } from "../explorer/DetailPanel";
import InspectPage from "./InspectPage";
import LogsPage from "./LogsPage";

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
      <Route path="/inspect/:uid" element={<InspectPage />} />
      <Route path="/logs" element={<LogsPage />} />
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
    expect(pre.textContent).toBe("kind: Pod\nspec:\n  args:\n    - <가림>\n");
    expect(screen.getByText(/그대로 적용하지 마세요/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "숨기기" }));
    expect(screen.queryByLabelText("web-1 YAML")).toBeNull();
  });

  it("로그 메뉴에서 고른 Pod 는 지금 시점의 로그 탭으로 연다", async () => {
    stub(true);
    page("/logs?namespace=shop&at=2026-11-30T00:00:00Z");
    const link = await screen.findByRole("link", { name: /web-1/ });
    expect(link).toHaveAttribute("href", "/inspect/p1?namespace=shop&view=logs");
    await userEvent.setup().type(screen.getByRole("searchbox", { name: "Pod 찾기" }), "없는 것");
    expect(screen.queryByRole("link", { name: /web-1/ })).toBeNull();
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
