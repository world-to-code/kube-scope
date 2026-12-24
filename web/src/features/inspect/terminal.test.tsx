import { afterEach, expect, it, vi } from "vitest";
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { TerminalScreenProps } from "../../components/TerminalScreen";
import { changeText } from "../../lib/audit";
import { hasUnsaved } from "../../lib/unsaved";
import { renderGuarded, stubFetch } from "../../test/utils";
import InspectPage from "./InspectPage";

const opened: TerminalScreenProps[] = [];
vi.mock("../../components/TerminalScreen", async () => {
  const { useEffect } = await import("react");
  return {
    default: function Fake(props: TerminalScreenProps) {
      // 처음 나타날 때만 센다: 다시 그린다고 다시 연결하면 안 된다.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      useEffect(() => void opened.push(props), []);
      return <div data-testid="screen">{props.target.container}</div>;
    },
  };
});

afterEach(() => {
  opened.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const page = (entry: string, live = true, deleted = false, kind = "Pod") => {
  const resource = {
    uid: "p1", kind, namespace: "shop", name: "web-1", status: "healthy", reason: "", observedAt: "2026-12-01T00:00:00Z", firstSeenAt: "2026-12-01T00:00:00Z",
    resourceVersion: "1", deleted, truncated: false, detail: { spec: { containers: [{ name: "app", image: "a" }, { name: "side", image: "b" }] }, status: {} },
  };
  stubFetch({
    "/api/v1/resources/p1": () => ({ at: "2026-12-01T00:00:00Z", resource, owners: [], children: [], related: [], history: [], events: [] }),
    "/api/v1/auth/me": () => ({ enabled: true, method: "local", user: { name: "u", groups: [], expiresAt: "2099-01-01T00:00:00Z" } }),
    "/api/v1/access/me": () => ({ id: "u", name: "u", root: true, grants: [], catalog: [], live }),
  });
  return renderGuarded(
    <Routes>
      <Route path="/inspect/:uid" element={<InspectPage />} />
    </Routes>,
    [entry],
  );
};

it("누를 때만 열고, 열린 동안에는 떠나기 전에 묻고, 다시 열면 새로 연결한다", async () => {
  const user = userEvent.setup();
  page("/inspect/p1?view=terminal");
  await user.selectOptions(await screen.findByRole("combobox", { name: "컨테이너" }), "side");
  expect(opened).toHaveLength(0);
  expect(screen.getByText(/노드까지 바꿀 수 있습니다/)).toBeInTheDocument();
  expect(hasUnsaved()).toBe(false);

  await user.click(screen.getByRole("button", { name: "터미널 열기" }));
  expect(await screen.findByTestId("screen")).toHaveTextContent("side");
  expect(opened[0]?.target).toEqual({ namespace: "shop", name: "web-1", uid: "p1", container: "side" });
  expect(screen.getByText("연결하는 중")).toBeInTheDocument();
  act(() => opened[0]?.onReady());
  expect(screen.getByText("연결됨 · 입력한 명령을 기록하는 중")).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "컨테이너" })).toBeDisabled();
  expect(opened).toHaveLength(1);

  await user.click(screen.getByRole("button", { name: "로그" }));
  const dialog = await screen.findByRole("dialog", { name: "이동 확인" });
  expect(dialog).toHaveTextContent("열려 있는 터미널이 닫힙니다.");
  await user.click(within(dialog).getByRole("button", { name: "머무르기" }));
  expect(screen.getByTestId("screen")).toBeInTheDocument();

  act(() => opened[0]?.onEnd("idle"));
  expect(screen.getByText("15분 동안 입력이 없어 닫았습니다.")).toBeInTheDocument();
  expect(screen.getByTestId("screen")).toBeInTheDocument(); // 끝난 화면은 남긴다
  expect(hasUnsaved()).toBe(false);

  await user.click(screen.getByRole("button", { name: "다시 열기" }));
  expect(opened).toHaveLength(2);
  act(() => opened[0]?.onEnd("ended")); // 앞의 연결이 늦게 알린 것은 무시한다
  expect(screen.getByText("연결하는 중")).toBeInTheDocument();
  act(() => opened[1]?.onEnd("access_lost"));
  expect(screen.queryByTestId("screen")).toBeNull();
  expect(screen.getByText(/화면을 지웠습니다/)).toBeInTheDocument();
});

it.each([
  ["실시간 조회를 켜지 않은 설치", "", false, false, "Pod"],
  ["삭제된 Pod", "", true, true, "Pod"],
  ["과거 시점", "&at=2026-12-01T00:00:00Z", true, false, "Pod"],
  ["Pod가 아닌 것", "", true, false, "Deployment"],
])("%s에서는 터미널이 없다", async (_, extra, live, deleted, kind) => {
  page(`/inspect/p1?view=terminal${extra}`, live, deleted, kind);
  expect(await screen.findByRole("tab", { name: "정보" })).toHaveAttribute("aria-selected", "true");
  // 로그인 정보를 받은 뒤에도 없어야 한다.
  await act(() => new Promise((r) => setTimeout(r, 50)));
  expect(screen.queryByRole("tab", { name: "터미널" })).toBeNull();
  expect(screen.queryByRole("button", { name: "터미널" })).toBeNull();
});

it("감사 기록에서 시작과 결과를 구분한다", () => {
  const entry = (phase: string) => ({ action: "pod.exec", outcome: "allowed" as const, detail: { phase } });
  expect(changeText(entry("started"))).toContain("시작함");
  expect(changeText(entry("done"))).toBe("마침");
});
