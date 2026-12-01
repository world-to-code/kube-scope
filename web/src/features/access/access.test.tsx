import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AccessDirectory, AccessMe, AccessPermission } from "../../api/types";
import { dependents, givable, scopeText, unitRows } from "../../lib/access";
import { renderApp } from "../../test/utils";
import AccessPage from "./AccessPage";

const perm = (id: string, label: string, patch: Partial<AccessPermission> = {}): AccessPermission => ({ id, label, management: false, keyed: false, ready: true, resources: [], implies: [], ...patch });
const CATALOG = [
  perm("resource.view", "리소스 보기"),
  perm("resource.history", "변경 이력 보기", { implies: ["resource.view"] }),
  perm("resource.delete", "삭제", { ready: false }),
  perm("configmap.keys.view", "ConfigMap 키 이름 보기", { keyed: true, resources: ["/configmaps"], implies: ["resource.view"] }),
  perm("user.create", "사용자 만들기", { management: true }),
];
const pods = { namespace: "shop", group: "", resource: "pods", name: "*" };
const ME: AccessMe = { id: "me", name: "lead", root: false, catalog: CATALOG, grants: [{ permission: "resource.history", scope: pods, delegable: true }, { permission: "user.create", scope: { ...pods, unit: "team" }, delegable: false }] };
const ROOT: AccessMe = { ...ME, root: true, grants: [] };
const DIR: AccessDirectory = {
  units: [
    { id: "part", parent: "team", name: "파트", can: ["grant.create", "grant.revoke", "user.disable", "user.invite", "group.member.add"] },
    { id: "team", parent: "", name: "팀", can: ["user.create"] },
  ],
  users: [{ id: "dev", unit: "part", name: "dev", root: false, disabled: false, linked: false }],
  groups: [{ id: "devs", unit: "part", name: "개발" }],
  members: [],
  grants: [
    { id: "g1", user: "dev", permission: "resource.view", scope: pods, delegable: true },
    { id: "g2", group: "devs", permission: "resource.view", scope: pods, delegable: false, parent: "g1" },
  ],
};

interface Sent { method: string; path: string; body: unknown }
let sent: Sent[] = [];

/** fail 을 주면 그 번째 변경 요청을 거부한다. */
function setup(me: AccessMe, path = "/access", fail = 0) {
  sent = [];
  const routes: Record<string, unknown> = {
    "/access/me": me,
    "/access/directory": DIR,
    "/access/audit": { items: [{ seq: 1, at: "2026-12-01T00:00:00Z", actorId: "me", actor: "lead", action: "user.create", target: "dev", outcome: "denied", detail: {} }], next: 0 },
    "/meta": { namespaces: ["", "shop"], kinds: [] },
    "/catalog/kinds": {
      items: [["", "pods", "Pod", true], ["", "nodes", "Node", false], ["", "configmaps", "ConfigMap", true], ["", "secrets", "Secret", true]].map(([group, resource, kind, namespaced]) => ({
        group, resource, kind, namespaced, access: resource === "secrets" ? "excluded" : "allowed",
      })),
    },
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input), "http://x").pathname.replace("/api/v1", "");
    if (init?.method) {
      sent.push({ method: init.method, path: p, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (sent.length === fail) return new Response(JSON.stringify({ error: { code: "forbidden", message: "이 작업을 할 권한이 없습니다" } }), { status: 403 });
      if (p.endsWith("/invite")) return new Response(JSON.stringify({ token: "tok", expires: "2026-12-02T00:00:00Z" }));
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify(routes[p] ?? {}), { status: p in routes ? 200 : 404 });
  }));
  renderApp(<AccessPage />, path);
  return userEvent.setup();
}

beforeEach(() => vi.stubGlobal("scrollTo", vi.fn()));
afterEach(() => vi.unstubAllGlobals());

describe("권한 도우미", () => {
  it("나눠 줄 수 있는 권한과 거기 포함된 것만, 아직 없는 기능은 빼고 준다", () => {
    expect(givable(ME).map((p) => p.id)).toEqual(["resource.view", "resource.history"]);
    expect(givable(ROOT).map((p) => p.id)).not.toContain("resource.delete");
  });
  it("범위를 말로 풀고, 모든 네임스페이스와 클러스터 범위를 구별한다", () => {
    expect(scopeText(pods, [])).toBe("shop › pods › 모든 이름");
    expect(scopeText({ namespace: "", group: "", resource: "nodes", name: "n1" }, [])).toBe("클러스터 범위 › nodes › n1");
    expect(scopeText({ namespace: "*", group: "*", resource: "*", name: "*" }, [])).toBe("모든 네임스페이스 › 모든 종류 › 모든 이름");
    expect(scopeText({ ...pods, resource: "configmaps", key: "a" }, [])).toContain("키 a");
    expect(scopeText({ ...pods, unit: "team" }, DIR.units)).toBe("팀 영역과 그 아래");
  });
  it("영역은 위에서 아래로 놓고, 위가 보이지 않으면 맨 위에 둔다", () => {
    expect(unitRows(DIR.units).map((r) => [r.unit.id, r.depth])).toEqual([["team", 0], ["part", 1]]);
    expect(unitRows(DIR.units.slice(0, 1)).map((r) => r.depth)).toEqual([0]);
  });
  it("함께 사라질 권한을 끝까지 센다", () => {
    expect(dependents([...DIR.grants, { id: "g3", user: "dev", permission: "resource.view", scope: pods, delegable: false, parent: "g2" }], "g1")).toBe(2);
  });
});

describe("AccessPage", () => {
  it("할 수 있는 일만 버튼으로 보인다", async () => {
    const user = setup(ME);
    await user.click(await screen.findByRole("button", { name: /^dev/ }));
    expect(screen.getByRole("button", { name: "dev 사용 중지" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "dev 삭제" })).toBeNull();
    expect(screen.queryByRole("button", { name: "이름 바꾸기" })).toBeNull();
    expect(screen.queryByRole("button", { name: "파트 영역 관리" })).toBeNull();
    expect(screen.queryByRole("button", { name: "감사 기록" })).toBeNull();
    expect(screen.getByTestId("location")).toHaveTextContent("subject=user%3Adev");
  });

  it("사용자를 고른 영역에 만든다", async () => {
    const user = setup(ME);
    await user.click(await screen.findByRole("button", { name: "팀 영역 관리" }));
    await user.click(screen.getByRole("button", { name: "사용자 만들기" }));
    await user.type(screen.getByLabelText("새 사용자 이름"), " kim ");
    await user.click(screen.getByRole("button", { name: "만들기" }));
    await waitFor(() => expect(sent).toEqual([{ method: "POST", path: "/access/users", body: { unit: "team", name: "kim" } }]));
  });

  it("거두기 전에 함께 사라지는 것을 알리고, 한 번 더 눌러야 거둔다", async () => {
    const user = setup(ME, "/access?subject=user:dev");
    await user.click(await screen.findByRole("button", { name: "리소스 보기 거두기" }));
    expect(screen.getByText(/보이는 것만 1개/)).toBeInTheDocument();
    expect(sent).toEqual([]);
    await user.click(screen.getByRole("button", { name: "거두기" }));
    await waitFor(() => expect(sent).toEqual([{ method: "DELETE", path: "/access/grants/g1", body: undefined }]));
  });

  it("범위를 모두 고르기 전에는 줄 수 없고, 동작마다 하나씩 준다", async () => {
    const user = setup(ROOT, "/access?subject=user:dev");
    await user.click(await screen.findByRole("button", { name: "권한 주기" }));
    const form = within(screen.getByRole("form", { name: "권한 주기" }));
    const submit = () => form.getByRole("button", { name: /주기$/ });
    await form.findByRole("option", { name: "ConfigMap" });
    expect(form.queryByRole("option", { name: "Secret" })).toBeNull();
    expect(form.queryByLabelText("삭제")).toBeNull();
    await user.click(form.getByLabelText("리소스 보기"));
    await user.click(form.getByLabelText("ConfigMap 키 이름 보기"));
    expect(submit()).toBeDisabled();
    await user.selectOptions(form.getByLabelText("리소스 종류"), "/configmaps");
    await user.selectOptions(form.getByLabelText("네임스페이스"), "shop");
    await user.type(form.getByLabelText(/^이름/), "app");
    expect(submit()).toBeDisabled();
    await user.type(form.getByLabelText(/^ConfigMap 키정확한/), "a.yaml");
    await user.click(submit());
    await waitFor(() => expect(sent).toHaveLength(2));
    const scope = { namespace: "shop", group: "", resource: "configmaps", name: "app" };
    expect(sent.map((s) => s.body)).toEqual([
      { user: "dev", permission: "resource.view", scope, delegable: false },
      { user: "dev", permission: "configmap.keys.view", scope: { ...scope, key: "a.yaml" }, delegable: false },
    ]);
  });

  it("네임스페이스가 없는 종류와 모든 종류의 범위를 구별해 보낸다", async () => {
    const user = setup(ROOT, "/access?subject=group:devs");
    await user.click(await screen.findByRole("button", { name: "권한 주기" }));
    const form = within(screen.getByRole("form", { name: "권한 주기" }));
    await form.findByRole("option", { name: "Node" });
    await user.selectOptions(form.getByLabelText("리소스 종류"), "*");
    expect(form.queryByLabelText("ConfigMap 키 이름 보기")).toBeNull();
    await user.selectOptions(form.getByLabelText("네임스페이스"), "*");
    await user.selectOptions(form.getByLabelText("리소스 종류"), "/nodes");
    expect(form.queryByLabelText("네임스페이스")).toBeNull();
    await user.type(form.getByLabelText(/^이름/), "*");
    await user.click(form.getByLabelText("리소스 보기"));
    await user.click(form.getByRole("button", { name: "권한 주기" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toMatchObject({ group: "devs", scope: { namespace: "", group: "", resource: "nodes", name: "*" } });
  });

  it("중간에 거부되면 이미 준 것을 알리고 남은 것만 다시 준다", async () => {
    const user = setup(ROOT, "/access?subject=user:dev", 2);
    await user.click(await screen.findByRole("button", { name: "권한 주기" }));
    const form = within(screen.getByRole("form", { name: "권한 주기" }));
    await form.findByRole("option", { name: "Pod" });
    await user.selectOptions(form.getByLabelText("리소스 종류"), "/pods");
    await user.selectOptions(form.getByLabelText("네임스페이스"), "shop");
    await user.type(form.getByLabelText(/^이름/), "web");
    await user.click(form.getByLabelText("리소스 보기"));
    await user.click(form.getByLabelText("변경 이력 보기"));
    await user.click(form.getByRole("button", { name: "권한 2개 주기" }));
    expect(await form.findByRole("alert")).toHaveTextContent("권한이 없습니다");
    expect(form.getByText("이미 준 권한: 리소스 보기")).toBeInTheDocument();
    await user.click(form.getByRole("button", { name: "권한 주기" }));
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent.map((s) => (s.body as { permission: string }).permission)).toEqual(["resource.view", "resource.history", "resource.history"]);
  });

  it("최고 관리자는 거부된 시도까지 감사 기록을 본다", async () => {
    setup(ROOT, "/access?view=audit");
    expect(await screen.findByText("거부됨")).toBeInTheDocument();
    expect(screen.getByText("사용자 만들기")).toBeInTheDocument();
  });

  it("초대 링크의 값은 서버로 보내지지 않는 # 뒤에 둔다", async () => {
    const user = setup(ME, "/access?subject=user:dev");
    await user.click(await screen.findByRole("button", { name: "초대 링크 만들기" }));
    expect(await screen.findByLabelText("초대 링크")).toHaveValue(`${window.location.origin}/invite#tok`);
    expect(sent).toEqual([{ method: "POST", path: "/access/users/dev/invite", body: undefined }]);
    // 다른 대상을 고르면 링크가 남지 않는다. 엉뚱한 사람에게 보내면 안 된다.
    await user.click(screen.getByRole("button", { name: /^개발/ }));
    await user.click(screen.getByRole("button", { name: /^dev/ }));
    expect(await screen.findByRole("button", { name: "초대 링크 만들기" })).toBeInTheDocument();
    expect(screen.queryByLabelText("초대 링크")).toBeNull();
  });

  it("내 권한에는 관리 버튼이 없다", async () => {
    setup(ME, "/access?view=mine");
    expect(await screen.findByText("shop › pods › 모든 이름")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /거두기/ })).toBeNull();
  });
});
