import { afterEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ResourceRef } from "../../api/types";
import { changeText } from "../../lib/audit";
import { renderApp } from "../../test/utils";
import { DeleteAction } from "./DeleteAction";
import { WorkloadActions } from "./WorkloadActions";

afterEach(() => vi.unstubAllGlobals());

const ref = (kind: string) => ({ uid: "d1", kind, namespace: "shop", name: "web", status: "healthy" }) as unknown as ResourceRef;

/** 보낸 본문을 모으고, 차례로 답한다. */
function server(...answers: Array<{ status?: number; body: unknown }>) {
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", (_: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    const { status = 200, body } = answers[sent.length - 1] ?? { status: 500, body: {} };
    return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  });
  return sent;
}
const target = { kind: "Deployment", namespace: "shop", name: "web", uid: "d1" };
const result = (patch = {}) => ({ replicas: 2, argocd: false, onDelete: false, applied: false, at: "2026-12-02T00:00:00Z", ...patch });

describe("WorkloadActions", () => {
  it("먼저 확인만 하고, 한 번 더 눌러야 재시작한다", async () => {
    const sent = server({ body: result({ argocd: true }) }, { body: result({ applied: true }) });
    const user = userEvent.setup();
    renderApp(<WorkloadActions target={ref("Deployment")} />);
    expect(sent).toEqual([]);
    await user.click(screen.getByRole("button", { name: "재시작" }));
    expect(await screen.findByText(/Argo CD가 관리합니다/)).toBeInTheDocument();
    expect(sent).toEqual([{ ...target, action: "restart", preview: true }]);
    await user.click(screen.getByRole("button", { name: "재시작하기" }));
    expect(await screen.findByText(/변경을 받았습니다/)).toBeInTheDocument();
    expect(sent[1]).toEqual({ ...target, action: "restart" });
  });

  it("크기는 확인했을 때의 값을 함께 보내고, 0개면 경고하고, 실패하면 이유를 보여 준다", async () => {
    const sent = server({ body: result() }, { status: 409, body: { error: { code: "changed", message: "다시 확인하세요" } } });
    const user = userEvent.setup();
    renderApp(<WorkloadActions target={ref("Deployment")} />);
    await user.click(screen.getByRole("button", { name: "크기 조정" }));
    for (const wrong of ["", "101", "-1", "1.5"]) {
      await user.clear(screen.getByLabelText("새 복제본 수"));
      if (wrong) await user.type(screen.getByLabelText("새 복제본 수"), wrong);
      await user.click(screen.getByRole("button", { name: "확인하기" }));
      expect(screen.getByRole("alert")).toHaveTextContent("0에서 100");
    }
    expect(sent).toEqual([]);
    await user.clear(screen.getByLabelText("새 복제본 수"));
    await user.type(screen.getByLabelText("새 복제본 수"), "0");
    await user.click(screen.getByRole("button", { name: "확인하기" }));
    expect(await screen.findByText(/모두 꺼집니다/)).toBeInTheDocument();
    expect(screen.getByText(/2개에서 0개로/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "0개로 바꾸기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("다시 확인하세요");
    expect(sent).toEqual([
      { ...target, action: "scale", replicas: 0, preview: true },
      { ...target, action: "scale", replicas: 0, from: 2 },
    ]);
  });

  it("취소하면 바꾸지 않고, 할 수 없는 종류에는 버튼이 없다", async () => {
    const sent = server({ body: result() });
    const user = userEvent.setup();
    const { unmount } = renderApp(<WorkloadActions target={ref("DaemonSet")} />);
    expect(screen.queryByRole("button", { name: "크기 조정" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "재시작" }));
    await user.click(await screen.findByRole("button", { name: "취소" }));
    expect(screen.queryByRole("region", { name: "재시작" })).toBeNull();
    expect(sent).toHaveLength(1);
    unmount();
    renderApp(<WorkloadActions target={ref("Pod")} />);
    expect(screen.queryByRole("button", { name: "재시작" })).toBeNull();
  });
});

describe("DeleteAction", () => {
  const answer = (patch = {}) => ({ volatile: false, argocd: false, applied: false, at: "", ...patch });

  it("이름을 그대로 적어야 지울 수 있다", async () => {
    const sent = server({ body: answer({ argocd: true }) }, { body: answer({ applied: true }) });
    const user = userEvent.setup();
    renderApp(<DeleteAction target={ref("Deployment")} />);
    await user.click(screen.getByRole("button", { name: "삭제" }));
    const go = await screen.findByRole("button", { name: "지우기" });
    expect(screen.getByText(/하위 리소스도 함께/)).toBeInTheDocument();
    expect(go).toBeDisabled();
    await user.type(screen.getByLabelText(/이름을 그대로/), "we{Enter}");
    expect(sent).toEqual([{ ...target, preview: true }]);
    await user.type(screen.getByLabelText(/이름을 그대로/), "b");
    await user.click(go);
    expect(await screen.findByText(/삭제를 받았습니다/)).toBeInTheDocument();
    expect(sent[1]).toEqual(target);
  });

  it("Pod 는 다시 만들어지는지 알려 주고, 거부한 이유를 보여 준다", async () => {
    server({ body: answer({ owner: "ReplicaSet web-x", volatile: true }) }, { status: 409, body: { error: { code: "changed", message: "대상이 바뀌었습니다" } } }, { body: answer() });
    const user = userEvent.setup();
    renderApp(<DeleteAction target={ref("Pod")} />);
    await user.click(screen.getByRole("button", { name: "삭제" }));
    expect(await screen.findByText(/ReplicaSet web-x이\(가\) 관리/)).toBeInTheDocument();
    expect(screen.getByText(/emptyDir/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "지우기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("대상이 바뀌었습니다");
    await user.click(screen.getByRole("button", { name: "닫기" }));
    await user.click(screen.getByRole("button", { name: "삭제" }));
    expect(await screen.findByText(/다시 만들어지지 않습니다/)).toBeInTheDocument();
  });

  it("지울 수 없는 종류에는 버튼이 없다", () => {
    for (const kind of ["PersistentVolumeClaim", "ConfigMap", "Node"]) {
      const { unmount } = renderApp(<DeleteAction target={ref(kind)} />);
      expect(screen.queryByRole("button", { name: "삭제" })).toBeNull();
      unmount();
    }
  });
});

it("감사 기록에서 시도를 성공으로 보여 주지 않는다", () => {
  const entry = (phase: string, outcome: "allowed" | "denied" = "allowed") => changeText({ action: "workload.restart", outcome, detail: { phase } });
  expect(entry("started")).toMatch(/시작함/);
  expect(entry("unknown")).toMatch(/모름/);
  expect(changeText({ action: "resource.delete", outcome: "allowed", detail: { phase: "started" } })).toMatch(/시작함/);
  expect(entry("denied", "denied")).toBeNull();
  expect(changeText({ action: "login", outcome: "allowed", detail: {} })).toBeNull();
});
