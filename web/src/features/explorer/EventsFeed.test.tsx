import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { KubeEvent } from "../../api/types";
import { renderApp } from "../../test/utils";
import { EventsFeed } from "./EventsFeed";

const pod = (name: string) => ({ uid: `uid-${name}`, kind: "Pod" as const, namespace: "demo", name });
const ev = (name: string, ts: string): KubeEvent => ({
  id: `e-${name}`, ts, firstTs: ts, count: 1, severity: "WARN", reason: "Quarantined", message: "보안 탐지로 격리됨", component: "n8n", object: pod(name),
});

afterEach(() => vi.unstubAllGlobals());

describe("이벤트: 격리 이벤트", () => {
  it("줄마다 그 파드의 지금 격리 상태를 붙이고, 끝난 격리는 강조하지 않는다", async () => {
    const items = [ev("web-held", "2026-12-06T06:00:00Z"), ev("web-gone", "2026-12-06T05:00:00Z"), ev("web-old", "2026-11-01T00:00:00Z")];
    const quarantine = {
      from: "", to: "", items: [
        { pod: pod("web-held"), workload: null, app: "web", reason: "웹셸", quarantinedAt: null, state: "held", stateAt: "2026-12-06T06:00:00Z", phase: "Running", node: "" },
        { pod: pod("web-gone"), workload: null, app: "web", reason: "웹셸", quarantinedAt: null, state: "gone", stateAt: "2026-12-06T05:30:00Z", phase: "", node: "", deletedBy: "attack-runner (시험 파드, 격리 3시간 뒤 자동 삭제)" },
      ],
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const p = new URL(String(input), "http://x").pathname.replace("/api/v1", "");
      if (p === "/events") return new Response(JSON.stringify({ items, next: null }));
      if (p === "/quarantine") return new Response(JSON.stringify(quarantine));
      return new Response("{}", { status: 404 });
    }));
    renderApp(<EventsFeed />, "/explore?tab=events&namespace=demo");
    const row = async (name: string) => (await screen.findByText(name)).closest("div.border-b") as HTMLElement;
    const held = await row("web-held");
    expect(await within(held).findByText("지금 격리 중")).toBeTruthy();
    expect(held.className).toContain("border-l-st-error");
    const gone = await row("web-gone");
    // 지운 쪽이 이름을 남겼으면 붙인다
    expect(within(gone).getByText("격리 후 지워짐 · attack-runner")).toBeTruthy();
    expect(within(gone).getByText("🔒 보안 위협")).toBeTruthy();
    expect(gone.className).not.toContain("border-l-st-error");
    // 목록 기간 밖이라 상태를 모르면 예전처럼 강조만
    const old = await row("web-old");
    expect(within(old).queryByText(/격리 중|지워짐/)).toBeNull();
    expect(old.className).toContain("border-l-st-error");
  });
});

describe("이벤트: 한 줄", () => {
  it("이유를 우리말로 먼저 적고, 이유로 거르며, 펼치면 메시지 전체와 횟수가 나온다", async () => {
    const long = "0/2 nodes are available: 2 Insufficient memory.";
    const items: KubeEvent[] = [
      { ...ev("trainer", "2026-12-21T06:20:00Z"), firstTs: "2026-12-21T06:00:00Z", count: 5, reason: "FailedScheduling", message: long, component: "default-scheduler" },
      { ...ev("cart", "2026-12-21T06:10:00Z"), reason: "Unhealthy", message: "Readiness probe failed: 503" },
    ];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input).includes("/events") ? { items, nextCursor: null } : { items: [] }))));
    const user = userEvent.setup();
    renderApp(<EventsFeed />, "/explore?tab=events");
    expect(await screen.findByText("준비 검사(readiness) 실패")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^배치할 노드 없음\s*1/ }));
    const row = screen.getByRole("listitem");
    await user.click(within(row).getByRole("button", { name: "trainer 펼치기" }));
    expect(within(row).getAllByText(long)).toHaveLength(1);
    expect(within(row).getByText(/~ .* · 5회 · 보고: default-scheduler/)).toBeTruthy();
  });
});
