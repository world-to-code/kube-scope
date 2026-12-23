import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { StoryMember, StoryResponse, StoryStep } from "../../api/types";
import { resetRefreshForTest } from "../../lib/refresh";
import { formatClock } from "../../lib/time";
import { renderApp, stubFetch } from "../../test/utils";
import { LAYOUT_KEY } from "./layout";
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

/** 단계를 전부 보이고 구간의 끝에서 연다 */
const OPEN = `/replay/web?from=${FROM}&to=${TO}&steps=all&t=${TO}`;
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
  it("구간에 격리 이벤트가 있으면 사건 경과를 펼치거나 보안 화면으로 잇는다", async () => {
    stub({ ...STORY, steps: [...STORY.steps, ev(150, "kubescope (격리 라벨)", "Quarantined", oldPod, "보안 탐지로 격리됨", "WARN")] });
    renderApp(page, OPEN);
    const note = await screen.findByRole("note");
    expect(note).toHaveTextContent(`이 구간에 보안 탐지로 격리된 파드가 있습니다: ${oldPod.name}`);
    expect(within(note).getByRole("link", { name: "보안 화면에서 보기" }).getAttribute("href")).toBe("/security?view=quarantine&namespace=shop");
    expect(within(note).getByRole("button", { name: "사건 경과 펼치기" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("Argo CD 배포에 저장소 연결이 읽은 커밋 제목과 PR 을 붙인다. 못 읽은 배포는 커밋 번호만", async () => {
    const app = { uid: "app1", kind: "Application", namespace: "cicd", name: "shop" };
    const deploy = (at: number, revision: string, extra: object = {}) => ({ application: app, revision, deployedAt: new Date(Date.parse(FROM) + at * 1000).toISOString(), repoURL: "https://github.com/me/deploy", automated: true, ...extra });
    stub({
      ...STORY,
      deploys: [
        deploy(60, "0123456789abcdef0123456789abcdef01234567"),
        deploy(110, "abc1234def5678900000000000000000000000ab", {
          commit: { repo: "me/deploy", sha: "abc1234def5678900000000000000000000000ab", title: "결제 재시도 고침", author: "dev", at: FROM, url: "https://github.com/me/deploy/commit/abc1234",
            pulls: [{ number: 12, title: "결제 재시도", url: "https://github.com/me/deploy/pull/12", author: "dev" }] },
        }),
      ],
    } as StoryResponse);
    renderApp(page, OPEN);
    await screen.findByTestId("headline");
    const more = screen.queryByRole("button", { name: "배포 2건 보기" });
    if (more) await userEvent.setup().click(more);
    const rows = within(await screen.findByTestId("deploys")).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).queryByTestId("deploy-commit")).toBeNull();
    const described = within(rows[1] as HTMLElement).getByTestId("deploy-commit");
    expect(described).toHaveTextContent("결제 재시도 고침 — dev");
    expect(within(described).getByRole("link", { name: "PR #12" })).toHaveAttribute("href", "https://github.com/me/deploy/pull/12");
  });

  it("받은 기록으로 한 줄 요약, Pod 줄, 단계 기록을 그린다", async () => {
    const { calls } = stub();
    renderApp(page, OPEN);
    expect(await screen.findByTestId("headline")).toHaveTextContent(`web: ${clock(120)} 에 새 ReplicaSet 이 만들어지고 Pod 1개가 교체됐습니다. 새 Pod 가 준비되기까지 13초, 예전 Pod 가 다 사라지기까지 45초 걸렸습니다.`);
    expect(calls[0]).toBe(`/api/v1/resources/web/story?from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}`);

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
    renderApp(page, OPEN);
    await screen.findByTestId("headline");
    // 처음에는 끝: 마지막 단계가 강조되고 새 Pod 만 남아 있다
    expect(current()).toHaveTextContent("지워졌습니다");
    expect(stateText()).toContain("Pod 1개: 준비 완료 1");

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
    const link = screen.getByRole("link", { name: /이 시각의 클러스터/ });
    expect(link.getAttribute("href")).toBe(`/explore?at=${encodeURIComponent(at(121).replace(".000Z", "Z"))}&uid=web`);
  });

  it("처음에서 시작해 주요 단계만 보여 주고, '전부' 로 나머지를 연다", async () => {
    stub();
    const user = userEvent.setup();
    renderApp(page, `/replay/web?from=${FROM}&to=${TO}`);
    await screen.findByTestId("headline");
    expect(current()).toBeUndefined();
    expect(screen.getByRole("button", { name: "재생" })).toBeInTheDocument();
    expect(param("t")).toBeNull();
    // 파드 수 변경, 준비 검사 실패, 준비됨, 지워짐
    expect(steps()).toHaveLength(4);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(current()).toHaveTextContent("준비 상태 검사(readiness)에 실패했습니다");
    // 원문은 지금 단계의 것만
    expect(screen.getByTestId("step-detail")).toHaveTextContent("Readiness probe failed: HTTP probe failed with statuscode: 503");
    await user.click(screen.getByRole("button", { name: "전부 9" }));
    expect(param("steps")).toBe("all");
    expect(steps()).toHaveLength(9);
    await user.selectOptions(screen.getByRole("combobox", { name: "누가" }), "스케줄러");
    await user.click(screen.getByRole("button", { name: "주요 단계 4" }));
    expect(param("actor")).toBeNull();
    expect(steps()).toHaveLength(4);
  });

  it("스페이스로 재생/일시정지한다. 끝에서 재생하면 처음부터", async () => {
    stub();
    renderApp(page, OPEN);
    await screen.findByTestId("headline");
    const play = screen.getByRole("button", { name: "다시 재생" });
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
    renderApp(page, OPEN);
    await screen.findByTestId("headline");
    await user.selectOptions(screen.getByRole("combobox", { name: "누가" }), "kubelet (노드)");
    expect(param("actor")).toBe("kubelet");
    expect(steps()).toHaveLength(4);
    expect(screen.getByRole("button", { name: "전부 9" })).toBeInTheDocument();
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
    expect(screen.getByText(/구간을 넓히면/)).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /~ 지금/ })).toBeInTheDocument();
    const first = new URL(calls[0] ?? "", "http://x");
    expect(first.searchParams.get("to")).toBeNull();
    expect(Date.now() - Date.parse(first.searchParams.get("from") ?? "")).toBeGreaterThan(3_590_000);
    await user.click(screen.getByRole("button", { name: "최근 6시간" }));
    await waitFor(() => expect(Date.now() - Date.parse(param("from") ?? "")).toBeGreaterThan(5.9 * 3_600_000));
    expect(param("to")).toBeNull();
  });
});

// ---- 작업 공간 (넓은 화면): 패널을 끌어 배치하는 도킹 레이아웃 ----

/** 넓은 화면인 척한다. 크기를 묻는 질의에만 맞다고 답한다 (움직임 줄이기 등은 아니라고). */
function stubWide() {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: /min-(width|height)/.test(query), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
}
const tabs = () => screen.getAllByRole("tab").map((t) => t.textContent);
const openWorkspace = async (story: StoryResponse = STORY) => {
  localStorage.setItem("kubescope.replay.freeLayout", "1");
  stubWide();
  stub(story);
  renderApp(page, OPEN);
  await screen.findByTestId("headline");
  await waitFor(() => expect(screen.getAllByRole("tab").length).toBeGreaterThan(0));
};
const DEFAULT_TABS = ["관계 재연", "Pod 별 생애", "단계 기록", "이 시각의 상태"];
const saved = (root: unknown, ids: string[]) => JSON.stringify({ grid: { root, width: 400, height: 600, orientation: "HORIZONTAL" }, panels: Object.fromEntries(ids.map((id) => [id, { id, contentComponent: id, title: id }])) });

describe("ReplayPage 칸 배치", () => {
  it("넓은 화면의 기본은 정해진 칸: 관계·Pod 별 생애·이 시각의 상태·단계 기록, 끌어 옮기기는 설정에서 켠다", async () => {
    localStorage.removeItem("kubescope.replay.freeLayout");
    stubWide();
    stub(STORY);
    renderApp(page, OPEN);
    await screen.findByTestId("headline");
    expect(screen.getByTestId("replay")).toHaveAttribute("data-layout", "card");
    for (const name of ["관계 재연", "Pod 별 생애", "이 시각의 상태", "단계 기록"]) expect(await screen.findByRole("region", { name })).toBeInTheDocument();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    // 좁은 화면용 단추가 같이 그려져 있다 (CSS 로 숨김)
    fireEvent.click(screen.getAllByRole("button", { name: "재연 설정" }).at(-1) as HTMLElement);
    fireEvent.click(screen.getByRole("checkbox", { name: /패널을 끌어 배치하기/ }));
    expect(await screen.findByTestId("workspace")).toBeInTheDocument();
    expect(screen.getByTestId("replay")).toHaveAttribute("data-layout", "dock");
  });
});

describe("ReplayPage 작업 공간", () => {
  it("넓은 화면에서는 패널로 나뉜 작업 공간이 되고, 기본 배치로 네 패널을 연다 (파드 수 흐름은 설정에서)", async () => {
    await openWorkspace();
    expect(screen.getByTestId("replay")).toHaveAttribute("data-layout", "dock");
    expect(tabs()).toEqual(DEFAULT_TABS);
    // 머리말과 재생 막대는 패널 밖에 그대로 있다
    expect(screen.getByRole("group", { name: "재생" })).toBeInTheDocument();
    // 패널 안의 내용도 같은 커서를 본다: 패널 안에 초점이 있어도 ←/→ 가 단계를 옮긴다
    // 탭이 보인 뒤 패널 내용이 한 박자 늦게 붙을 수 있어 기다린다 (CI 에서 간헐 실패, 12-04)
    await screen.findByRole("list", { name: "단계 기록" });
    expect(current()).toHaveTextContent("지워졌습니다");
    fireEvent.keyDown(steps()[0] as HTMLElement, { key: "ArrowLeft" });
    fireEvent.keyDown(screen.getByRole("tabpanel", { name: "관계 재연" }), { key: "ArrowLeft" });
    expect(current()).toHaveTextContent("컨테이너를 멈추고 있습니다");
    expect(stateText()).toContain(clock(134));
    // 탭 줄에서의 ←/→ 는 탭 사이를 옮기는 키라 커서를 건드리지 않는다
    fireEvent.keyDown(screen.getByRole("tab", { name: /단계 기록/ }), { key: "ArrowLeft" });
    expect(stateText()).toContain(clock(134));
  });

  it("저장된 배치가 깨졌거나 모르는 패널을 가리키면 기본 배치로 연다", async () => {
    localStorage.setItem(LAYOUT_KEY, "{broken json");
    await openWorkspace();
    expect(tabs()).toEqual(DEFAULT_TABS);
  });

  it("저장된 배치가 없어진 패널(로그)을 가리키면 기본 배치로 연다", async () => {
    localStorage.setItem(LAYOUT_KEY, saved({ type: "branch", size: 600, data: [{ type: "leaf", size: 200, data: { id: "1", views: ["steps"] } }, { type: "leaf", size: 200, data: { id: "2", views: ["logs"] } }] }, ["steps", "logs"]));
    await openWorkspace();
    expect(tabs()).toEqual(DEFAULT_TABS);
  });

  it("제대로 저장된 배치는 그대로 되살린다. '이 시각의 상태' 패널은 커서 시각의 파드 수와 Pod 단계를 보여 준다", async () => {
    localStorage.setItem(LAYOUT_KEY, saved({ type: "branch", size: 600, data: [{ type: "leaf", size: 200, data: { id: "1", views: ["state"], activeView: "state" } }, { type: "leaf", size: 200, data: { id: "2", views: ["warn"], activeView: "warn" } }] }, ["state", "warn"]));
    await openWorkspace();
    // 저장돼 있던 제목("state")이 아니라 지금의 이름으로
    expect(tabs()).toEqual(["이 시각의 상태", "경고만"]);
    const panel = screen.getByTestId("state-panel");
    // 구간 끝: 새 Pod 하나만 남았다
    expect(panel).toHaveTextContent("Pod 1개 · 준비 완료 1");
    expect(within(panel).getByText("web-new-aaa")).toBeInTheDocument();
    expect(within(panel).queryByText("web-old-zzz")).toBeNull();

    // 교체 중인 시각(134초)으로: 둘 다 있고, 준비된 수가 원하는 수보다 많다
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(panel).toHaveTextContent(clock(134));
    expect(panel).toHaveTextContent("Pod 2개 · 준비 완료 1 · 종료 중 1");
    const counts = within(panel).getAllByRole("definition").map((d) => d.textContent);
    expect(counts).toEqual(["1", "2", "2", "1"]); // 원하는 수 · 준비됨 · 가용 · 새 버전
    const groups = within(panel).getAllByRole("region");
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual(["이 시각의 ReplicaSet web-new", "이 시각의 ReplicaSet web-old"]);
    expect(groups[1]).toHaveTextContent("web-old-zzz");
    expect(groups[1]).toHaveTextContent("종료 중");
  });

  it("재연 설정(톱니바퀴)의 체크로 패널을 닫고 연다. Escape 로 닫힌다", async () => {
    await openWorkspace();
    const user = userEvent.setup();
    const gear = screen.getByRole("button", { name: "재연 설정" });
    expect(gear).toHaveAttribute("aria-expanded", "false");
    await user.click(gear);
    const menu = screen.getByRole("dialog", { name: "재연 설정" });
    const box = (name: RegExp) => within(menu).getByRole("checkbox", { name });
    expect(box(/^파드 수 흐름/)).not.toBeChecked();
    expect(box(/^경고만/)).not.toBeChecked();
    // 만들지 않은 패널은 보이지 않는다
    expect(within(menu).queryByRole("checkbox", { name: /^로그/ })).toBeNull();
    expect(menu).toHaveTextContent(/제목을 끌어/);
    // 경고 건수를 이름 옆에 보여 준다
    expect(menu).toHaveTextContent("경고만1건");

    // 켜면 Pod 별 생애 옆 탭으로 열리고, 끄면 닫힌다
    await user.click(box(/^파드 수 흐름/));
    await waitFor(() => expect(tabs()).toEqual(["관계 재연", "Pod 별 생애", "파드 수 흐름", "단계 기록", "이 시각의 상태"]));
    expect(box(/^파드 수 흐름/)).toBeChecked();
    await user.click(box(/^파드 수 흐름/));
    await waitFor(() => expect(tabs()).toEqual(DEFAULT_TABS));
    expect(box(/^파드 수 흐름/)).not.toBeChecked();
    expect(screen.queryByRole("tabpanel", { name: "파드 수 흐름" })).toBeNull();

    // 켜면 열린다: 경고만 패널에는 WARN 단계만 있고, 누르면 그 시각으로 간다
    await user.click(box(/^경고만/));
    await waitFor(() => expect(tabs()).toContain("경고만"));
    expect(box(/^경고만/)).toBeChecked();
    const warnings = within(await screen.findByRole("list", { name: "경고 단계" })).getAllByRole("listitem");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toHaveTextContent("경고: 준비 상태 검사(readiness)에 실패했습니다");
    await user.click(within(warnings[0] as HTMLElement).getByRole("button"));
    expect(stateText()).toContain(clock(128));
    // 메뉴 밖을 눌렀으므로 메뉴는 닫혔다
    expect(screen.queryByRole("dialog", { name: "재연 설정" })).toBeNull();
    await user.click(gear);
    const again = screen.getByRole("dialog", { name: "재연 설정" });
    const box2 = (name: RegExp) => within(again).getByRole("checkbox", { name });

    // 다시 켜면 기본 자리(Pod 별 생애 옆의 탭)로 돌아온다
    await user.click(box2(/^파드 수 흐름/));
    await waitFor(() => expect(tabs()).toContain("파드 수 흐름"));
    // 바뀐 배치는 브라우저에 기억된다
    await waitFor(() => expect(localStorage.getItem(LAYOUT_KEY)).toContain('"warn"'));

    // 기본 배치로 되돌리기
    await user.click(within(again).getByRole("button", { name: "기본 배치로 되돌리기" }));
    await waitFor(() => expect(tabs()).toEqual(DEFAULT_TABS));
    expect(box2(/^경고만/)).not.toBeChecked();

    // Escape 로 닫히고 초점이 톱니바퀴로 돌아간다
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "재연 설정" })).toBeNull();
    expect(gear).toHaveFocus();
  });

  it("패널의 닫기 버튼으로 닫아도 재연 설정의 체크가 따라 꺼진다", async () => {
    await openWorkspace();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "이 시각의 상태 패널 닫기" }));
    await waitFor(() => expect(tabs()).toEqual(["관계 재연", "Pod 별 생애", "단계 기록"]));
    await user.click(screen.getByRole("button", { name: "재연 설정" }));
    expect(within(screen.getByRole("dialog", { name: "재연 설정" })).getByRole("checkbox", { name: /^이 시각의 상태/ })).not.toBeChecked();
  });
});
