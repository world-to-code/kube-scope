import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { NamespaceSummary } from "../../api/types";
import { renderApp, stubFetch } from "../../test/utils";
import { Summary } from "./Summary";

const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
const ns = (namespace: string, healthy: number, degraded: number, error: number, warnings: number): NamespaceSummary => ({
  namespace,
  total: healthy + degraded + error,
  byStatus: { healthy, degraded, error, unknown: 0 } as NamespaceSummary["byStatus"],
  worst: error > 0 ? "error" : degraded > 0 ? "degraded" : "healthy",
  warnings,
});
const rollout = (name: string, done: boolean) => ({
  workload: { uid: `d-${name}`, kind: "Deployment", namespace: "shop", name },
  replicaSet: { uid: `rs-${name}`, kind: "ReplicaSet", namespace: "shop", name: `${name}-1` },
  startedAt: iso(30), finishedAt: done ? iso(28) : null, pods: 1,
});
const stub = () =>
  stubFetch({
    "/api/v1/namespaces": () => ({ at: iso(0), items: [ns("shop", 5, 1, 2, 3), ns("db", 4, 0, 0, 0)] }),
    "/api/v1/rollouts": () => ({ from: iso(360), to: iso(0), truncated: false, items: [rollout("web", true), rollout("api", false)] }),
  });

describe("개요 첫 줄 요약", () => {
  it("리소스, 문제, 경고, 배포를 세고 숫자를 누르면 그 목록으로 간다", async () => {
    stub();
    renderApp(<Summary />, "/");
    const list = within(await screen.findByRole("list", { name: "요약" }));
    expect(await list.findByRole("link", { name: "리소스 12, 정상 9 · 주의 1 · 오류 2" })).toHaveAttribute("href", "/resources");
    expect(list.getByRole("link", { name: "문제 3, 가장 많은 곳 shop" })).toHaveAttribute("href", "/resources?status=error%2Cdegraded");
    expect(list.getByText("네임스페이스 1곳")).toBeInTheDocument();
    expect(await list.findByRole("link", { name: "배포 · 6시간 2, 진행 중 1" })).toHaveAttribute("href", "/rollouts");
  });

  it("네임스페이스를 고르면 그 안만 센다", async () => {
    stub();
    renderApp(<Summary />, "/?namespace=db");
    const list = within(await screen.findByRole("list", { name: "요약" }));
    expect(await list.findByRole("link", { name: "리소스 4, 정상 4 · 주의 0 · 오류 0" })).toBeInTheDocument();
    expect(list.getByRole("link", { name: "문제 0, 모두 정상" })).toBeInTheDocument();
  });
});
