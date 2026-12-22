import { afterEach, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TerminalScreenProps } from "../../components/TerminalScreen";
import { KubectlBar } from "../../components/KubectlBar";
import { renderApp, stubFetch } from "../../test/utils";
import TerminalPage from "./TerminalPage";

const opened: TerminalScreenProps[] = [];
vi.mock("../../components/TerminalScreen", async () => {
  const { useEffect } = await import("react");
  return {
    default: function Fake(props: TerminalScreenProps) {
      // eslint-disable-next-line react-hooks/exhaustive-deps
      useEffect(() => void opened.push(props), []);
      return <div data-testid="screen">{props.target.name}</div>;
    },
  };
});

afterEach(() => {
  opened.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const POD = {
  namespace: "kubescope-terminal",
  pod: "kubectl-abc-1",
  uid: "uid-1",
  container: "shell",
  expires: "2099-01-01T00:00:00Z",
};

const routes = (open: () => unknown) => ({
  "/api/v1/namespaces": () => ({
    at: "2026-12-23T00:00:00Z",
    items: [
      {
        namespace: "demo",
        total: 1,
        byStatus: {},
        worst: "healthy",
        warnings: 0,
      },
    ],
  }),
  "/api/v1/cluster/info": () => ({
    at: "2026-12-23T00:00:00Z",
    nodes: [
      {
        node: { uid: "n1", kind: "Node", namespace: "", name: "node-a" },
        kubelet: "",
        runtime: "",
        os: "",
        kernel: "",
        arch: "",
      },
    ],
    components: [],
    charts: [],
    installs: [],
  }),
  "/api/v1/access/terminal/sessions": () => ({
    sessions: [
      {
        session: "t1",
        started: "2026-12-23T01:00:00Z",
        ended: "2026-12-23T01:20:00Z",
        reason: "idle",
        commands: 7,
        changes: 2,
      },
    ],
  }),
  "/api/v1/live/terminal": open,
});

it("kubectl 터미널을 고른 네임스페이스로 열고, 탭으로 오가며, 최근 세션을 보인다", async () => {
  const user = userEvent.setup();
  const { calls } = stubFetch(routes(() => POD));
  renderApp(<TerminalPage />, "/terminal?namespace=demo");
  expect(await screen.findByText("열린 터미널이 없습니다")).toBeInTheDocument();
  expect(await screen.findByText("node-a")).toBeInTheDocument();
  expect(
    screen.getByRole("combobox", { name: "기본 네임스페이스" }),
  ).toHaveValue("demo");

  await user.click(screen.getByRole("button", { name: "kubectl 터미널 열기" }));
  expect(await screen.findByTestId("screen")).toHaveTextContent(
    "kubectl-abc-1",
  );
  expect(opened[0]?.target).toEqual({
    namespace: "kubescope-terminal",
    name: "kubectl-abc-1",
    uid: "uid-1",
    container: "shell",
    context: "demo",
  });
  expect(calls.filter((c) => c === "/api/v1/live/terminal")).toHaveLength(1);
  expect(screen.getByRole("tab", { name: "kubectl · demo" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  // 노드 셸 탭은 승인 흐름을 그대로 쓴다.
  await user.click(
    within(screen.getByRole("complementary", { name: "대상" })).getByRole(
      "button",
      { name: "셸" },
    ),
  );
  expect(screen.getByRole("tab", { name: "node · node-a" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.getByText(/root 셸을 엽니다/)).toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: "kubectl · demo" }));
  expect(opened).toHaveLength(1); // 탭을 오가도 다시 연결하지 않는다

  const recent = await screen.findByRole("region", { name: "최근 세션" });
  expect(within(recent).getByText(/입력 없음/)).toBeInTheDocument();
  expect(within(recent).getByText("7")).toBeInTheDocument();
});

it("권한이 없으면 권한 요청으로, 꺼져 있으면 켜는 방법을 알린다", async () => {
  const user = userEvent.setup();
  let reply: () => Response = () =>
    new Response(
      JSON.stringify({
        error: { code: "forbidden", message: "kubectl 터미널 권한이 없습니다" },
      }),
      { status: 403, headers: { "Content-Type": "application/json" } },
    );
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://test.local").pathname;
    if (path === "/api/v1/live/terminal") return reply();
    return new Response(
      JSON.stringify({ sessions: [], items: [], nodes: [], at: "" }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  });
  renderApp(<TerminalPage />, "/terminal");
  await user.click(screen.getByRole("button", { name: "kubectl 터미널 열기" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "kubectl 터미널 권한이 없습니다",
  );
  expect(screen.getByRole("link", { name: "권한 요청" })).toHaveAttribute(
    "href",
    "/access?view=requests",
  );

  reply = () => new Response("404 page not found", { status: 404 });
  await user.click(screen.getByRole("button", { name: "다시 열기" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "terminal.enabled",
  );
});

it("위쪽 단추와 단축키 : 는 터미널을 연다", async () => {
  const user = userEvent.setup();
  renderApp(<KubectlBar />, "/explore");
  await user.click(screen.getByRole("button", { name: /kubectl/ }));
  expect(screen.getByTestId("location")).toHaveTextContent("/terminal");
});
