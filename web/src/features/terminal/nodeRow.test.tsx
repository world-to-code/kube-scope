import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp, stubFetch } from "../../test/utils";
import { NodeRow } from "./NodeRow";

const request = (node: string, status: string, decidedAt?: string) => ({ id: `r-${node}`, user: "u", userName: "u", permission: "node.shell", scope: { namespace: "", group: "", resource: "nodes", name: node }, minutes: 30, reason: "점검", status, createdAt: "2026-12-01T00:00:00Z", ...(decidedAt ? { decidedAt } : {}), canDecide: false });

describe("터미널 노드 줄", () => {
  it("승인된 요청이면 남은 시간과 열기, 기다리면 표시만, 없으면 이 자리에서 요청", async () => {
    const posted: unknown[] = [];
    stubFetch({
      "/api/v1/access/me": () => ({ id: "u", name: "u", root: false, grants: [], catalog: [], live: true }),
      "/api/v1/access/requests": (_u, init) => {
        if (init?.method === "POST") posted.push(JSON.parse(String(init.body)));
        return { ttlHours: 24, items: [request("w1", "approved", new Date(Date.now() - 10 * 60_000).toISOString()), request("w2", "pending")] };
      },
    });
    renderApp(
      <ul>
        <NodeRow node="w1" onOpen={() => undefined} />
        <NodeRow node="w2" onOpen={() => undefined} />
        <NodeRow node="w3" onOpen={() => undefined} />
      </ul>,
    );
    expect(await screen.findByText("승인됨 · 20분 남음")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "열기" })).toBeInTheDocument();
    expect(screen.getByText("승인 기다림")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "요청" }));
    const form = within(screen.getByRole("form", { name: "w3 셸 요청" }));
    await user.click(form.getByRole("radio", { name: "60분" }));
    await user.type(form.getByLabelText("이유"), "디스크 확인");
    await user.click(form.getByRole("button", { name: "요청 보내기" }));
    await waitFor(() => expect(posted).toEqual([{ permission: "node.shell", scope: { namespace: "", group: "", resource: "nodes", name: "w3" }, minutes: 60, reason: "디스크 확인" }]));
  });
});
