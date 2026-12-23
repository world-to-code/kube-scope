import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { Incident, Rollout, RolloutSync } from "../../api/types";
import { renderApp, stubFetch } from "../../test/utils";
import RolloutPage from "./RolloutPage";
import RolloutsPage from "./RolloutsPage";

afterEach(() => vi.unstubAllGlobals());

const NOW = Date.now();
const iso = (minutesAgo: number, extraMs = 0) => new Date(Math.floor((NOW - minutesAgo * 60_000) / 1000) * 1000 + extraMs).toISOString();
const ref = (kind: "Deployment" | "ReplicaSet", name: string) => ({ uid: `uid-${name}`, kind, namespace: "demo", name });

const DONE: Rollout = { workload: ref("Deployment", "load-gen"), replicaSet: ref("ReplicaSet", "load-gen-787958f6cc"), startedAt: iso(90, 166), finishedAt: iso(90, 32_400), pods: 1 };
const OPEN: Rollout = { workload: ref("Deployment", "search-api"), replicaSet: ref("ReplicaSet", "search-api-8v66r77pr"), startedAt: iso(50), finishedAt: null, pods: 1 };
const FRESH: Rollout = { workload: ref("Deployment", "web"), replicaSet: ref("ReplicaSet", "web-5d9"), startedAt: iso(5), finishedAt: null, pods: 2 };

const page = (
  <Routes>
    <Route path="/rollouts" element={<RolloutsPage />} />
    <Route path="/rollouts/:id" element={<RolloutPage />} />
  </Routes>
);
const stub = (items: Rollout[], syncs: RolloutSync[] = [], incidents: Incident[] = []) =>
  stubFetch({
    "/api/v1/rollouts": () => ({ from: iso(360), to: iso(0), truncated: false, items, syncs }),
    "/api/v1/incidents": () => ({ from: iso(360), to: iso(0), items: incidents, more: false }),
    "/api/v1/resources/uid-search-api/story": () => STORY,
  });
const at = (r: Rollout, sec: number) => new Date(Date.parse(r.startedAt) + sec * 1000).toISOString();
const member = (uid: string, kind: string, owner: string, extra = {}) => ({ uid, kind, namespace: "demo", name: uid, owner, createdAt: null, deletedAt: null, phases: [], points: [], ...extra });
const STORY = {
  from: iso(52), to: iso(33), truncated: false, workload: member("uid-search-api", "Deployment", ""), deploys: [],
  members: [
    member("new-1", "Pod", "uid-search-api-8v66r77pr", { phases: [{ name: "ready", at: at(OPEN, 9) }] }),
    member("new-2", "Pod", "uid-search-api-8v66r77pr"),
    member("old-1", "Pod", "rs-old", { deletedAt: at(OPEN, 41) }),
  ],
  steps: [{ at: at(OPEN, -20), type: "config", object: { uid: "cm", kind: "ConfigMap", namespace: "demo", name: "search-config" }, reason: "DataChanged", source: "", keys: ["app.yaml"] }],
};
const INCIDENT: Incident = { id: "uid-search-api@x", root: OPEN.workload, start: at(OPEN, 12), end: null, severe: true, reasons: [{ reason: "ErrImagePull", resources: 1 }], restarts: 0, oomKills: 0, members: [], memberCount: 1, warnings: null };

const SYNC: RolloutSync = {
  application: { uid: "app-1", kind: "Application", namespace: "cicd", name: "kube-chatops-demo-attack-runner" },
  revision: "a8e43024c8f1a8e43024c8f1a8e43024c8f1a8e4",
  deployedAt: iso(20),
  automated: null,
  repoURL: "https://github.com/me/deploy.git",
  changed: [
    { uid: "c1", kind: "CronJob", namespace: "demo", name: "attack-runner", change: "Created" },
    { uid: "c2", kind: "ConfigMap", namespace: "demo", name: "attack-runner", change: "Created" },
    { uid: "c3", kind: "Service", namespace: "demo", name: "load-gen", change: "Updated" },
  ],
};

describe("RolloutsPage", () => {
  it("줄마다 바뀐 것과 결과를 보이고, Argo CD 동기화도 시간순으로 끼운다", async () => {
    const { calls } = stub([{ ...FRESH, changes: [{ what: "image", container: "web", from: "r.io/shop/web:1.2.0", to: "r.io/shop/web:1.3.0" }] }, OPEN, DONE], [SYNC]);
    renderApp(page, "/rollouts?namespace=demo");
    const rows = within(await screen.findByRole("list", { name: "배포 기록" })).getAllByRole("listitem");
    expect(rows.map((r) => r.getAttribute("data-outcome"))).toEqual(["running", "sync", "unknown", "done"]);
    expect(rows[0]).toHaveTextContent("이미지 web 1.2.0 → 1.3.0");
    expect(rows[1]).toHaveTextContent("리소스 3개 바뀜: CronJob attack-runner, ConfigMap attack-runner 외 1개");
    expect(rows[2]).toHaveTextContent("새 ReplicaSet search-api-8v66r77pr");
    expect(rows[2]).toHaveTextContent("완료 기록 없음");
    expect(rows[2]).not.toHaveTextContent(/실패/);
    expect(rows[3]).toHaveTextContent("32초");
    expect(screen.getByText(/최근 6시간 동안의 배포 4건/)).toBeInTheDocument();
    // 기본 구간은 6시간, 네임스페이스를 따른다. LIVE 에서는 to 를 보내지 않는다.
    const first = new URL(calls.find((c) => c.includes("/rollouts")) ?? "", "http://x");
    expect(first.searchParams.get("namespace")).toBe("demo");
    expect(first.searchParams.get("to")).toBeNull();
    expect(Math.abs(Date.now() - Date.parse(first.searchParams.get("from") ?? "") - 6 * 3_600_000)).toBeLessThan(60_000);
  });

  it("장애로 이어진 배포만 보고, 누르면 상세에서 바뀐 것과 경과를 읽고, 돌아가면 그대로", async () => {
    const user = userEvent.setup();
    stub([FRESH, { ...OPEN, changes: [{ what: "limits.memory", container: "app", from: "1Gi", to: "2Gi" }] }, DONE], [], [INCIDENT]);
    renderApp(page, "/rollouts?namespace=demo");
    await user.click(await screen.findByRole("button", { name: /배포 뒤 장애 1/ }));
    const rows = within(screen.getByRole("list", { name: "배포 기록" })).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("배포 뒤 장애: 이미지를 받지 못함");
    await user.click(within(rows[0] as HTMLElement).getByRole("link"));
    expect(await screen.findByRole("heading", { name: /search-api 배포/ })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "배포 뒤 장애" })).toHaveTextContent("이미지를 받지 못함");
    const table = screen.getByRole("table", { name: "바뀐 이미지와 한도" });
    expect(table).toHaveTextContent("메모리 한도");
    expect(table).toHaveTextContent(/app\s*1Gi\s*2Gi/);
    expect(screen.getByRole("link", { name: "장애 보기" }).getAttribute("href")).toMatch(/^\/incidents\/uid-search-api%40x/);
    await user.click(screen.getByRole("tab", { name: /이어진 장애/ }));
    expect(screen.getByRole("link", { name: "장애 열기" }).getAttribute("href")).toMatch(/^\/incidents\/uid-search-api%40x/);
    await user.click(screen.getByRole("tab", { name: "경과" }));
    const course = await screen.findByRole("list", { name: "경과" });
    await within(course).findByText("새 Pod 2개 중 1개 준비됨");
    expect(within(course).getAllByRole("listitem").map((li) => li.textContent).join("|")).toMatch(/20초 전.*search-config 의 값 바뀜.*배포 시작.*9초 뒤.*준비됨.*12초 뒤.*장애 시작.*41초 뒤.*예전 Pod 1개 종료됨/);
    const replay = new URL(screen.getByRole("link", { name: "재연으로 보기" }).getAttribute("href") ?? "", "http://x");
    expect(replay.pathname).toBe("/replay/uid-search-api");
    expect(replay.searchParams.get("from")).toBe(new Date(Date.parse(OPEN.startedAt) - 120_000).toISOString().replace(".000Z", "Z"));
    await user.click(screen.getByRole("link", { name: "배포 목록" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/rollouts?namespace=demo&only=trouble");
  });

  it("상세의 커밋: 원본 커밋을 앞세우고 PR·이슈를 잇는다. 커밋을 못 읽었으면 번호만", async () => {
    const user = userEvent.setup();
    const origin = { application: { uid: "app1", kind: "Application" as const, namespace: "cicd", name: "shop" }, revision: "dddd111000000000000000000000000000000000", deployedAt: iso(5), repoURL: "https://github.com/me/deploy", automated: true, anchoredAt: iso(5), anchor: ref("ReplicaSet", "web-5d9") };
    const source = { repo: "me/app", sha: "a2b1ea0fff000000000000000000000000000000", title: "결제 재시도 고침", author: "dev", at: iso(6), url: "https://github.com/me/app/commit/a2b1ea0", pulls: [{ number: 31, title: "결제", url: "https://github.com/me/app/pull/31", author: "dev" }], issues: [{ number: 7, title: "재시도", url: "https://github.com/me/app/issues/7", state: "closed", author: "ops" }] };
    stub([{ ...FRESH, changes: [], origin: { ...origin, commit: { repo: "me/deploy", sha: origin.revision, title: "이미지 갱신 a2b1ea0", author: "ci", at: iso(5), url: "u", pulls: [], source } } }, { ...DONE, changes: null, origin }]);
    renderApp(page, "/rollouts");
    await user.click(await screen.findByRole("link", { name: /결제 재시도 고침/ }));
    expect(await screen.findByText(/이미지와 요청·한도는 그대로입니다/)).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /커밋/ }));
    const commit = await screen.findByTestId("rollout-commit");
    expect(within(commit).getAllByRole("listitem")[0]).toHaveTextContent("결제 재시도 고침");
    expect(within(commit).getByRole("link", { name: "커밋 a2b1ea0" })).toHaveAttribute("href", "https://github.com/me/app/commit/a2b1ea0");
    expect(within(commit).getByRole("link", { name: "PR #31" })).toHaveAttribute("href", "https://github.com/me/app/pull/31");
    expect(within(commit).getByRole("link", { name: "이슈 #7" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "흐름" })).toHaveTextContent(/커밋 a2b1ea0.*배포 커밋 dddd111.*Argo CD 동기화/);
    await user.click(screen.getByRole("link", { name: "배포 목록" }));
    await user.click(await screen.findByRole("link", { name: /load-gen/ }));
    expect(await screen.findByText(/앞 버전의 기록이 없어/)).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /커밋/ }));
    expect((await screen.findByRole("link", { name: "커밋 dddd111" })).getAttribute("href")).toContain("github.com/me/deploy/commit/dddd111");
  });

  it("동기화의 상세는 바뀐 리소스를 모두 보이고, 없는 번호는 목록으로 보낸다", async () => {
    stub([], [SYNC]);
    const { unmount } = renderApp(page, `/rollouts/${encodeURIComponent(`app-1@${SYNC.deployedAt}`)}`);
    expect(within(await screen.findByRole("list", { name: "바뀐 리소스" })).getAllByRole("listitem")).toHaveLength(3);
    unmount();
    renderApp(page, `/rollouts/${encodeURIComponent(`none@${iso(5)}`)}`);
    expect(await screen.findByText("이 배포를 찾지 못했습니다")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "배포 목록 보기" })).toHaveAttribute("href", "/rollouts");
  });

  it("Flux 의 적용은 Flux 리소스 이름으로 보인다", async () => {
    const flux: RolloutSync = { ...SYNC, application: { uid: "ks-1", kind: "Kustomization", namespace: "flux-system", name: "apps" } };
    stub([], [flux]);
    renderApp(page, `/rollouts/${encodeURIComponent(`ks-1@${SYNC.deployedAt}`)}`);
    expect(await screen.findByRole("heading", { name: /리소스 3개를 바꾼 Flux 적용/ })).toBeInTheDocument();
    expect(screen.getByText(/Flux Kustomization/)).toBeInTheDocument();
  });

  it("구간을 바꾸면 URL 과 요청이 바뀐다", async () => {
    const { calls } = stub([DONE]);
    const user = userEvent.setup();
    renderApp(page, "/rollouts");
    await screen.findByRole("list", { name: "배포 기록" });
    expect(screen.getByRole("button", { name: "6시간" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "24시간" }));
    expect(screen.getByTestId("location").textContent).toBe("/rollouts?span=24h");
    await waitFor(() => expect(calls.length).toBeGreaterThan(1));
    const last = new URL(calls.at(-1) ?? "", "http://x");
    expect(Date.now() - Date.parse(last.searchParams.get("from") ?? "")).toBeGreaterThan(23 * 3_600_000);
  });

  it("배포가 없으면 무엇을 배포로 세는지 설명한다", async () => {
    stub([]);
    renderApp(page, "/rollouts");
    expect(await screen.findByText("최근 6시간 동안 시작된 배포가 없습니다")).toBeInTheDocument();
    expect(screen.getByText("Deployment 나 Argo Rollouts 의 Rollout 이 새 ReplicaSet 을 만든 때")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "24시간으로 넓혀 보기" })).toBeInTheDocument();
  });
});
