import { afterEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/utils";
import { Drawer } from "../../components/Drawer";
import { ApplyRequests } from "./ApplyRequests";
import { withRequests } from "./recommend";

afterEach(() => vi.unstubAllGlobals());

const target = { kind: "Deployment", namespace: "shop", name: "web", uid: "uid-web" };
const object = { kind: "Deployment", metadata: { name: "web" }, spec: { template: { spec: { containers: [{ name: "web", resources: { requests: { cpu: "1", memory: "1Gi" }, limits: { memory: "2Gi" } } }] } } } };
const changed = { changes: [{ path: "spec.template.spec.containers[0].resources.requests.cpu", before: "1", after: "120m" }], more: 0, rolls: true, argocd: false, applied: false, at: "" };

/** 읽기와 수정 요청을 모으고, 수정에는 차례로 답한다 */
function server(...edits: unknown[]) {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://x").pathname;
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push({ path, body });
    const answer = path.endsWith("/yaml") ? { object, masked: 0, readAt: "" } : edits[sent.filter((s) => s.path.endsWith("/edit")).length - 1];
    return new Response(JSON.stringify(answer ?? {}), { status: answer ? 200 : 500, headers: { "Content-Type": "application/json" } });
  });
  return sent;
}

describe("비용 바로 적용", () => {
  it("컨테이너 하나의 요청만 바꾸고 한도는 그대로 둔다. 여럿이면 나누지 않는다", () => {
    const next = withRequests(object, "120m", "240Mi") as typeof object;
    expect(next.spec.template.spec.containers[0]?.resources).toEqual({ requests: { cpu: "120m", memory: "240Mi" }, limits: { memory: "2Gi" } });
    expect(object.spec.template.spec.containers[0]?.resources.requests.cpu).toBe("1");
    const two = { spec: { template: { spec: { containers: [{ name: "a" }, { name: "b" }] } } } };
    expect(withRequests(two, "1", "1Gi")).toMatch(/컨테이너가 2개/);
  });

  it("먼저 확인하고, 적용을 눌러야 확인한 그 내용을 보낸다", async () => {
    const sent = server(changed, { ...changed, applied: true });
    const user = userEvent.setup();
    renderApp(<ApplyRequests target={target} cpu="120m" memory="240Mi" pods={3} />);
    await user.click(screen.getByRole("button", { name: "바로 적용" }));
    expect(await screen.findByText(/requests\.cpu: 1 →/)).toBeInTheDocument();
    expect(sent.map((s) => s.path)).toEqual(["/api/v1/live/resources/yaml", "/api/v1/live/resources/edit"]);
    expect(sent[1]?.body.preview).toBe(true);
    await user.click(screen.getByRole("button", { name: "적용" }));
    expect(await screen.findByText(/바꿨습니다/)).toBeInTheDocument();
    expect(sent[2]?.body).toEqual({ ...sent[1]?.body, preview: undefined });
  });

  it("Argo CD 가 관리하면 바꾸지 않고 수정안으로 돌린다", async () => {
    server({ ...changed, argocd: true });
    const user = userEvent.setup();
    renderApp(<ApplyRequests target={target} cpu="120m" memory="240Mi" pods={3} />);
    await user.click(screen.getByRole("button", { name: "바로 적용" }));
    expect(await screen.findByText(/Argo CD 가 관리하는 워크로드/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "적용" })).toBeNull();
  });
});

describe("서랍 위의 확인 창", () => {
  it("Escape 한 번에 창만 닫히고 서랍은 남는다", async () => {
    server(changed);
    const closed = vi.fn();
    const user = userEvent.setup();
    renderApp(
      <Drawer label="고치기" side="right" className="" onClose={closed}>
        <ApplyRequests target={target} cpu="120m" memory="240Mi" pods={3} />
      </Drawer>,
    );
    await user.click(screen.getByRole("button", { name: "바로 적용" }));
    await screen.findByText(/requests\.cpu: 1 →/);
    await user.keyboard("{Escape}");
    expect(screen.queryByText(/requests\.cpu: 1 →/)).toBeNull();
    expect(closed).not.toHaveBeenCalled();
  });
});
