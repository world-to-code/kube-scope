import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ResourceRef } from "../../api/types";
import { changeText } from "../../lib/audit";
import { renderApp } from "../../test/utils";
import { NodeActions } from "./NodeActions";
import { DeleteAction } from "./DeleteAction";
import { WorkloadActions } from "./WorkloadActions";
import { YamlEdit } from "./YamlEdit";
import { YamlView } from "./YamlView";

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
    expect(screen.queryByRole("dialog", { name: "재시작" })).toBeNull();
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

describe("YamlEdit", () => {
  const base = { kind: "Deployment", metadata: { name: "web" }, spec: { replicas: 1, args: ["<가림>"] } };
  const yaml = "kind: Deployment\nmetadata:\n  name: web\nspec:\n  replicas: 1\n  args:\n    - <가림>\n";
  const answer = (patch = {}) => ({ changes: [{ path: "spec.replicas", before: 1, after: 2 }], more: 0, rolls: true, argocd: false, applied: false, at: "", ...patch });
  const box = () => screen.getByLabelText<HTMLTextAreaElement>("web YAML 수정");

  it("바뀌는 곳을 보여 준 뒤 한 번 더 눌러야 고치고, 확인한 내용을 그대로 보낸다", async () => {
    const sent = server({ body: answer({ argocd: true }) }, { body: answer({ applied: true }) });
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderApp(<YamlEdit target={ref("Deployment")} base={base} text={yaml} masked={1} onClose={onClose} />);
    fireEvent.change(box(), { target: { value: yaml.replace("replicas: 1", "replicas: 2") } });
    await user.click(screen.getByRole("button", { name: "확인하기" }));
    expect(await screen.findByText("spec.replicas")).toBeInTheDocument();
    expect(screen.getByLabelText("바꾸기 전").textContent).toBe("1");
    expect(screen.getByLabelText("바꾼 후").textContent).toBe("2");
    expect(screen.getByText(/Pod 템플릿이 바뀝니다/)).toBeInTheDocument();
    expect(screen.getByText(/Argo CD가 관리합니다/)).toBeInTheDocument();
    const body = { ...target, base, object: { ...base, spec: { ...base.spec, replicas: 2 } } };
    expect(sent).toEqual([{ ...body, preview: true }]);
    // Argo CD 가 관리하면 수정안이 기본, 바로 고치는 것은 옆 단추
    expect(screen.getByRole("button", { name: "수정안으로 만들기" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "바로 수정" }));
    expect(await screen.findByText(/수정했습니다/)).toBeInTheDocument();
    expect(sent[1]).toEqual(body);
    await user.click(screen.getByRole("button", { name: "닫기" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("Argo CD 가 관리하면 확인한 바뀌는 곳을 수정안 요청으로 보낸다", async () => {
    const sent = server({ body: answer({ argocd: true }) }, { body: { id: 7, hypothesis: "" } });
    const user = userEvent.setup();
    renderApp(<YamlEdit target={ref("Deployment")} base={base} text={yaml} masked={0} onClose={() => undefined} />);
    fireEvent.change(box(), { target: { value: yaml.replace("replicas: 1", "replicas: 2") } });
    await user.click(screen.getByRole("button", { name: "확인하기" }));
    await user.click(await screen.findByRole("button", { name: "수정안으로 만들기" }));
    expect(await screen.findByText(/요청했습니다/)).toBeInTheDocument();
    expect(sent[1]).toEqual({ kind: "edit", target: { kind: "Deployment", namespace: "shop", name: "web" }, lines: ["spec.replicas: 1 → 2"] });
  });

  it("바뀌는 곳이 다 보이지 않으면 수정안 없이 바로 수정만", async () => {
    server({ body: answer({ argocd: true, more: 3 }) });
    const user = userEvent.setup();
    renderApp(<YamlEdit target={ref("Deployment")} base={base} text={yaml} masked={0} onClose={() => undefined} />);
    fireEvent.change(box(), { target: { value: yaml.replace("replicas: 1", "replicas: 2") } });
    await user.click(screen.getByRole("button", { name: "확인하기" }));
    expect(await screen.findByRole("button", { name: "수정하기" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "수정안으로 만들기" })).toBeNull();
    expect(screen.getByText(/바로 수정만 됩니다/)).toBeInTheDocument();
  });

  it("고치다 멈추면 누르지 않아도 확인하고, 같은 내용은 다시 묻지 않는다", async () => {
    const sent = server({ body: answer() });
    renderApp(<YamlEdit target={ref("Deployment")} base={base} text={yaml} masked={0} onClose={() => undefined} />);
    expect(screen.getByText("고치면 여기에 바뀌는 곳이 나옵니다.")).toBeInTheDocument();
    fireEvent.change(box(), { target: { value: yaml.replace("replicas: 1", "replicas: 2") } });
    expect(await screen.findByRole("button", { name: "수정하기" }, { timeout: 3000 })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "바뀌는 곳" })).getByText("spec.replicas")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "검사" })).getByText("권한과 정책 통과")).toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });

  it("미리보기에서 어디에 어떤 영향이 가는지 보여 준다", async () => {
    const impact = { pods: 3, strategy: "Recreate", services: ["web"], lost: ["canary"], hidden: 1, unknown: ["pods"] };
    server({ body: answer({ impact }) });
    const user = userEvent.setup();
    renderApp(<YamlEdit target={ref("Deployment")} base={base} text={yaml} masked={0} onClose={() => undefined} />);
    fireEvent.change(box(), { target: { value: yaml.replace("replicas: 1", "replicas: 2") } });
    await user.click(screen.getByRole("button", { name: "확인하기" }));
    const list = within(await screen.findByRole("region", { name: "영향" }));
    expect(list.getByText("지금 떠 있는 Pod 3개가 새 Pod로 바뀝니다.")).toBeInTheDocument();
    expect(list.getByText(/Recreate.*서비스가 멈춥니다/)).toBeInTheDocument();
    expect(list.getByText("Service web 이(가) 이 Pod로 통신을 보냅니다.")).toBeInTheDocument();
    expect(list.getByText("Service canary 이(가) 더는 이 Pod로 통신을 보내지 않습니다.")).toBeInTheDocument();
    expect(list.getByText("볼 권한이 없는 것 1개에도 닿습니다.")).toBeInTheDocument();
    expect(list.getByText(/Pod 목록을 읽을 권한이 없어/)).toBeInTheDocument();
  });

  it("잘못된 YAML 은 보내지 않고, 거부돼도 고치던 내용이 남는다", async () => {
    const sent = server({ status: 422, body: { error: { code: "masked", message: "가린 값을 옮길 수 없습니다" } } });
    const user = userEvent.setup();
    renderApp(<YamlEdit target={ref("Deployment")} base={base} text={yaml} masked={0} onClose={() => undefined} />);
    for (const [bad, message] of [["a: [1", /형식이 올바르지/], ["a: 1\na: 2", /형식이 올바르지/], ["- 1", /리소스 하나/], ["", /리소스 하나/]] as const) {
      fireEvent.change(box(), { target: { value: bad } });
      await user.click(screen.getByRole("button", { name: "확인하기" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(message);
    }
    expect(sent).toEqual([]);
    fireEvent.change(box(), { target: { value: "kind: x" } });
    await user.click(screen.getByRole("button", { name: "확인하기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("가린 값을 옮길 수 없습니다");
    expect(box()).toHaveValue("kind: x");
  });

  it("고칠 수 있는 종류를 지금 시점에서 볼 때만 수정 버튼이 있다", async () => {
    for (const [kind, canEdit, shown] of [["Deployment", true, true], ["Deployment", false, false], ["Pod", true, false]] as const) {
      server({ body: { object: base, masked: 1, readAt: "2026-12-02T00:00:00Z" } });
      const { unmount } = renderApp(<YamlView target={ref(kind)} canEdit={canEdit} />);
      fireEvent.click(screen.getByRole("button", { name: "YAML 보기" }));
      await screen.findByRole("button", { name: "새로 읽기" });
      expect(screen.queryByRole("button", { name: "수정" }) !== null).toBe(shown);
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

describe("NodeActions", () => {
  it("배치 멈춤: 먼저 확인하고 한 번 더 눌러야 바꾼다", async () => {
    const calls: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      calls.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ unschedulable: false, applied: !JSON.parse(String(init.body)).preview, at: "2026-12-22T00:00:00Z" }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    renderApp(<NodeActions target={{ uid: "n-1", kind: "Node", namespace: "", name: "n1" }} />);
    await userEvent.click(screen.getByRole("button", { name: "배치 멈춤 (cordon)" }));
    expect(await screen.findByText(/새 Pod 가 배치되지 않게 합니다/)).toBeInTheDocument();
    expect(calls).toEqual([{ action: "cordon", name: "n1", uid: "n-1", preview: true }]);
    await userEvent.click(screen.getByRole("button", { name: "배치 멈추기" }));
    expect(await screen.findByText(/API 서버가 변경을 받았습니다/)).toBeInTheDocument();
    expect(calls[1]).toEqual({ action: "cordon", name: "n1", uid: "n-1" });
  });

  it("이미 멈춰 있으면 서버의 이유를 보인다", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { code: "unchanged", message: "이미 배치가 멈춰 있습니다" } }), { status: 409, headers: { "Content-Type": "application/json" } }));
    renderApp(<NodeActions target={{ uid: "n-1", kind: "Node", namespace: "", name: "n1" }} />);
    await userEvent.click(screen.getByRole("button", { name: "배치 멈춤 (cordon)" }));
    expect(await screen.findByText("이미 배치가 멈춰 있습니다")).toBeInTheDocument();
  });

  it("지금 상태에 맞는 단추만: 멈춘 노드는 다시 배치, 아닌 노드는 배치 멈춤", () => {
    const n = { uid: "n-1", kind: "Node" as const, namespace: "", name: "n1" };
    const { unmount } = renderApp(<NodeActions target={n} cordoned />);
    expect(screen.getByText("배치 멈춤 중")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "다시 배치 (uncordon)" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "배치 멈춤 (cordon)" })).toBeNull();
    unmount();
    renderApp(<NodeActions target={n} cordoned={false} />);
    expect(screen.getByRole("button", { name: "배치 멈춤 (cordon)" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "다시 배치 (uncordon)" })).toBeNull();
  });
});

describe("DrainPanel", () => {
  const preview = {
    unschedulable: false,
    pods: [
      { uid: "1", namespace: "shop", name: "web-1", owner: "ReplicaSet web", group: "move", result: "ok" },
      { uid: "2", namespace: "shop", name: "db-0", owner: "StatefulSet db", group: "move", result: "blocked" },
      { uid: "3", namespace: "shop", name: "debug", group: "move", unmanaged: true, result: "skipped" },
      { uid: "4", namespace: "shop", name: "agent", owner: "DaemonSet agent", group: "daemonset" },
    ],
    hidden: { ok: 2 },
    omitted: 0,
    applied: false,
    at: "2026-12-22T00:00:00Z",
  };

  it("미리 보기로 Pod 마다 옮길 수 있는지 보이고, 고른 뒤 한 번 더 눌러야 비운다", async () => {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      // 갈 곳: web-1 은 n2 로, db-0 은 갈 곳 없음, debug 는 n3 를 모름
      const sched = /\/resources\/(\d)\/scheduling/.exec(String(url));
      if (sched) {
        const node = (n: string, result: string, current = false) => ({ node: { uid: n, kind: "Node", namespace: "", name: n }, current, result, checks: [] });
        const nodes = { "1": [node("n1", "passed", true), node("n2", "passed")], "2": [node("n1", "passed", true), node("n2", "excluded")], "3": [node("n3", "unknown")] }[sched[1] ?? ""] ?? [];
        return new Response(JSON.stringify({ at: "", nodes, partial: false, notChecked: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sent.push(body);
      const done = { ...preview, applied: true, pods: preview.pods.map((p) => (p.name === "debug" && body.unmanaged ? { ...p, result: "ok" } : p)) };
      return new Response(JSON.stringify(body.preview ? preview : done), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    renderApp(<NodeActions target={{ uid: "n-1", kind: "Node", namespace: "", name: "n1" }} />);
    await userEvent.click(screen.getByRole("button", { name: "비우기 (drain)" }));
    const list = await screen.findByRole("list", { name: "옮길 Pod" });
    expect(list).toHaveTextContent("PDB 가 막음");
    expect(list).toHaveTextContent("고르지 않음");
    // 가운데 창에서, Pod 마다 갈 곳을 미리 계산해 보인다
    expect(screen.getByRole("dialog", { name: "비우기 (drain)" })).toContainElement(list);
    expect(await within(list).findByText("n2")).toBeInTheDocument();
    expect(await within(list).findByText("갈 곳 없음")).toBeInTheDocument();
    expect(await within(list).findByText("n3 (확인 필요)")).toBeInTheDocument();
    expect(screen.getByText("볼 권한이 없는 Pod 2개도 옮깁니다.")).toBeInTheDocument();
    expect(screen.getByText("DaemonSet 1개는 노드에 남습니다.")).toBeInTheDocument();
    expect(sent).toEqual([{ name: "n1", uid: "n-1", preview: true, unmanaged: false, localData: false }]);
    await userEvent.click(screen.getByRole("checkbox", { name: /관리자 없는 Pod 도 옮기기/ }));
    await screen.findByRole("list", { name: "옮길 Pod" });
    expect(sent.at(-1)).toMatchObject({ preview: true, unmanaged: true });
    // 단추에 실제로 옮길 수 (옮길 수 있음 1 + 볼 권한 없는 2)
    await userEvent.click(screen.getByRole("button", { name: "3개 옮기고 비우기" }));
    expect(await screen.findByText(/에서 4개를 옮겼습니다/)).toBeInTheDocument();
    expect(sent.at(-1)).toEqual({ name: "n1", uid: "n-1", unmanaged: true, localData: false });
  });
});

describe("NodeLogsPanel", () => {
  it("고른 서비스의 로그를 읽고, kubelet 이 조회를 켜지 않았으면 서버의 안내를 보인다", async () => {
    const sent: unknown[] = [];
    let off = false;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return off
        ? new Response(JSON.stringify({ error: { code: "log_query_off", message: "이 노드의 kubelet 이 노드 로그 조회를 켜지 않았습니다" } }), { status: 409, headers: { "Content-Type": "application/json" } })
        : new Response(JSON.stringify({ text: "I1222 containerd started", truncated: false, readAt: "2026-12-22T00:00:00Z" }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    renderApp(<NodeActions target={{ uid: "n-1", kind: "Node", namespace: "", name: "n1" }} />);
    await userEvent.click(screen.getByRole("button", { name: "노드 로그" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "서비스" }), "containerd");
    await userEvent.click(screen.getByRole("button", { name: "마지막 500줄 읽기" }));
    expect(await screen.findByText("I1222 containerd started")).toBeInTheDocument();
    expect(sent).toEqual([{ name: "n1", service: "containerd", lines: 500 }]);
    off = true;
    await userEvent.click(screen.getByRole("button", { name: "마지막 500줄 읽기" }));
    expect(await screen.findByText(/노드 로그 조회를 켜지 않았습니다/)).toBeInTheDocument();
  });
});

describe("주소로 연 작업 (?action=)", () => {
  it("미리 보기까지만 하고 실행은 누를 때 한다", async () => {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ unschedulable: true, applied: false, at: "2026-12-22T00:00:00Z" }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    renderApp(<NodeActions target={{ uid: "n-1", kind: "Node", namespace: "", name: "n1" }} open="cordon" />);
    await screen.findByRole("button", { name: /^배치 멈추기$|실행|멈추기/ });
    expect(sent).toEqual([{ action: "cordon", name: "n1", uid: "n-1", preview: true }]);
  });
});

describe("NodeShellPanel", () => {
  it("승인이 없으면 권한 요청으로 보내고, 꺼져 있으면 그렇다고 알린다", async () => {
    let reply = new Response(JSON.stringify({ error: { code: "forbidden", message: "승인된 노드 셸 요청이 없습니다" } }), { status: 403, headers: { "Content-Type": "application/json" } });
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return reply.clone();
    });
    renderApp(<NodeActions target={{ uid: "n-1", kind: "Node", namespace: "", name: "n1" }} />);
    await userEvent.click(screen.getByRole("button", { name: "긴급 셸" }));
    expect(screen.getByText(/root 셸을 엽니다/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "열기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("승인된 노드 셸 요청이 없습니다");
    expect(screen.getByRole("link", { name: "권한 요청" })).toHaveAttribute("href", "/access?view=requests");
    expect(sent).toEqual([{ name: "n1" }]);

    reply = new Response("404 page not found", { status: 404 });
    await userEvent.click(screen.getByRole("button", { name: "닫기" }));
    await userEvent.click(screen.getByRole("button", { name: "긴급 셸" }));
    await userEvent.click(screen.getByRole("button", { name: "열기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("긴급 노드 셸을 켜지 않았습니다");
    expect(screen.queryByRole("link", { name: "권한 요청" })).toBeNull();
  });
});
