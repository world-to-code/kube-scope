import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Proposal } from "../../api/types";
import { renderApp, stubFetch } from "../../test/utils";
import SecurityPage from "./SecurityPage";
import { stageOf } from "./proposalStage";

const base = (id: string, extra: Partial<Proposal>): Proposal => ({
  id: 1, source: "chatops", kind: "bot", title: `정책 제안 ${id}`, labels: { alertname: "PolicyProposal", proposal: id }, links: [], actions: [],
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), channel: "c1", channelName: "demo 알림", proposal: id, applied: [], ...extra,
});

describe("제안이 어디까지 왔는지", () => {
  it("버튼이 남았으면 결정 기다림, PR 이면 머지 기다림, 무시, 오브젝트가 있으면 적용됨", () => {
    expect(stageOf(base("a", { actions: [{ id: "policy_approve", value: "{}", label: "차단으로 PR" }] })).text).toBe("결정 기다림");
    expect(stageOf(base("a", { body: "근거\n\n PR #2 올림 ·  승인" })).text).toBe("PR #2 올림 · 머지 기다림");
    expect(stageOf(base("a", { body: "무시함 · x" })).key).toBe("ignored");
    expect(stageOf(base("a", { body: "PR #1 올림", applied: [{ group: "cilium.io", resource: "tracingpolicies", name: "runtime-guard-learned-a-block" }] })).text).toBe("적용됨");
    expect(stageOf(base("a", { labels: { proposal: "a", state: "ignored" }, body: "PR #3" })).key).toBe("ignored");
  });
});

describe("정책 제안 보기", () => {
  it("제안을 결정 기다림부터 보이고, 그 자리에서 승인 버튼과 적용된 정책 링크를 준다", async () => {
    stubFetch({
      "/api/v1/proposals": () => ({
        items: [
          base("f96cb2ef592f", { id: 2, body: "PR #1 올림", applied: [{ group: "cilium.io", resource: "tracingpolicies", name: "runtime-guard-learned-f96cb2ef592f-block", uid: "tp1" }] }),
          base("e3d669c0ab85", { id: 3, body: "기록에서 본 것\n공격 중에 1번", actions: [{ id: "policy_approve", value: "{}", label: "차단으로 PR", style: "primary" }] }),
        ],
      }),
      "/api/v1/channels": () => ({ items: [{ id: "c1", unit: "u", name: "demo 알림", description: "", routes: null, unread: 0, firing: 0, canManage: false, canAsk: true, canAct: true }] }),
      "/api/v1/auth/me": () => ({ enabled: false, method: "", user: null }),
      "/api/v1/access/me": () => ({ id: "u", name: "u", root: true, grants: [], catalog: [], live: false }),
    });
    renderApp(<SecurityPage />, "/security?view=proposals");
    const [first, second] = await screen.findAllByRole("listitem", { name: /^제안 / });
    const cards = [first as HTMLElement, second as HTMLElement] as const;
    expect(cards[0]).toHaveAccessibleName("제안 e3d669c0ab85");
    expect(within(cards[0]).getByText("결정 기다림")).toBeInTheDocument();
    expect(within(within(cards[0]).getByRole("list", { name: "단계" })).getByText("제안").closest("li")).toHaveAttribute("aria-current", "step");
    expect(within(cards[0]).getByRole("button", { name: "차단으로 PR" })).toBeInTheDocument();
    await userEvent.click(within(cards[0]).getByText("근거와 시뮬레이션"));
    expect(cards[0]).toHaveTextContent("공격 중에 1번");
    expect(within(cards[1]).getByText("적용됨")).toBeInTheDocument();
    expect(within(cards[1]).getByRole("link", { name: "runtime-guard-learned-f96cb2ef592f-block" })).toHaveAttribute("href", "/inspect/tp1");
  });
});
