import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { StoryMember, StoryResponse, StoryStep } from "../../api/types";
import { resetRefreshForTest } from "../../lib/refresh";
import { formatClock } from "../../lib/time";
import { renderApp, stubFetch } from "../../test/utils";
import ReplayPage from "./ReplayPage";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  resetRefreshForTest();
});

// 한 시간 전에 시작한 10분짜리 구간. 2분째에 Pod 하나가 교체된다.
const T0 = Math.floor((Date.now() - 3_600_000) / 60_000) * 60_000;
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const clock = (s: number) => formatClock(T0 + s * 1000, T0 + 600_000);
const FROM = at(0).replace(".000Z", "Z");
const TO = at(600).replace(".000Z", "Z");

function member(p: Partial<StoryMember> & { name: string }): StoryMember {
  return { uid: p.name, kind: "Pod", namespace: "shop", owner: "", createdAt: null, deletedAt: null, phases: [], points: [], ...p };
}
const deploy = member({ name: "web", kind: "Deployment" });
const oldRs = member({ name: "web-old", kind: "ReplicaSet", owner: "web", points: [{ at: at(0), status: "healthy", reason: "", desired: 1, ready: 1 }] });
const newRs = member({ name: "web-new", kind: "ReplicaSet", owner: "web", createdAt: at(120), points: [{ at: at(120), status: "pending", reason: "", desired: 1, ready: 0 }] });
const freshPod = member({
  name: "web-new-aaa",
  owner: "web-new",
  createdAt: at(120.2),
  node: "worker-1",
  images: ["registry.example/shop/web:1.4.2"],
  phases: [
    { name: "scheduled", at: at(120) },
    { name: "pulling", at: at(121) },
    { name: "pulled", at: at(125) },
    { name: "created", at: at(125) },
    { name: "started", at: at(126) },
    { name: "ready", at: at(133.4) },
  ],
  points: [{ at: at(120.2), status: "pending", reason: "Pending" }, { at: at(133.4), status: "healthy", reason: "" }],
});
const oldPod = member({
  name: "web-old-zzz",
  owner: "web-old",
  node: "worker-2",
  deletedAt: at(165),
  phases: [{ name: "killing", at: at(134) }],
  points: [{ at: at(0), status: "healthy", reason: "" }, { at: at(134.3), status: "terminating", reason: "Terminating" }],
});
const refOf = (m: StoryMember) => ({ uid: m.uid, kind: m.kind, namespace: m.namespace, name: m.name });
const ev = (s: number, source: string, reason: string, object: StoryMember, message: string, severity: "INFO" | "WARN" = "INFO"): StoryStep => ({ at: at(s), type: "event", source, reason, message, severity, count: 1, object: refOf(object) });
const STORY: StoryResponse = {
  from: FROM,
  to: TO,
  truncated: false,
  workload: {
    ...deploy,
    points: [
      { at: at(0), status: "healthy", reason: "", desired: 1, ready: 1, upToDate: 1, available: 1 },
      { at: at(133.4), status: "healthy", reason: "RollingUpdate", desired: 1, ready: 2, upToDate: 1, available: 2 },
      { at: at(134.3), status: "healthy", reason: "", desired: 1, ready: 1, upToDate: 1, available: 1 },
    ],
  },
  members: [oldRs, newRs, freshPod, oldPod],
  steps: [
    ev(120, "deployment-controller", "ScalingReplicaSet", deploy, "Scaled up replica set web-new from 0 to 1"),
    ev(120, "replicaset-controller", "SuccessfulCreate", newRs, "Created pod: web-new-aaa"),
    ev(120, "default-scheduler", "Scheduled", freshPod, "Successfully assigned shop/web-new-aaa to worker-1"),
    ev(121, "kubelet", "Pulling", freshPod, 'Pulling image "registry.example/shop/web:1.4.2"'),
    ev(125, "kubelet", "Pulled", freshPod, 'Successfully pulled image "registry.example/shop/web:1.4.2" in 4.0s.'),
    ev(128, "kubelet", "Unhealthy", freshPod, "Readiness probe failed: HTTP probe failed with statuscode: 503", "WARN"),
    { at: at(133.4), type: "change", source: "", reason: "", change: "Updated", status: "healthy", prevStatus: "pending", object: refOf(freshPod) },
    ev(134, "kubelet", "Killing", oldPod, "Stopping container web"),
    { at: at(165), type: "change", source: "", reason: "Terminating", change: "Deleted", status: "terminating", prevStatus: "terminating", object: refOf(oldPod) },
  ],
};

const page = (
  <Routes>
    <Route path="/replay/:uid" element={<ReplayPage />} />
  </Routes>
);
const stub = (story: StoryResponse = STORY) => stubFetch({ "/api/v1/resources/web/story": () => story });
const steps = () => within(screen.getByRole("list", { name: "단계 기록" })).getAllByRole("listitem");
const current = () => within(screen.getByRole("list", { name: "단계 기록" })).getAllByRole("button").find((b) => b.getAttribute("aria-current") === "step");
const stateText = () => screen.getByTestId("state-at").textContent ?? "";
const param = (key: string) => new URLSearchParams((screen.getByTestId("location").textContent ?? "").split("?")[1] ?? "").get(key);

describe("ReplayPage", () => {
  it("받은 기록으로 한 줄 요약, Pod 줄, 단계 기록을 그린다", async () => {
    const { calls } = stub();
    renderApp(page, `/replay/web?from=${FROM}&to=${TO}`);
    expect(await screen.findByTestId("headline")).toHaveTextContent(`web: ${clock(120)} 에 새 ReplicaSet 이 만들어지고 Pod 1개가 교체됐습니다. 새 Pod 가 준비되기까지 13초, 예전 Pod 가 다 사라지기까지 45초 걸렸습니다.`);
    expect(calls[0]).toBe(`/api/v1/resources/web/story?from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}`);
    expect(screen.getByText("끝이 고정된 과거 구간이라 자동 갱신하지 않습니다")).toBeInTheDocument();

    // 새 ReplicaSet 이 먼저, 그 아래 Pod 줄에 노드와 이미지
    const groups = screen.getAllByRole("region", { name: /^ReplicaSet / });
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual(["ReplicaSet web-new", "ReplicaSet web-old"]);
    const lane = within(groups[0] as HTMLElement).getByRole("listitem");
    expect(lane).toHaveTextContent("web-new-aaa");
    expect(lane).toHaveTextContent("worker-1 · web:1.4.2");
    expect([...lane.querySelectorAll("[data-seg]")].map((e) => e.getAttribute("data-seg"))).toEqual(["scheduled", "pulling", "created", "started", "ready"]);
    const oldLane = within(groups[1] as HTMLElement).getByRole("listitem");
    expect(oldLane).toHaveAccessibleName(/구간 전부터 있음/);
    expect([...oldLane.querySelectorAll("[data-seg]")].map((e) => e.getAttribute("data-seg"))).toEqual(["ready", "killing"]);

    // 줄에 초점을 주면 단계별 시각과 머문 시간
    fireEvent.focus(lane);
    expect(within(lane).getByRole("tooltip")).toHaveTextContent("이미지 받기 4초");
    fireEvent.blur(lane);

    // 단계 기록: 누가 · 대상 · 무슨 일, 경고는 강조
    const rows = steps();
    expect(rows).toHaveLength(9);
    expect(rows[0]).toHaveTextContent("Deployment 컨트롤러");
    expect(rows[0]).toHaveTextContent("ReplicaSet web-new 의 Pod 를 0개에서 1개로 늘렸습니다");
    expect(rows[2]).toHaveTextContent("스케줄러");
    expect(rows[2]).toHaveTextContent("노드 worker-1 에 배정했습니다");
    expect(rows[5]).toHaveTextContent("경고: 준비 상태 검사(readiness)에 실패했습니다");
    expect(rows[5]).toHaveTextContent("Readiness probe failed");
    expect(rows[6]).toHaveTextContent("상태 변화");
    // 한계를 한 번 적어 둔다
    expect(screen.getByText(/변경을 일으킨 사람이나 도구가 아닙니다/)).toBeInTheDocument();
  });

  it("←/→ 로 단계를 옮기면 커서, 강조된 단계, '이 시각의 상태', URL 의 t 가 같이 움직인다", async () => {
    stub();
    renderApp(page, `/replay/web?from=${FROM}&to=${TO}`);
    await screen.findByTestId("headline");
    // 처음에는 끝: 마지막 단계가 강조되고 새 Pod 만 남아 있다
    expect(current()).toHaveTextContent("지워졌습니다");
    expect(stateText()).toContain("Pod 1개: 준비 완료 1");
    expect(param("t")).toBeNull();

    fireEvent.keyDown(window, { key: "ArrowLeft" }); // 마지막 단계의 시각
    fireEvent.keyDown(window, { key: "ArrowLeft" }); // 그 앞 단계 (Killing)
    expect(current()).toHaveTextContent("컨테이너를 멈추고 있습니다");
    expect(stateText()).toContain(clock(134));
    expect(stateText()).toContain("준비 2/1");
    expect(stateText()).toContain("Pod 2개: 준비 완료 1 · 종료 중 1");
    await waitFor(() => expect(param("t")).toBe(at(134)));

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    fireEvent.keyDown(window, { key: "ArrowLeft" }); // 경고 (128초)
    expect(current()).toHaveTextContent("준비 상태 검사(readiness)에 실패했습니다");
    expect(stateText()).toContain("Pod 2개: 시작됨 1 · 준비 완료 1");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(current()).toHaveTextContent("상태가 대기에서 정상(으)로 바뀌었습니다");

    // 단계 버튼도 같은 일을 한다. 행을 누르면 그 시각으로 간다.
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "이전 단계" }));
    expect(current()).toHaveTextContent("준비 상태 검사(readiness)에 실패했습니다");
    await user.click(within(steps()[3] as HTMLElement).getByRole("button"));
    expect(current()).toHaveTextContent("이미지를 받기 시작했습니다");
    expect(stateText()).toContain("이미지 받는 중 1");
    // 탐색기로: 이 시각과 워크로드를 들고 간다
    const link = screen.getByRole("link", { name: /이 시각의 클러스터 보기/ });
    expect(link.getAttribute("href")).toBe(`/explore?at=${encodeURIComponent(at(121).replace(".000Z", "Z"))}&uid=web`);
  });

  it("스페이스로 재생/일시정지한다. 끝에서 재생하면 처음부터", async () => {
    stub();
    renderApp(page, `/replay/web?from=${FROM}&to=${TO}`);
    await screen.findByTestId("headline");
    const play = screen.getByRole("button", { name: "처음부터" });
    expect(play).toHaveAttribute("aria-pressed", "false");
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(screen.getByRole("button", { name: "일시정지" })).toHaveAttribute("aria-pressed", "true");
    expect(current()).toBeUndefined(); // 처음으로 돌아가 아직 아무 일도 없다
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(screen.getByRole("button", { name: "재생" })).toHaveAttribute("aria-pressed", "false");
    // 입력 칸에서 누른 키는 건드리지 않는다
    fireEvent.keyDown(screen.getByRole("combobox", { name: "누가" }), { key: "ArrowRight" });
    expect(current()).toBeUndefined();
  });

  it("누가·대상으로 단계를 거르면 URL 에 남고, 단계 이동도 걸러진 것만 지난다", async () => {
    stub();
    const user = userEvent.setup();
    renderApp(page, `/replay/web?from=${FROM}&to=${TO}`);
    await screen.findByTestId("headline");
    await user.selectOptions(screen.getByRole("combobox", { name: "누가" }), "kubelet (노드)");
    expect(param("actor")).toBe("kubelet");
    expect(steps()).toHaveLength(4);
    expect(screen.getByText(/4건 \(전체 9건 중\)/)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(current()).toHaveTextContent("컨테이너를 멈추고 있습니다");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(current()).toHaveTextContent("준비 상태 검사(readiness)에 실패했습니다");

    await user.selectOptions(screen.getByRole("combobox", { name: "대상" }), "Pod web-old-zzz");
    expect(param("obj")).toBe("web-old-zzz");
    expect(steps()).toHaveLength(1);
    await user.selectOptions(screen.getByRole("combobox", { name: "누가" }), "상태 변화");
    expect(param("actor")).toBe("__change");
    expect(steps()).toHaveLength(1);
    expect(steps()[0]).toHaveTextContent("지워졌습니다");
    await user.selectOptions(screen.getByRole("combobox", { name: "누가" }), "스케줄러");
    expect(screen.getByText("고른 조건에 맞는 단계가 없습니다.")).toBeInTheDocument();
  });

  it("구간에 변화가 없으면 그렇게 말하고 넓힐 수 있게 한다. to 가 없으면 '지금까지' 로 받는다", async () => {
    const quiet: StoryResponse = { ...STORY, to: new Date().toISOString(), workload: { ...STORY.workload, points: STORY.workload.points.slice(0, 1) }, members: [oldRs, { ...oldPod, deletedAt: null, phases: [], points: oldPod.points.slice(0, 1) }], steps: [] };
    const { calls } = stub(quiet);
    const user = userEvent.setup();
    renderApp(page, "/replay/web");
    expect(await screen.findByTestId("headline")).toHaveTextContent("web: 이 구간에는 변화가 없습니다.");
    expect(screen.getByText(/구간을 넓혀 보세요/)).toBeInTheDocument();
    expect(screen.getByText(/지금까지 이어지는 구간 — 10초마다 갱신/)).toBeInTheDocument();
    const first = new URL(calls[0] ?? "", "http://x");
    expect(first.searchParams.get("to")).toBeNull();
    expect(Date.now() - Date.parse(first.searchParams.get("from") ?? "")).toBeGreaterThan(3_590_000);
    await user.click(screen.getByRole("button", { name: "최근 6시간" }));
    await waitFor(() => expect(Date.now() - Date.parse(param("from") ?? "")).toBeGreaterThan(5.9 * 3_600_000));
    expect(param("to")).toBeNull();
  });
});
