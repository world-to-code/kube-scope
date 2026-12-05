import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { Rollout, RolloutSync } from "../../api/types";
import { renderApp, stubFetch } from "../../test/utils";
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
  </Routes>
);
const stub = (items: Rollout[], syncs?: RolloutSync[]) => stubFetch({ "/api/v1/rollouts": () => ({ from: iso(360), to: iso(0), truncated: false, items, syncs }) });
const sec = (v: string) => new Date(Math.floor(Date.parse(v) / 1000) * 1000).toISOString().replace(".000Z", "Z");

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
  it("새 ReplicaSet 없이 끝난 Argo CD 동기화도 시간순으로 끼워 보이고, 바뀐 리소스는 펼쳐 본다", async () => {
    stub([FRESH, OPEN], [SYNC]);
    const user = userEvent.setup();
    renderApp(page, "/rollouts?namespace=demo");
    const list = await screen.findByRole("list", { name: "배포 기록" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows[1]).toHaveAttribute("data-testid", "rollout-sync"); // 5분 전 FRESH, 20분 전 동기화, 50분 전 OPEN
    expect(rows[1]).toHaveTextContent("kube-chatops-demo-attack-runner");
    expect(rows[1]).toHaveTextContent("a8e4302");
    expect(rows[1]).toHaveTextContent("바뀐 리소스 3개: CronJob attack-runner, ConfigMap attack-runner 외 1개");
    expect(rows[1]).toHaveTextContent("Argo CD 동기화");
    expect(screen.getByText(/최근 6시간 동안 시작된 배포 3건/)).toBeInTheDocument();
    await user.click(within(rows[1] as HTMLElement).getByRole("button", { name: "바뀐 것 보기" }));
    const changed = screen.getByRole("list", { name: "kube-chatops-demo-attack-runner 동기화로 바뀐 리소스" });
    expect(within(changed).getAllByRole("listitem")).toHaveLength(3);
    expect(changed).toHaveTextContent("load-gen변경");
  });


  it("배포를 표로 보여 주고, 끝난 시각이 없으면 실패라 하지 않고 '진행 중 / 끝난 시각 모름' 이라고 한다", async () => {
    const { calls } = stub([FRESH, OPEN, DONE]);
    renderApp(page, "/rollouts?namespace=demo");
    const list = await screen.findByRole("list", { name: "배포 기록" });
    // 줄마다 재연으로 가는 링크 하나 (글은 줄 전체에서 읽는다)
    expect(within(list).getAllByRole("link")).toHaveLength(3);
    const rows = within(list).getAllByRole("listitem");
    expect(rows[2]).toHaveTextContent("load-gen");
    expect(rows[2]).toHaveTextContent("load-gen-787958f6cc");
    expect(rows[2]).toHaveTextContent("32초");
    expect(rows[1]).toHaveTextContent("진행 중 / 끝난 시각 모름");
    expect(rows[1]).not.toHaveTextContent(/실패/);
    expect(screen.getByText(/최근 6시간 동안 시작된 배포 3건/)).toBeInTheDocument();

    // 기본 구간은 6시간, 네임스페이스를 따른다. LIVE 에서는 to 를 보내지 않는다.
    const first = new URL(calls[0] ?? "", "http://x");
    expect(first.searchParams.get("namespace")).toBe("demo");
    expect(first.searchParams.get("to")).toBeNull();
    expect(Date.now() - Date.parse(first.searchParams.get("from") ?? "")).toBeGreaterThan(6 * 3_600_000 - 5000);
    expect(Date.now() - Date.parse(first.searchParams.get("from") ?? "")).toBeLessThan(6 * 3_600_000 + 60_000);
  });

  it("행은 그 배포 앞뒤(시작 2분 전 ~ 끝 2분 뒤)의 재연 화면으로 간다. 끝을 모르면 시작 + 15분, 지금을 넘으면 끝을 비운다", async () => {
    stub([FRESH, OPEN, DONE]);
    renderApp(page, "/rollouts?namespace=demo");
    const rows = within(await screen.findByRole("list", { name: "배포 기록" })).getAllByRole("link");
    const target = (el: HTMLElement | undefined) => new URL(el?.getAttribute("href") ?? "", "http://x");

    const done = target(rows[2]);
    expect(done.pathname).toBe("/replay/uid-load-gen");
    expect(done.searchParams.get("namespace")).toBe("demo");
    expect(done.searchParams.get("from")).toBe(sec(new Date(Date.parse(DONE.startedAt) - 120_000).toISOString()));
    expect(done.searchParams.get("to")).toBe(new Date(Math.ceil((Date.parse(DONE.finishedAt ?? "") + 120_000) / 1000) * 1000).toISOString().replace(".000Z", "Z"));

    const open = target(rows[1]);
    expect(open.searchParams.get("from")).toBe(sec(new Date(Date.parse(OPEN.startedAt) - 120_000).toISOString()));
    expect(open.searchParams.get("to")).toBe(sec(new Date(Date.parse(OPEN.startedAt) + 17 * 60_000).toISOString()));

    // 5분 전에 시작해 아직 끝나지 않은 배포: 끝이 지금을 넘으므로 "지금까지" (to 없음)
    const fresh = target(rows[0]);
    expect(fresh.pathname).toBe("/replay/uid-web");
    expect(fresh.searchParams.get("to")).toBeNull();
  });

  it("어느 커밋의 배포였나: 원본 커밋을 앞세우고 PR·이슈를 적는다. 커밋을 못 읽었으면 번호만, Argo CD 가 관리하지 않으면 ReplicaSet 이름만", async () => {
    const origin = { application: { uid: "app1", kind: "Application" as const, namespace: "cicd", name: "shop" }, revision: "dddd111000000000000000000000000000000000", deployedAt: iso(5), repoURL: "https://github.com/me/deploy", automated: true, anchoredAt: iso(5), anchor: ref("ReplicaSet", "web-5d9") };
    const source = { repo: "me/app", sha: "a2b1ea0fff000000000000000000000000000000", title: "결제 재시도 고침", author: "dev", at: iso(6), url: "https://github.com/me/app/commit/a2b1ea0", pulls: [{ number: 31, title: "결제", url: "https://github.com/me/app/pull/31", author: "dev" }], issues: [{ number: 7, title: "재시도", url: "https://github.com/me/app/issues/7", state: "closed", author: "ops" }] };
    stub([
      { ...FRESH, origin: { ...origin, commit: { repo: "me/deploy", sha: origin.revision, title: "chore: 이미지 갱신 a2b1ea0", author: "ci", at: iso(5), url: "u", pulls: [], source } } },
      { ...OPEN, origin: { ...origin, commit: { repo: "me/deploy", sha: origin.revision, title: "설정 고침", author: "me", at: iso(5), url: "u", pulls: [] } } },
      { ...DONE, origin },
      { ...DONE, workload: ref("Deployment", "plain"), replicaSet: ref("ReplicaSet", "plain-1") },
    ]);
    renderApp(page, "/rollouts?namespace=demo");
    const rows = within(await screen.findByRole("list", { name: "배포 기록" })).getAllByRole("listitem");
    expect(within(rows[0] as HTMLElement).getByTestId("rollout-commit")).toHaveTextContent("a2b1ea0 결제 재시도 고침PR #31 · 이슈 #7 · web-5d9");
    expect(within(rows[1] as HTMLElement).getByTestId("rollout-commit")).toHaveTextContent("dddd111 설정 고침직접 커밋 · search-api-8v66r77pr");
    expect(within(rows[2] as HTMLElement).getByTestId("rollout-commit")).toHaveTextContent(/^dddd111load-gen-787958f6cc$/);
    expect(within(rows[3] as HTMLElement).queryByTestId("rollout-commit")).toBeNull();
    // 커밋·PR·이슈는 GitHub 로 가는 링크다. 커밋을 못 읽었어도 저장소 주소로 커밋 링크를 만든다. 줄의 재연 링크는 그대로 하나.
    const first = within(rows[0] as HTMLElement);
    expect(first.getByRole("link", { name: "커밋 a2b1ea0" })).toHaveAttribute("href", "https://github.com/me/app/commit/a2b1ea0");
    expect(first.getByRole("link", { name: "PR #31" })).toHaveAttribute("href", "https://github.com/me/app/pull/31");
    expect(first.getByRole("link", { name: "이슈 #7" })).toHaveAttribute("href", "https://github.com/me/app/issues/7");
    expect(first.getByRole("link", { name: "web 재연 보기" }).getAttribute("href")).toMatch(/^\/replay\/uid-web/);
    expect(within(rows[2] as HTMLElement).getByRole("link", { name: "커밋 dddd111" }).getAttribute("href")).toContain("github.com/me/deploy/commit/dddd111");
    expect(rows[3]).toHaveTextContent("plain-1");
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
    expect(screen.getByText("Deployment 가 새 ReplicaSet 을 만든 때")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "24시간으로 넓혀 보기" })).toBeInTheDocument();
  });
});
