import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Rollout } from "../../api/types";
import { renderApp, stubFetch } from "../../test/utils";
import { RecentDeploys } from "./RecentDeploys";

const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
const one = (name: string, minAgo: number, extra: Partial<Rollout> = {}): Rollout => ({
  workload: { uid: `d-${name}`, kind: "Deployment", namespace: "shop", name },
  replicaSet: { uid: `rs-${name}`, kind: "ReplicaSet", namespace: "shop", name: `${name}-5d9` },
  startedAt: iso(minAgo), finishedAt: iso(minAgo - 1), pods: 1, ...extra,
});
const stub = (items: Rollout[]) => stubFetch({ "/api/v1/rollouts": () => ({ from: iso(360), to: iso(0), truncated: false, items }) });

describe("개요의 최근 배포", () => {
  it("최근 다섯 건을 커밋과 함께 보여 주고, 줄은 그 배포의 재연으로, 머리의 링크는 배포 기록으로 간다", async () => {
    const origin = { application: { uid: "app1", kind: "Application" as const, namespace: "cicd", name: "shop" }, revision: "abc1234000000000000000000000000000000000", deployedAt: iso(3), repoURL: "https://github.com/me/deploy", automated: true, anchoredAt: iso(3), anchor: { uid: "rs-web", kind: "ReplicaSet" as const, namespace: "shop", name: "web-5d9" },
      commit: { repo: "me/deploy", sha: "abc1234000000000000000000000000000000000", title: "결제 재시도 고침", author: "dev", at: iso(4), url: "https://github.com/me/deploy/commit/abc1234", pulls: [{ number: 12, title: "결제", url: "https://github.com/me/deploy/pull/12", author: "dev" }] } };
    stub([one("web", 3, { origin }), ...["a", "b", "c", "d", "e"].map((n, i) => one(n, 10 + i))]);
    renderApp(<RecentDeploys />, "/?namespace=shop");
    const rows = within(await screen.findByRole("list", { name: "최근 배포" })).getAllByRole("listitem");
    expect(rows).toHaveLength(5);
    const first = within(rows[0] as HTMLElement);
    expect(first.getByTestId("rollout-commit")).toHaveTextContent("abc1234 결제 재시도 고침PR #12 · web-5d9");
    expect(first.getByRole("link", { name: "web 재연 보기" }).getAttribute("href")).toMatch(/^\/replay\/d-web\?namespace=shop&from=.*via=overview/);
    expect(first.getByRole("link", { name: "커밋 abc1234" })).toHaveAttribute("href", "https://github.com/me/deploy/commit/abc1234");
    expect(first.getByRole("link", { name: "PR #12" })).toHaveAttribute("href", "https://github.com/me/deploy/pull/12");
    expect(screen.getByRole("link", { name: "6시간 동안 6건 모두 보기" })).toHaveAttribute("href", "/rollouts?namespace=shop");
  });

  it("배포가 없으면 자리를 차지하지 않는다", async () => {
    const { calls } = stub([]);
    renderApp(<RecentDeploys />, "/");
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(screen.queryByRole("heading", { name: "최근 배포" })).toBeNull();
  });
});
