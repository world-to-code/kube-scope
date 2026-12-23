import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { renderApp, stubFetch } from "../../test/utils";
import type { Channel, ChannelMessage } from "../../api/types";
import { ChannelChat } from "./ChannelChat";

const CH: Channel = { id: "c1", unit: "t", name: "demo", description: "", unread: 0, firing: 0, canManage: false, canAsk: false, canAct: false, routes: null };
const msg = (id: number, title: string, over: Partial<ChannelMessage> = {}): ChannelMessage => {
  const at = new Date(Date.UTC(2026, 11, 1, 0, id)).toISOString();
  return { id, source: "alertmanager", kind: "alert", title, labels: {}, links: [], createdAt: at, updatedAt: at, ...over };
};
const scroll = vi.fn();
beforeEach(() => {
  scroll.mockClear();
  Element.prototype.scrollIntoView = scroll;
});
afterEach(() => vi.unstubAllGlobals());

function open(next: number) {
  return stubFetch({
    "/api/v1/channels/c1/messages": (u) =>
      u.searchParams.get("firing") ? { items: [], next: 0 } : u.searchParams.get("before") === "10" ? { items: [msg(4, "예전 알림")], next: 0 } : { items: [msg(10, "새 알림")], next },
    "/api/v1/channels": () => ({ items: [CH] }),
    "/api/v1/quarantine": () => ({ items: [] }),
  });
}

describe("채널의 그 글로", () => {
  it("불러온 범위에 없으면 이전 기록을 읽어 찾아 표시한다", async () => {
    const { calls } = open(10);
    renderApp(<ChannelChat channel={CH} target={4} />);
    const row = (await screen.findByText("예전 알림")).closest("#msg-4");
    expect(row).toHaveAttribute("aria-current", "true");
    // 찾아 옮기는 것은 그린 다음이라, 바쁜 CI 에서는 글이 보인 뒤에 불린다
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(calls.filter((c) => c.includes("before=10"))).toHaveLength(1);
  });

  it("끝까지 읽어도 없으면 그렇다고 알린다", async () => {
    open(0);
    renderApp(<ChannelChat channel={CH} target={3} />);
    expect(await screen.findByText(/찾는 글이 오래되었거나 지워져/)).toBeInTheDocument();
  });
});
