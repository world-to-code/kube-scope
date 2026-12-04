import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { Rollout } from "../../api/types";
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
const stub = (items: Rollout[]) => stubFetch({ "/api/v1/rollouts": () => ({ from: iso(360), to: iso(0), truncated: false, items }) });
const sec = (v: string) => new Date(Math.floor(Date.parse(v) / 1000) * 1000).toISOString().replace(".000Z", "Z");

describe("RolloutsPage", () => {
  it("배포를 표로 보여 주고, 끝난 시각이 없으면 실패라 하지 않고 '진행 중 / 끝난 시각 모름' 이라고 한다", async () => {
    const { calls } = stub([FRESH, OPEN, DONE]);
    renderApp(page, "/rollouts?namespace=demo");
    const list = await screen.findByRole("list", { name: "배포 기록" });
    const rows = within(list).getAllByRole("link");
    expect(rows).toHaveLength(3);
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
    const source = { repo: "me/app", sha: "a2b1ea0fff000000000000000000000000000000", title: "결제 재시도 고침", author: "dev", at: iso(6), url: "u", pulls: [{ number: 31, title: "결제", url: "p", author: "dev" }], issues: [{ number: 7, title: "재시도", url: "i", state: "closed", author: "ops" }] };
    stub([
      { ...FRESH, origin: { ...origin, commit: { repo: "me/deploy", sha: origin.revision, title: "chore: 이미지 갱신 a2b1ea0", author: "ci", at: iso(5), url: "u", pulls: [], source } } },
      { ...OPEN, origin: { ...origin, commit: { repo: "me/deploy", sha: origin.revision, title: "설정 고침", author: "me", at: iso(5), url: "u", pulls: [] } } },
      { ...DONE, origin },
      { ...DONE, workload: ref("Deployment", "plain"), replicaSet: ref("ReplicaSet", "plain-1") },
    ]);
    renderApp(page, "/rollouts?namespace=demo");
    const rows = within(await screen.findByRole("list", { name: "배포 기록" })).getAllByRole("link");
    expect(within(rows[0] as HTMLElement).getByTestId("rollout-commit")).toHaveTextContent("a2b1ea0 결제 재시도 고침PR #31 · 이슈 #7 · web-5d9");
    expect(within(rows[1] as HTMLElement).getByTestId("rollout-commit")).toHaveTextContent("dddd111 설정 고침직접 커밋 · search-api-8v66r77pr");
    expect(within(rows[2] as HTMLElement).getByTestId("rollout-commit")).toHaveTextContent(/^dddd111load-gen-787958f6cc$/);
    expect(within(rows[3] as HTMLElement).queryByTestId("rollout-commit")).toBeNull();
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
