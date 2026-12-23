import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { AccessDirectory, AccessMe, AccessPermission, AccessRole } from "../../api/types";
import { renderApp } from "../../test/utils";
import AccessPage from "./AccessPage";

const perm = (id: string, label: string, patch: Partial<AccessPermission> = {}): AccessPermission => ({ id, label, management: false, keyed: false, ready: true, resources: [], implies: [], ...patch });
const CATALOG = [
  perm("resource.view", "리소스 보기"),
  perm("resource.events", "이벤트 보기", { implies: ["resource.view"] }),
  perm("resource.history", "변경 이력 보기", { implies: ["resource.view"] }),
  perm("workload.restart", "재시작", { change: true, resources: ["apps/deployments"] }),
  perm("role.manage", "역할 만들기·고치기·지우기", { management: true }),
];
const ROOT: AccessMe = { id: "me", name: "root", root: true, catalog: CATALOG, grants: [] };
const ALL = { namespace: "{namespace}", group: "*", resource: "*", name: "*" };
const VIEWER: AccessRole = {
  id: "r1", unit: "top", name: "보기 전용", description: "모든 종류 보기", placeholder: true, assigned: 1, canManage: true,
  statements: [{ actions: ["resource.view", "resource.events"], resources: [ALL], delegable: false }],
};
const DIR: AccessDirectory = {
  units: [{ id: "top", parent: "", name: "전체", can: ["grant.create", "grant.revoke", "role.manage", "user.disable"] }],
  users: [{ id: "dev", unit: "top", name: "김개발", root: false, disabled: false, linked: true }],
  groups: [],
  members: [],
  grants: [
    { id: "g1", user: "dev", permission: "resource.view", scope: { ...ALL, namespace: "demo" }, delegable: false, assignment: "a1" },
    { id: "g2", user: "dev", permission: "resource.events", scope: { ...ALL, namespace: "demo" }, delegable: false, assignment: "a1" },
    { id: "g3", user: "dev", permission: "resource.history", scope: { namespace: "shop", group: "", resource: "pods", name: "*" }, delegable: false },
  ],
  roles: [VIEWER],
  assignments: [{ id: "a1", role: "r1", user: "dev", namespaces: ["demo"] }],
};

interface Sent { method: string; path: string; body: Record<string, unknown> }
let sent: Sent[] = [];

function setup(path: string) {
  sent = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input), "http://x").pathname.replace("/api/v1", "");
    if (init?.method) {
      const body = (init.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
      sent.push({ method: init.method, path: p, body });
      if (p === "/access/roles/check") {
        const statements = body.statements as { actions: string[]; resources: { namespace?: string }[] }[];
        const items = statements.flatMap((s) => s.resources.flatMap((r) => s.actions.map((permission) => ({ permission, scope: { ...r, namespace: r.namespace === "{namespace}" ? "~sample~" : r.namespace }, statement: 0, result: "ok" }))));
        return new Response(JSON.stringify({ items, ...(body.id ? { sync: { add: 1, remove: 0 } } : {}) }));
      }
      if (p === "/access/assignments" && body.dryRun) {
        const items = (body.namespaces as string[]).flatMap((ns) => ["resource.view", "resource.events"].map((permission) => ({ permission, scope: { ...ALL, namespace: ns }, statement: 0, result: "ok" })));
        return new Response(JSON.stringify({ items }));
      }
      return new Response(null, { status: 204 });
    }
    const routes: Record<string, unknown> = { "/access/me": ROOT, "/access/directory": DIR, "/access/requests": { ttlHours: 24, items: [] }, "/access/binder": {}, "/meta": { namespaces: ["", "demo", "shop"], kinds: [] }, "/access/users/dev/tokens": { items: [] } };
    return new Response(JSON.stringify(routes[p] ?? {}), { status: p in routes ? 200 : 404 });
  }));
  renderApp(
    <Routes>
      <Route path="/access" element={<AccessPage />} />
    </Routes>,
    path,
  );
  return userEvent.setup();
}

beforeEach(() => vi.stubGlobal("scrollTo", vi.fn()));
afterEach(() => vi.unstubAllGlobals());

describe("역할", () => {
  it("역할 탭: 항목과 받은 대상을 펼쳐 보고, 받은 대상이 있으면 지울 수 없다", async () => {
    const user = setup("/access?view=roles");
    await user.click(await screen.findByRole("button", { name: /보기 전용/ }));
    // 표: 역할 · 할 수 있는 것 · 받은 대상 · 네임스페이스
    const row = screen.getByRole("button", { name: /보기 전용/ }).closest("tr") as HTMLElement;
    expect(within(row).getByText("할당할 때")).toBeTruthy();
    expect(within(row).getByText("리소스 보기 · 이벤트 보기")).toBeTruthy();
    expect(screen.getByText("리소스 보기, 이벤트 보기")).toBeTruthy();
    expect(screen.getByText(/^할당할 때 정한 네임스페이스 › 모든 종류/)).toBeTruthy();
    expect(screen.getByText("김개발")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "보기 전용 지우기" })).toBeNull();
    expect(screen.getByText(/받은 대상이 있으면 지울 수 없습니다/)).toBeTruthy();
  });

  it("새 역할: 예시로 채우고, 확인한 뒤 만든다. 만료는 묻지 않는다", async () => {
    const user = setup("/access?view=roles");
    await user.click(await screen.findByRole("button", { name: "새 역할" }));
    const dialog = screen.getByRole("dialog", { name: "새 역할 만들기" });
    await user.click(within(dialog).getByRole("button", { name: /보기 전용/ }));
    expect(dialog.querySelector('input[type="datetime-local"]')).toBeNull(); // 만료는 할당이 정한다
    await user.click(within(dialog).getByRole("button", { name: "확인하기" }));
    expect(await within(dialog).findByText("항목 3개를 담습니다")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "역할 만들기" }));
    await waitFor(() => expect(sent.some((s) => s.method === "POST" && s.path === "/access/roles")).toBe(true));
    const made = sent.find((s) => s.path === "/access/roles")?.body;
    expect(made).toMatchObject({ unit: "top", name: "보기 전용", statements: [{ actions: ["resource.view", "resource.events", "resource.history"], resources: [{ namespace: "{namespace}", group: "*", resource: "*", name: "*" }] }] });
    expect(made).not.toHaveProperty("id");
  });

  it("고치면 받은 사람들에게 생길 변화를 보여 주고 PUT 으로 저장한다", async () => {
    const user = setup("/access?view=roles");
    await user.click(await screen.findByRole("button", { name: /보기 전용/ }));
    await user.click(screen.getByRole("button", { name: "고치기" }));
    const dialog = screen.getByRole("dialog", { name: "보기 전용 고치기" });
    await user.click(within(dialog).getByRole("button", { name: "확인하기" }));
    expect(await within(dialog).findByText(/받은 사람들에게 권한 1개가 생기고 0개가 사라집니다/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "역할 저장" }));
    await waitFor(() => expect(sent.some((s) => s.method === "PUT" && s.path === "/access/roles/r1")).toBe(true));
  });

  it("사람 상세: 역할로 받은 권한은 할당 아래에, 직접 받은 권한만 따로 보인다", async () => {
    const user = setup("/access?subject=user:dev");
    expect(await screen.findByText("역할 1개")).toBeTruthy();
    expect(screen.getByText("직접 받은 권한 1개")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /보기 전용.*demo/ }));
    expect(screen.getAllByText(/이벤트 보기/).length).toBeGreaterThan(0); // 펼치면 할당으로 생긴 권한
    await user.click(screen.getByRole("button", { name: "보기 전용 할당 거두기" }));
    await user.click(screen.getByRole("button", { name: /할당 거두기/ }));
    await waitFor(() => expect(sent.some((s) => s.method === "DELETE" && s.path === "/access/assignments/a1")).toBe(true));
  });

  it("역할 할당: 네임스페이스를 골라 확인한 뒤 할당한다", async () => {
    const user = setup("/access?subject=user:dev");
    await user.click(await screen.findByRole("button", { name: "역할 할당" }));
    const dialog = screen.getByRole("dialog", { name: "김개발에게 역할 할당" });
    await user.click(within(dialog).getByRole("button", { name: "확인하기" }));
    expect(within(dialog).getByRole("alert").textContent).toMatch(/네임스페이스를 정해야/);
    await user.type(within(dialog).getByRole("combobox", { name: "할당할 네임스페이스" }), "shop{Enter}");
    expect(within(dialog).getByRole("list", { name: "고른 네임스페이스" }).textContent).toContain("shop");
    await user.click(within(dialog).getByRole("button", { name: "확인하기" }));
    expect(await within(dialog).findByText("권한 2개가 이 할당으로 생깁니다")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "역할 할당" }));
    await waitFor(() => expect(sent.some((s) => s.method === "POST" && s.path === "/access/assignments" && !s.body.dryRun)).toBe(true));
    expect(sent.at(-1)?.body).toMatchObject({ user: "dev", role: "r1", namespaces: ["shop"] });
  });
});
