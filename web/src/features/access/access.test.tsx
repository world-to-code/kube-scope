import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AccessDirectory, AccessMe, AccessPermission, BinderStatus } from "../../api/types";
import { dependents, givable, grantScopeText, scopeText, unitRows } from "../../lib/access";
import { clusterScope, missing } from "../../lib/policy";
import { resetRefreshForTest } from "../../lib/refresh";
import { renderApp } from "../../test/utils";
import { Route, Routes } from "react-router";
import AuditPage from "../audit/AuditPage";
import AccessPage from "./AccessPage";

const perm = (id: string, label: string, patch: Partial<AccessPermission> = {}): AccessPermission => ({ id, label, management: false, keyed: false, ready: true, resources: [], implies: [], ...patch });
const CATALOG = [
  perm("resource.view", "리소스 보기"),
  perm("resource.history", "변경 이력 보기", { implies: ["resource.view"] }),
  perm("resource.events", "이벤트 보기", { implies: ["resource.view"] }),
  perm("resource.delete", "삭제", { ready: false }),
  perm("configmap.keys.view", "ConfigMap 키 이름 보기", { keyed: true, resources: ["/configmaps"], implies: ["resource.view"] }),
  perm("cluster.pods.logs", "쿠버네티스: Pod 로그 읽기", { cluster: true }),
  perm("cluster.yaml.get", "쿠버네티스: YAML 읽기", { cluster: true }),
  perm("user.create", "사용자 만들기", { management: true }),
  perm("channel.view", "채널 글 보기", { management: true, use: true, channel: true, alerts: true }),
  perm("channel.act", "챗봇 조치 승인", { management: true, use: true, channel: true, alerts: true, change: true, implies: ["channel.view"] }),
  perm("audit.view", "감사 기록 보기", { management: true, use: true }),
  perm("siem.alert.view", "보안 경보 보기", { management: true, use: true, top: true }),
  perm("node.shell", "긴급 노드 셸 (root)", { resources: ["/nodes"], implies: ["resource.view"], change: true, requestOnly: true, maxMinutes: 30 }),
];
const pods = { namespace: "shop", group: "", resource: "pods", name: "*" };
const ME: AccessMe = { id: "me", name: "lead", root: false, catalog: CATALOG, grants: [{ permission: "resource.history", scope: pods, delegable: true }, { permission: "user.create", scope: { ...pods, unit: "team" }, delegable: false }] };
const ROOT: AccessMe = { ...ME, root: true, grants: [] };
const DIR: AccessDirectory = {
  units: [
    { id: "part", parent: "team", name: "파트", can: ["grant.create", "grant.revoke", "user.disable", "user.invite", "group.member.add"] },
    { id: "team", parent: "", top: true, name: "팀", can: ["user.create"] },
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
let asked: string[] = [];
let preview = "ok";
let dir = DIR;
const BINDER: BinderStatus = { triedAt: "2026-12-02T00:00:10Z", okAt: "2026-12-02T00:00:10Z", stopped: false, problem: "", unrevoked: 0, applied: 288, failed: 0 };
let binder: BinderStatus | undefined = BINDER;

function setup(me: AccessMe, path = "/access") {
  sent = [];
  asked = [];
  const routes: Record<string, unknown> = {
    "/access/me": me,
    "/access/directory": dir,
    "/access/users/me/tokens": { items: [{ id: "t1", user: "me", name: "old-bot", createdAt: "2026-11-01T00:00:00Z", createdBy: "me", expiresAt: "2026-11-02T00:00:00Z" }] },
    "/access/users/dev/tokens": { items: [] },
    "/chat-links": { items: [{ id: "c1", provider: "slack", team: "T123", user: "U456", createdAt: "2026-12-13T00:00:00Z" }] },
    ...(binder ? { "/access/binder": binder } : {}),
    "/access/clusters": { items: [{ id: "default", local: true }, { id: "east", local: false, createdAt: "2026-12-01T00:00:00Z", createdBy: "root", lastSeen: "2026-12-02T00:00:00Z" }] },
    "/access/audit": {
      items: [
        { seq: 5, at: "2026-12-01T00:03:00Z", actorId: "me", actor: "lead", action: "pod.exec", target: "shop/web-1", outcome: "allowed", detail: { kind: "Pod", namespace: "shop", name: "web-1", session: "abc123", phase: "done" } },
        { seq: 4, at: "2026-12-01T00:00:30Z", actorId: "me", actor: "lead", action: "pod.exec", target: "shop/web-1", outcome: "allowed", detail: { kind: "Pod", namespace: "shop", name: "web-1", session: "abc123", phase: "started" } },
        { seq: 3, at: "2026-12-01T00:02:00Z", actorId: "me", actor: "lead", action: "pod.exec.flagged", target: "shop/web-1", outcome: "allowed",
          detail: { kind: "Pod", namespace: "shop", name: "web-1", container: "app", session: "abc123", level: "anomalous", score: 0.55, command: "kill -9 1",
            reasons: ["다른 프로세스에 시그널을 보냄 (kill) (kill)", "둘러보기 (ls)"] } },
        { seq: 2, at: "2026-12-01T00:01:00Z", actorId: "me", actor: "lead", action: "pod.exec.command", target: "shop/web-1", outcome: "allowed",
          detail: { kind: "Pod", namespace: "shop", name: "web-1", container: "app", session: "abc123", command: "ls -al /data", approx: true } },
        { seq: 1, at: "2026-12-01T00:00:00Z", actorId: "me", actor: "lead", action: "user.create", target: "dev", outcome: "denied", detail: {} },
        // 이름을 test 에서 tttt 로 바꾼 사용자: 예전 로그인 기록(login:u9)과 새 작업 기록이 같은 사람으로 이어진다
        { seq: -1, at: "2026-11-30T23:00:00Z", actorId: "login:u9", actor: "test", actorNow: "tttt", action: "login", target: "", outcome: "allowed", detail: {} },
        { seq: 0, at: "2026-11-30T23:30:00Z", actorId: "u9", actor: "tttt", actorLogin: "test", actorNow: "tttt", action: "configmap.value.view", target: "shop/conf", outcome: "allowed", detail: {} },
      ],
      next: 0,
    },
    "/access/requests": {
      ttlHours: 24,
      items: [
        { id: "r1", user: "dev", userName: "dev", permission: "resource.history", scope: pods, minutes: 60, reason: "장애 확인", status: "pending", createdAt: "2026-12-02T00:00:00Z", canDecide: true },
        { id: "r2", user: "me", userName: "lead", permission: "resource.view", scope: pods, minutes: 30, reason: "배포 확인", status: "pending", createdAt: "2026-12-02T00:00:00Z", canDecide: false },
      ],
    },
    "/graph": {
      at: "", truncated: false,
      nodes: [["d", "Deployment", "web-api"], ["rs", "ReplicaSet", "web-api-1"], ["p", "Pod", "web-api-1-x"], ["s", "Service", "web"], ["c", "ConfigMap", "web-config"]]
        .map(([uid, kind, name]) => ({ uid, kind, name, namespace: "shop", status: "Healthy", reason: "" })),
      edges: [{ source: "d", target: "rs", type: "owns" }, { source: "rs", target: "p", type: "owns" }, { source: "s", target: "p", type: "selects" }, { source: "p", target: "c", type: "uses" }],
    },
    "/channels": { items: [{ id: "c1", unit: "team", name: "shop 알림", description: "", routes: null, unread: 0, firing: 0, canManage: true, canAsk: true }] },
    "/catalog/objects": { items: ["web-api", "web-admin"].map((name) => ({ group: "apps", resource: "deployments", namespace: "shop", name, uid: name, createdAt: null, cells: {} })).concat([{ group: "", resource: "pods", namespace: "shop", name: "web-7d9f8c6b5-x2x4z", uid: "p", createdAt: null, cells: {} }]), nextCursor: null },
    "/meta": { namespaces: ["", "shop"], kinds: [] },
    "/catalog/kinds": {
      items: [["apps", "deployments", "Deployment", true], ["", "pods", "Pod", true], ["apps", "replicasets", "ReplicaSet", true], ["", "nodes", "Node", false], ["", "configmaps", "ConfigMap", true], ["", "services", "Service", true], ["", "secrets", "Secret", true]].map(([group, resource, kind, namespaced]) => ({
        group, resource, kind, namespaced, access: resource === "secrets" ? "excluded" : "allowed",
      })),
    },
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push(String(input));
    const p = new URL(String(input), "http://x").pathname.replace("/api/v1", "");
    if (init?.method) {
      sent.push({ method: init.method, path: p, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const body = sent.at(-1)?.body as { dryRun?: boolean; statements: { actions: string[]; resources: object[] }[] } | undefined;
      if (body?.dryRun) {
        const items = body.statements.flatMap((v, statement) =>
          v.resources.flatMap((r) => v.actions.map((permission) => ({ permission, scope: { namespace: "", group: "", name: "", ...r }, statement, result: preview }))),
        );
        return new Response(JSON.stringify({ items }));
      }
      if (p === "/access/clusters" && init.method === "POST") return new Response(JSON.stringify({ id: "west", key: "k".repeat(64) }));
      if (p.endsWith("/tokens") && init.method === "POST") return new Response(JSON.stringify({ token: "kst_secret", info: { id: "t2", user: "me", name: "agent", createdAt: "", createdBy: "me", expiresAt: "2027-03-01T00:00:00Z" } }));
      if (p.endsWith("/invite")) return new Response(JSON.stringify({ token: "tok", expires: "2026-12-02T00:00:00Z" }));
      if (p === "/access/check") {
        return new Response(JSON.stringify({ root: false, items: [
          { permission: "resource.view", allowed: true, via: [{ id: "g2", group: "devs", permission: "resource.view", scope: pods, delegable: false }], kubernetes: "applied" },
          { permission: "resource.history", allowed: false, via: [] },
        ] }));
      }
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify(routes[p] ?? {}), { status: p in routes ? 200 : 404 });
  }));
  // 감사 기록은 따로 된 화면(/audit)이다. 예전 주소(/access?view=audit)는 그리로 옮겨 간다.
  renderApp(
    <Routes>
      <Route path="/access" element={<AccessPage />} />
      <Route path="/audit" element={<AuditPage />} />
    </Routes>,
    path,
  );
  return userEvent.setup();
}

beforeEach(() => {
  preview = "ok";
  dir = DIR;
  binder = BINDER;
  vi.stubGlobal("scrollTo", vi.fn());
});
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
    expect(scopeText({ ...pods, name: "", owner: "apps/deployments/web" }, [])).toBe("shop › pods › deployments/web에서 만든 것");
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
    expect(screen.getByRole("button", { name: "dev 사용 중지 (차단)" })).toBeInTheDocument();
    // 사용 중지·강제 로그아웃·삭제는 더 보기 안에, 상세 맨 위에 할 수 있는 일 요약
    expect(screen.getByRole("button", { name: "dev 사용 중지 (차단)" }).closest("details")).not.toBeNull();
    expect(screen.getByRole("region", { name: "할 수 있는 일" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "dev 삭제" })).toBeNull();
    expect(screen.queryByRole("button", { name: "이름 바꾸기" })).toBeNull();
    expect(screen.queryByRole("button", { name: "파트 영역 관리" })).toBeNull();
    expect(screen.queryByRole("button", { name: "감사 기록" })).toBeNull();
    expect(screen.getByTestId("location")).toHaveTextContent("subject=user%3Adev");
  });

  it("사용자를 고른 영역에 만든다", async () => {
    const user = setup(ME);
    // 할 수 있는 것이 사용자 만들기 하나라 메뉴 없이 바로 연다
    const make = await screen.findByRole("button", { name: "팀에 사용자 만들기" });
    expect(screen.queryByRole("button", { name: "팀 영역 관리" })).toBeNull();
    await user.click(make);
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

  const choose = async (user: ReturnType<typeof userEvent.setup>, form: ReturnType<typeof within>, label: string, type: string, option: RegExp) => {
    await user.type(form.getByRole("combobox", { name: label }), type);
    await user.click(await within(form.getByRole("listbox", { name: `${label} 후보` })).findByRole("option", { name: option }));
  };
  const openForm = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: "권한 주기·고치기" }));
    return within(screen.getByRole("form", { name: "권한 주기" }));
  };
  interface Scope { namespace?: string; group?: string; resource?: string; name?: string; owner?: string; channel?: string; severity?: string; unit?: string }
  const statementsOf = (at: number) => (sent[at]?.body as { statements: { actions: string[]; resources: Scope[]; expires?: string }[] }).statements;
  const lines = (at: number) => statementsOf(at).map((st) => `${st.actions.join("+")}: ${st.resources.map((r) => [r.namespace, r.resource, r.owner ?? r.name].join("/")).join(" ")}`);

  it("이름으로 찾아 리소스 두 개만 고르고, 딸린 Pod 까지 한 번에 준다", async () => {
    const user = setup(ROOT, "/access?subject=user:dev");
    const form = await openForm(user);
    await user.type(form.getByRole("searchbox", { name: "리소스 이름 검색" }), "web");
    await waitFor(() => expect(asked.some((u) => u.includes("/catalog/objects") && u.includes("q=web") && u.includes("resource=deployments"))).toBe(true));
    const found = within(form.getByRole("list", { name: "찾은 리소스" }));
    await user.click(await found.findByRole("checkbox", { name: /web-api/ }));
    await user.click(found.getByRole("checkbox", { name: /web-admin/ }));
    expect(within(form.getByRole("region", { name: "고른 리소스" })).getAllByRole("listitem")).toHaveLength(2);
    // 고르지 않은 대상에는 쓸 수 없는 권한은 고를 수 없고, 까닭이 보인다
    expect(form.getByRole("checkbox", { name: /ConfigMap 키 이름 보기/ })).toBeDisabled();
    await user.click(form.getByRole("checkbox", { name: /변경 이력 보기/ }));
    const total = within(form.getByRole("region", { name: "줄 권한" }));
    expect(total.getByText("6개")).toBeInTheDocument();
    expect(total.getAllByText("딸린 ReplicaSet, Pod 포함")).toHaveLength(2);
    // 포함된 권한을 알려 준다
    expect(form.getByText("변경 이력 보기에 포함")).toBeInTheDocument();
    // 목록에서 워크로드 하나를 빼면 딸린 것도 함께 빠진다
    await user.click(total.getByRole("button", { name: "shop › Deployment web-admin 변경 이력 보기 빼기" }));
    await user.click(form.getByRole("button", { name: "권한 3개 주기" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]?.body).toMatchObject({ user: "dev", dryRun: true });
    expect(lines(1)).toEqual([
      "resource.history: shop/deployments/web-api shop/replicasets/apps/deployments/web-api shop/pods/apps/deployments/web-api",
    ]);
  });

  it("고른 워크로드와 연결된 Service 와 ConfigMap 을 한 번에 더한다", async () => {
    const user = setup(ROOT, "/access?subject=user:dev");
    const form = await openForm(user);
    await user.click(await form.findByRole("checkbox", { name: /web-api/ }));
    await user.click(await form.findByRole("button", { name: "Service web 더하기" }));
    await user.click(form.getByRole("button", { name: "ConfigMap web-config 더하기" }));
    expect(within(form.getByRole("region", { name: "고른 리소스" })).getAllByRole("listitem")).toHaveLength(3);
  });

  it("네임스페이스와 종류로 고르고, 이미 받은 권한은 빼고 준다", async () => {
    const user = setup(ROOT, "/access?subject=user:dev");
    const form = await openForm(user);
    await user.click(form.getByRole("radio", { name: "네임스페이스로 고르기" }));
    await user.click(await form.findByRole("checkbox", { name: "shop" }));
    await user.type(form.getByRole("searchbox", { name: "네임스페이스 검색" }), "team-*{Enter}");
    await user.click(form.getByRole("button", { name: "워크로드" }));
    await user.click(form.getByRole("button", { name: "보기만" }));
    const total = within(form.getByRole("region", { name: "줄 권한" }));
    // 2곳 × 3종류 × 3권한 가운데 dev 가 이미 받은 shop 의 Pod 보기는 뺀다
    expect(total.getByText("17개")).toBeInTheDocument();
    expect(total.getByText("이미 받은 권한 1개는 다시 주지 않습니다.")).toBeInTheDocument();
    await user.click(form.getByRole("button", { name: "권한 17개 주기" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(lines(1)).toEqual([
      "resource.events+resource.history+resource.view: shop/deployments/* shop/replicasets/* team-*/deployments/* team-*/replicasets/* team-*/pods/*",
      "resource.events+resource.history: shop/pods/*",
    ]);
  });

  it("받은 권한은 체크돼 있고, 풀면 확인한 뒤 거둔다", async () => {
    const user = setup(ROOT, "/access?subject=user:dev");
    const form = await openForm(user);
    await user.click(form.getByRole("button", { name: "권한 주기" }));
    expect(await form.findByRole("alert")).toHaveTextContent("줄 권한을 고르세요");
    await user.click(form.getByRole("radio", { name: "네임스페이스로 고르기" }));
    await user.click(await form.findByRole("checkbox", { name: "shop" }));
    await user.click(form.getByRole("checkbox", { name: /^Pod/ }));
    const view = form.getByRole("checkbox", { name: /리소스 보기/ });
    expect(view).toBeChecked();
    expect(form.getByText("받은 권한")).toBeInTheDocument();
    await user.click(view);
    expect(form.getByText("거둘 예정")).toBeInTheDocument();
    await user.click(form.getByRole("button", { name: "확인하기" }));
    expect(await form.findByText("이 권한 1개를 거둡니다")).toBeInTheDocument();
    expect(sent).toEqual([]);
    await user.click(form.getByRole("button", { name: "권한 1개 거두기" }));
    await waitFor(() => expect(sent).toEqual([{ method: "DELETE", path: "/access/grants/g1", body: undefined }]));
  });

  it("채널 하나의 알림을 좁혀 주고, 바꾸는 권한에는 기간을 받는다", async () => {
    const user = setup(ROOT, "/access?subject=user:dev");
    const form = await openForm(user);
    await user.click(form.getByRole("button", { name: "채널" }));
    await user.click(await form.findByRole("checkbox", { name: /shop 알림/ }));
    await user.click(form.getByRole("radio", { name: "일부 알림만" }));
    await user.click(await form.findByRole("checkbox", { name: "shop" }));
    await user.click(form.getByRole("button", { name: "critical" }));
    await user.click(form.getByRole("checkbox", { name: /채널 글 보기/ }));
    await user.click(form.getByRole("checkbox", { name: /챗봇 조치 승인/ }));
    expect(form.getAllByText("# shop 알림 › shop, critical 알림")).toHaveLength(1);
    await user.click(form.getByRole("button", { name: "권한 2개 주기" }));
    expect(await form.findByRole("alert")).toHaveTextContent("기간을 정해야 합니다");
    expect(sent).toEqual([]);
    await user.click(form.getByRole("button", { name: "하루" }));
    await user.click(form.getByRole("checkbox", { name: "보기 권한은 기간 없이" }));
    await user.click(form.getByRole("button", { name: "권한 2개 주기" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    const scope = { channel: "c1", namespace: "shop", severity: "critical" };
    expect(statementsOf(1).map((st) => [st.actions, st.resources, st.expires !== undefined])).toEqual([
      [["channel.view"], [scope], false],
      [["channel.act"], [scope], true],
    ]);
  });

  it("보안 관제와 감사 기록은 관리 영역으로 주고, 줄 수 없으면 까닭을 보인다", async () => {
    preview = "forbidden";
    const user = setup(ROOT, "/access?subject=user:dev");
    const form = await openForm(user);
    // 분류를 옮기지 않고 이름으로 찾아 고를 수 있다
    await user.type(form.getByRole("searchbox", { name: "권한 검색" }), "siem");
    await user.click(form.getByRole("checkbox", { name: /보안 경보 보기/ }));
    await user.clear(form.getByRole("searchbox", { name: "권한 검색" }));
    await user.click(form.getByRole("button", { name: "감사 기록" }));
    await user.click(form.getByRole("checkbox", { name: /감사 기록 보기/ }));
    await user.click(form.getByRole("button", { name: "권한 2개 주기" }));
    expect(await form.findByText("줄 수 없는 권한이 있어 아무것도 바꾸지 않습니다")).toBeInTheDocument();
    expect(form.getAllByText("줄 권한이 없음")).toHaveLength(2);
    expect(statementsOf(0).flatMap((st) => st.resources)).toEqual([{ unit: "team" }, { unit: "part" }]);
    expect(sent).toHaveLength(1);
  });

  it("화면에서 고른 것을 YAML 로 고쳐서 줄 수 있고, 고친 글은 화면에 다녀와도 남는다", async () => {
    const user = setup(ROOT, "/access?subject=user:dev");
    const form = await openForm(user);
    await user.click(await form.findByRole("checkbox", { name: /web-api/ }));
    await user.click(form.getByRole("checkbox", { name: /이벤트 보기/ }));
    await user.click(form.getByRole("button", { name: "JSON" }));
    // 편집기를 받는 동안은 읽기만 하는 칸이 먼저 보인다
    await waitFor(() => expect(form.getByLabelText("정책 JSON")).not.toHaveAttribute("readonly"), { timeout: 4000 });
    const box = form.getByLabelText("정책 JSON");
    expect((box as HTMLTextAreaElement).value).toContain('"name": "web-api"');
    fireEvent.change(box, { target: { value: JSON.stringify({ statements: [{ actions: ["resource.view"], resources: [{ namespace: "a", resource: "pods", name: "x" }] }] }) } });
    await user.click(form.getByRole("button", { name: "화면" }));
    expect(form.getByText(/JSON에서 고친 글은/)).toBeInTheDocument();
    await user.click(form.getByRole("button", { name: "JSON" }));
    await user.click(form.getByRole("button", { name: "확인하기" }));
    expect(await form.findByText("이 권한 1개를 줍니다")).toBeInTheDocument();
    await user.click(form.getByRole("button", { name: "권한 1개 주기" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(statementsOf(1)[0]?.resources).toEqual([{ namespace: "a", resource: "pods", name: "x" }]);
  });

  it("접속 중인지 보이고, 강제 로그아웃은 한 번 더 눌러야 한다", async () => {
    dir = { ...DIR, users: DIR.users.map((u) => ({ ...u, sessions: 2, seenAt: new Date().toISOString() })) };
    const user = setup(ME, "/access?subject=user:dev");
    expect(await screen.findByText(/접속 중 · 세션 2개/)).toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: "접속 중" }).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "dev 강제 로그아웃" }));
    expect(sent).toEqual([]);
    await user.click(screen.getByRole("button", { name: "강제 로그아웃" }));
    await waitFor(() => expect(sent).toEqual([{ method: "DELETE", path: "/access/users/dev/sessions", body: undefined }]));
  });

  it("할 수 있는 일을 실행하지 않고 확인하고, 근거와 쿠버네티스 권한을 보여 준다", async () => {
    const user = setup(ME, "/access?subject=user:dev&part=check");
    const form = within(await screen.findByRole("form", { name: "할 수 있는 일 확인" }));
    expect(form.getByRole("button", { name: "확인" })).toBeDisabled();
    await user.type(form.getByRole("combobox", { name: "확인할 네임스페이스" }), "sh");
    await user.click(await within(form.getByRole("listbox", { name: "확인할 네임스페이스 후보" })).findByRole("option", { name: /shop/ }));
    await user.type(form.getByLabelText("이름 (비우면 전부)"), "web-1");
    await user.click(form.getByRole("button", { name: "확인" }));
    const result = within(await screen.findByLabelText("확인 결과"));
    expect(result.getByText("할 수 있음 1")).toBeInTheDocument();
    expect(result.getByText(/근거: 리소스 보기 · shop › pods › 모든 이름 · 그룹으로 받음/)).toBeInTheDocument();
    expect(result.getByText("쿠버네티스 권한도 연결됨")).toBeInTheDocument();
    expect(result.getByText("변경 이력 보기")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", path: "/access/check", body: { user: "dev", scope: { namespace: "shop", group: "", resource: "pods", name: "web-1" } } }]);
  });

  it("권한 요청: 결정할 요청 수를 탭에 보이고, 메모와 함께 승인한다", async () => {
    const user = setup(ME, "/access?view=requests");
    expect(await screen.findByRole("button", { name: "권한 요청 (1)" })).toBeInTheDocument();
    const decide = within(await screen.findByRole("region", { name: "결정할 요청" }));
    expect(decide.getByText("dev: 변경 이력 보기")).toBeInTheDocument();
    expect(decide.getByText("장애 확인")).toBeInTheDocument();
    await user.type(decide.getByLabelText("dev의 요청에 남길 메모"), "30분 안에");
    await user.click(decide.getByRole("button", { name: "승인 (1시간)" }));
    await waitFor(() => expect(sent).toEqual([{ method: "POST", path: "/access/requests/r1/approve", body: { note: "30분 안에" } }]));
    await user.click(screen.getByRole("button", { name: /^내 요청/ }));
    const mine = within(screen.getByRole("region", { name: "내 요청" }));
    await user.click(mine.getByRole("button", { name: "요청 거두기" }));
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: "DELETE", path: "/access/requests/r2", body: undefined }));
  });

  it("권한 요청: 대상, 권한, 기간, 이유를 정해 요청한다", async () => {
    const user = setup(ME, "/access?view=requests");
    await user.click(await screen.findByRole("button", { name: "권한 요청하기" }));
    const form = within(await screen.findByRole("form", { name: "권한 요청하기" }));
    expect(form.getByRole("button", { name: "요청하기" })).toBeDisabled();
    await choose(user, form, "요청할 대상 리소스 종류", "po", /^Pod/);
    await user.click(form.getByRole("radio", { name: "전부" }));
    await choose(user, form, "요청할 대상 네임스페이스", "sh", /shop/);
    const action = form.getByLabelText("요청할 권한");
    expect(within(action).queryByRole("option", { name: "사용자 만들기" })).toBeNull(); // 관리 권한은 요청하지 않는다
    expect(within(action).queryByRole("option", { name: "ConfigMap 키 이름 보기" })).toBeNull(); // Pod 에 쓸 수 없다
    await user.selectOptions(action, "변경 이력 보기");
    await user.click(within(form.getByRole("group", { name: "쓸 시간" })).getByRole("button", { name: "2시간" }));
    await user.type(form.getByLabelText("이유 (승인하는 사람이 봅니다)"), "  장애 확인 ");
    await user.click(form.getByRole("button", { name: "요청하기" }));
    expect(await form.findByRole("status")).toHaveTextContent("요청했습니다");
    expect(sent).toEqual([{ method: "POST", path: "/access/requests", body: { permission: "resource.history", scope: { namespace: "shop", group: "", resource: "pods", name: "*" }, minutes: 120, reason: "장애 확인" } }]);
  });

  it("권한 요청: 긴급 노드 셸은 네임스페이스 없이 30분까지만 요청한다", async () => {
    const user = setup(ME, "/access?view=requests");
    await user.click(await screen.findByRole("button", { name: "권한 요청하기" }));
    const form = within(await screen.findByRole("form", { name: "권한 요청하기" }));
    await choose(user, form, "요청할 대상 리소스 종류", "no", /^Node/);
    await user.click(form.getByRole("radio", { name: "전부" }));
    await user.selectOptions(form.getByLabelText("요청할 권한"), "긴급 노드 셸 (root)");
    expect(within(form.getByRole("group", { name: "쓸 시간" })).getAllByRole("button").map((o) => o.textContent)).toEqual(["15분", "30분"]);
    await user.type(form.getByLabelText("이유 (승인하는 사람이 봅니다)"), "디스크가 찼다");
    await user.click(form.getByRole("button", { name: "요청하기" }));
    expect(await form.findByRole("status")).toHaveTextContent("요청했습니다");
    expect(sent).toEqual([{ method: "POST", path: "/access/requests", body: { permission: "node.shell", scope: { namespace: "", group: "", resource: "nodes", name: "*" }, minutes: 30, reason: "디스크가 찼다" } }]);
  });

  it("최고 관리자는 요청할 것이 없고, 결정할 요청만 본다", async () => {
    setup(ROOT, "/access?view=requests");
    await screen.findByRole("region", { name: "결정할 요청" });
    expect(screen.queryByRole("form", { name: "권한 요청하기" })).toBeNull();
    expect(screen.queryByRole("button", { name: "권한 요청하기" })).toBeNull();
    expect(screen.queryByRole("region", { name: "내 요청" })).toBeNull();
  });

  it("세션이 없으면 강제 로그아웃 단추가 없다", async () => {
    setup(ME, "/access?subject=user:dev");
    expect(await screen.findByText("로그인한 세션 없음")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "dev 강제 로그아웃" })).toBeNull();
  });

  it("글로 확인한 뒤 고치면 다시 확인해야 하고, 하나라도 줄 수 없으면 주기 버튼이 없다", async () => {
    const user = setup(ROOT, "/access?subject=group:devs");
    const form = await openForm(user);
    await user.click(form.getByRole("button", { name: "JSON" }));
    // 편집기를 받는 동안은 읽기만 하는 칸이 먼저 보인다
    await waitFor(() => expect(form.getByLabelText("정책 JSON")).not.toHaveAttribute("readonly"), { timeout: 4000 });
    const box = form.getByLabelText("정책 JSON");
    const write = (...actions: string[]) => fireEvent.change(box, { target: { value: JSON.stringify({ statements: [{ actions, resources: [{ namespace: "", resource: "nodes", name: "node-*" }] }] }) } });
    write("resource.view");
    await user.click(form.getByRole("button", { name: "확인하기" }));
    expect(await form.findByRole("button", { name: "권한 1개 주기" })).toBeInTheDocument();
    expect(sent[0]?.body).toMatchObject({ group: "devs", statements: [{ resources: [{ namespace: "", resource: "nodes", name: "node-*" }] }] });
    write("resource.view", "resource.history");
    expect(form.queryByRole("button", { name: /개 주기/ })).toBeNull();
    preview = "forbidden";
    await user.click(form.getByRole("button", { name: "확인하기" }));
    expect(await form.findByText(/아무것도 바꾸지 않습니다/)).toBeInTheDocument();
    expect(form.getAllByText("줄 권한이 없음")).toHaveLength(2);
    expect(form.queryByRole("button", { name: /개 주기/ })).toBeNull();
  });

  it("종류나 네임스페이스를 고르기 전에는 넓게 주지 않는다", async () => {
    const user = setup(ROOT, "/access?subject=user:dev");
    const form = await openForm(user);
    await user.click(form.getByRole("radio", { name: "네임스페이스로 고르기" }));
    await user.click(form.getByRole("checkbox", { name: /리소스 보기/ }));
    await user.click(form.getByRole("button", { name: "모든 종류" }));
    await user.click(form.getByRole("button", { name: "권한 주기" }));
    expect(await form.findByRole("alert")).toHaveTextContent("리소스에서 대상을 고르세요");
    await user.click(form.getByRole("checkbox", { name: /모든 네임스페이스/ }));
    expect(form.getByText("모든 네임스페이스 › 모든 종류")).toBeInTheDocument();
    await user.click(form.getByRole("button", { name: "모든 종류" }));
    await user.click(form.getByRole("button", { name: "권한 주기" }));
    expect(await form.findByRole("alert")).toHaveTextContent("리소스 종류를 고르세요");
    expect(sent).toEqual([]);
  });

  it("다시 뜨면 바뀌는 Pod 이름을 고르면 알린다", async () => {
    const user = setup(ROOT, "/access?subject=user:dev");
    const form = await openForm(user);
    await user.click(await form.findByRole("checkbox", { name: /web-7d9f8c6b5-x2x4z/ }));
    expect(form.getByRole("note")).toHaveTextContent("이름이 바뀌어 권한이 끊깁니다");
  });

  it("예시와 YAML, JSON 이 같은 정책을 보여 주고, 읽을 수 없는 글은 버리지 않는다", async () => {
    const user = setup(ROOT, "/access?subject=user:dev");
    const form = await openForm(user);
    await user.click(form.getByRole("button", { name: "YAML" }));
    const yaml = await form.findByLabelText<HTMLTextAreaElement>("정책 YAML");
    await user.click(form.getByText("예시로 시작하기"));
    await user.click(form.getByRole("button", { name: /^네임스페이스 하나 전체/ }));
    await waitFor(() => expect(yaml.value).toContain("namespace: my-namespace"));
    const good = yaml.value;
    fireEvent.change(yaml, { target: { value: "statements:\n  - resources:\n      - name: *\n" } });
    await user.click(form.getByRole("button", { name: "JSON" }));
    expect(await form.findByRole("alert")).toHaveTextContent("따옴표로 묶어야 합니다");
    expect(form.getByLabelText("정책 YAML")).toHaveValue("statements:\n  - resources:\n      - name: *\n");
    fireEvent.change(yaml, { target: { value: good.replace("my-namespace", "shop") } });
    await user.click(form.getByRole("button", { name: "JSON" }));
    const json = await form.findByLabelText<HTMLTextAreaElement>("정책 JSON");
    expect(JSON.parse(json.value)).toEqual({ statements: [{ actions: ["resource.history", "resource.events"], resources: [{ namespace: "shop", group: "*", resource: "*", name: "*" }] }] });
  });

  const dragTo = (name: string, group: string) => {
    const dataTransfer = { setData: vi.fn(), effectAllowed: "", dropEffect: "" };
    const zone = screen.getByRole("button", { name: `${group} 구성원 접기` }).closest("li");
    if (!zone) throw new Error("그룹이 없다");
    fireEvent.dragStart(screen.getByRole("button", { name: new RegExp(`^${name}`) }), { dataTransfer });
    const allowed = !fireEvent.dragOver(zone, { dataTransfer });
    fireEvent.drop(zone, { dataTransfer });
    return allowed;
  };

  it("사람을 그룹에 끌어다 놓으면 확인한 뒤에 넣는다", async () => {
    const user = setup(ME);
    expect(await screen.findByRole("list", { name: "파트 영역에서 그룹에 없는 사람" })).toHaveTextContent("dev");
    expect(dragTo("dev", "개발")).toBe(true);
    expect(sent).toEqual([]);
    const ask = within(screen.getByRole("group", { name: "그룹에 넣기 확인" }));
    expect(ask.getByText(/볼 수 있는 권한 1개/)).toBeInTheDocument();
    expect(ask.queryByRole("button", { name: "옮기기" })).toBeNull();
    await user.click(ask.getByRole("button", { name: "넣기" }));
    await waitFor(() => expect(sent).toEqual([{ method: "POST", path: "/access/members", body: { group: "devs", user: "dev" } }]));
    await waitFor(() => expect(screen.queryByRole("group", { name: "그룹에 넣기 확인" })).toBeNull());
  });

  it("그룹 안의 사람은 그룹 아래에 나오고, 다른 그룹에 놓으면 옮기거나 함께 넣을 수 있다", async () => {
    const full = ["group.member.add", "group.member.remove"];
    dir = { ...DIR, units: [{ id: "part", parent: "", name: "파트", can: full }], groups: [...DIR.groups, { id: "ops", unit: "part", name: "운영" }], members: [{ group: "devs", user: "dev" }] };
    const user = setup(ME);
    expect(await screen.findByRole("list", { name: "개발 구성원" })).toHaveTextContent("dev");
    expect(screen.queryByText("그룹에 없는 사람")).toBeNull();
    expect(dragTo("dev", "개발")).toBe(false); // 이미 있는 그룹
    expect(dragTo("dev", "운영")).toBe(true);
    const ask = within(screen.getByRole("group", { name: "그룹에 넣기 확인" }));
    expect(ask.getByRole("button", { name: "두 그룹에 모두 넣기" })).toBeInTheDocument();
    await user.click(ask.getByRole("button", { name: "옮기기" }));
    await waitFor(() => expect(sent).toEqual([{ method: "POST", path: "/access/members/move", body: { user: "dev", from: "devs", to: "ops" } }]));
    await user.type(screen.getByRole("searchbox"), "운영");
    expect(screen.queryByRole("button", { name: /^개발그룹/ })).toBeNull();
  });

  it("끌지 않고도 그룹에서 사람을 찾아 넣고, 사람에서 그룹을 옮긴다", async () => {
    const user = setup(ME, "/access?subject=group:devs&part=members");
    const pick = await screen.findByRole("combobox", { name: "추가할 사용자" });
    await user.type(pick, "de{ArrowDown}{Enter}");
    expect(sent).toEqual([]); // 고르는 Enter 로 바로 넣지 않는다
    await user.click(screen.getByRole("button", { name: "추가" }));
    await waitFor(() => expect(sent).toEqual([{ method: "POST", path: "/access/members", body: { group: "devs", user: "dev" } }]));
  });

  it("터미널 세션을 이상으로 판단한 기록이 이유와 함께 보인다", async () => {
    const user = setup(ROOT, "/access?view=audit");
    expect(await screen.findByText("터미널 이상 판단")).toBeInTheDocument();
    expect(screen.getByText("kill -9 1")).toBeInTheDocument();
    expect(screen.getByText("이상")).toBeInTheDocument();
    await user.click(screen.getByText("터미널 이상 판단"));
    expect(await screen.findByText("이상 (점수 0.55)")).toBeInTheDocument();
    expect(screen.getByText("다른 프로세스에 시그널을 보냄 (kill) (kill)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "이 터미널의 열고 닫음과 명령 모두 보기" })).toBeInTheDocument();
  });

  it("터미널에서 입력한 명령이 감사 기록에 보인다", async () => {
    setup(ROOT, "/access?view=audit");
    // 시작 → 명령(들여 씀) → 종료가 이름과 배지로 갈린다
    expect(await screen.findByText("└ 명령")).toBeInTheDocument();
    expect(screen.getByText("ls -al /data")).toBeInTheDocument();
    expect(screen.getByText("▶ 터미널 시작")).toBeInTheDocument();
    expect(screen.getByText("■ 터미널 종료")).toBeInTheDocument();
    expect(screen.getByText("시작")).toBeInTheDocument();
    expect(screen.getByText("종료")).toBeInTheDocument();
  });

  it("최고 관리자: 클러스터를 등록하면 키를 한 번 보여 주고, 지울 수 있다", async () => {
    const user = setup(ROOT, "/access?view=clusters");
    expect(await screen.findByText("east")).toBeInTheDocument();
    expect(screen.getByText(/이 KubeScope 가 설치된 클러스터/)).toBeInTheDocument();
    const name = screen.getByPlaceholderText("예: prod-east");
    await user.type(name, "West");
    expect(screen.getByRole("button", { name: "등록하고 키 받기" })).toBeDisabled();
    await user.clear(name);
    await user.type(name, "west");
    await user.click(screen.getByRole("button", { name: "등록하고 키 받기" }));
    expect(await screen.findByText("k".repeat(64))).toBeInTheDocument();
    expect(sent.at(-1)).toMatchObject({ method: "POST", path: "/access/clusters", body: { id: "west" } });
    expect(screen.getByText(/--set clusterId=west/)).toBeInTheDocument();
    expect(screen.getByText(/--set clusterId=west/).textContent).not.toContain("k".repeat(64)); // 키는 명령줄에 넣지 않는다
    await user.click(screen.getByRole("button", { name: "east 지우기" }));
    await user.click(screen.getByRole("button", { name: "지우기" }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ method: "DELETE", path: "/access/clusters/east" }));
  });

  it("내 권한에서 API 토큰을 만들면 한 번만 보이고, 지울 수 있다", async () => {
    const user = setup(ME, "/access?view=mine");
    expect(await screen.findByRole("heading", { name: "API 토큰 1개" })).toBeInTheDocument();
    expect(screen.getByText("만료됨")).toBeInTheDocument();
    await user.type(screen.getByLabelText("쓰는 곳"), "agent");
    await user.selectOptions(screen.getByLabelText("유효 기간"), "30");
    await user.click(screen.getByRole("button", { name: "토큰 만들기" }));
    await waitFor(() => expect(sent).toContainEqual({ method: "POST", path: "/access/users/me/tokens", body: { name: "agent", days: 30 } }));
    expect(await screen.findByText("kst_secret")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "토큰을 옮겨 두었습니다" }));
    expect(screen.queryByText("kst_secret")).toBeNull();
    await user.click(screen.getByRole("button", { name: "토큰 old-bot 지우기" }));
    await user.click(screen.getByRole("button", { name: "지우기" }));
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: "DELETE", path: "/access/tokens/t1", body: undefined }));
  });

  it("내 권한에서 이어진 대화 도구 계정을 보고 끊는다", async () => {
    const user = setup(ME, "/access?view=mine");
    expect(await screen.findByRole("heading", { name: "대화 도구 계정 1개" })).toBeInTheDocument();
    expect(screen.getByText("Slack 사용자 U456 (T123)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Slack 사용자 U456 (T123) 연결 끊기" }));
    await user.click(screen.getByRole("button", { name: "연결 끊기" }));
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: "DELETE", path: "/chat-links/c1", body: undefined }));
  });

  it("관리자는 다른 사람의 토큰을 지울 수 있지만 만들지는 못한다 (그 사람의 권한을 얻게 된다)", async () => {
    setup(ME, "/access?subject=user:dev&part=login");
    expect(await screen.findByRole("heading", { name: "API 토큰 0개" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "토큰 만들기" })).toBeNull();
  });

  it("최고 관리자가 아니면 연결 보기(클러스터·저장소)가 없다: 주소로 들어와도 권한 화면이다", async () => {
    setup(ME, "/access?view=clusters");
    await screen.findByRole("button", { name: "내 권한" });
    expect(screen.queryByRole("button", { name: "클러스터" })).toBeNull();
  });

  it("최고 관리자의 연결 보기에는 저장소와 클러스터만 있고, 권한 탭과 섞이지 않는다", async () => {
    setup(ROOT, "/access?view=clusters");
    expect(await screen.findByRole("button", { name: "클러스터" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "저장소 (GitHub)" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "내 권한" })).toBeNull();
  });

  it("감사 기록을 한 사람이나 한 터미널로 좁히고, 조건을 지울 수 있다", async () => {
    const user = setup(ROOT, "/access?view=audit");
    await user.click(await screen.findByText("ls -al /data"));
    await user.click(screen.getByRole("button", { name: "이 터미널의 열고 닫음과 명령 모두 보기" }));
    await waitFor(() => expect(asked.some((a) => a.includes("/access/audit") && a.includes("session=abc123"))).toBe(true));
    expect(within(screen.getByLabelText("좁힌 조건")).getByText(/터미널: abc123/)).toBeInTheDocument();
    // 한 터미널로 좁히면 맨 위에 세션 카드: 어디서, 얼마나, 명령 수
    const card = within(screen.getByRole("region", { name: "터미널 세션" }));
    expect(card.getByText("터미널 세션")).toBeInTheDocument();
    expect(card.getByText("shop / web-1")).toBeInTheDocument();
    expect(card.getByText("길이").nextSibling).toHaveTextContent(/2분/);
    expect(card.getByText("명령").nextSibling).toHaveTextContent("1");
    await user.click(screen.getByRole("button", { name: "lead이(가) 한 일만 보기" }));
    await waitFor(() => expect(asked.some((a) => a.includes("actor=me") && a.includes("session=abc123"))).toBe(true));
    await user.click(screen.getByRole("button", { name: "터미널 조건 지우기" }));
    await user.click(screen.getByRole("button", { name: "사람 조건 지우기" }));
    expect(screen.queryByLabelText("좁힌 조건")).toBeNull();
  });

  it("감사 기록의 사람은 그때 이름과 로그인 아이디로, 이름이 바뀌었으면 지금 이름도 보이고 한 사람으로 좁혀진다", async () => {
    const user = setup(ROOT, "/access?view=audit");
    const old = await screen.findByRole("button", { name: /test \(지금 tttt\).*로그인/ });
    expect(screen.getByRole("button", { name: /tttt · test/ })).toBeInTheDocument();
    await user.click(old);
    const who = screen.getByRole("heading", { name: "사용자" }).closest("section") as HTMLElement;
    expect(within(who).getByText("그때 이름").nextSibling).toHaveTextContent("test");
    expect(within(who).getByText("지금 이름").nextSibling).toHaveTextContent("tttt");
    expect(within(who).getByText("로그인 계정 (예전 기록, 같은 사용자)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "tttt이(가) 한 일만 보기" }));
    await waitFor(() => expect(asked.some((a) => a.includes("/access/audit") && a.includes("actor=u9"))).toBe(true));
  });

  it("최고 관리자는 사용자 화면에서 그 사람의 감사 기록으로 간다", async () => {
    setup(ROOT, "/access?subject=user:dev");
    expect(await screen.findByRole("link", { name: "감사 기록 보기" })).toHaveAttribute("href", "/audit?kind=all&actor=dev");
  });

  it("최고 관리자는 거부된 시도까지 감사 기록을 본다", async () => {
    const user = setup(ROOT, "/access?view=audit");
    const row = await screen.findByRole("button", { name: /lead.*사용자 만들기.*dev.*거부됨/ });
    expect(screen.queryByRole("heading", { name: "접속 방법" })).toBeNull();
    await user.click(row);
    expect(row).toHaveAttribute("aria-expanded", "true");
    for (const title of ["사용자", "작업과 시각", "대상", "접속 방법"]) expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("결과"), "denied");
    await waitFor(() => expect(asked.some((u) => u.includes("outcome=denied"))).toBe(true));
  });

  it("초대 링크의 값은 서버로 보내지지 않는 # 뒤에 둔다", async () => {
    const user = setup(ME, "/access?subject=user:dev&part=login");
    await user.click(await screen.findByRole("button", { name: "초대 링크 만들기" }));
    expect(await screen.findByLabelText("초대 링크")).toHaveValue(`${window.location.origin}/invite#tok`);
    expect(sent).toEqual([{ method: "POST", path: "/access/users/dev/invite", body: undefined }]);
    // 다른 대상을 고르면 링크가 남지 않는다. 엉뚱한 사람에게 보내면 안 된다.
    await user.click(screen.getByRole("button", { name: /^개발\s*그룹/ }));
    await user.click(screen.getByRole("button", { name: /^dev/ }));
    expect(await screen.findByRole("button", { name: "초대 링크 만들기" })).toBeInTheDocument();
    expect(screen.queryByLabelText("초대 링크")).toBeNull();
  });

  it("내 권한에는 관리 버튼이 없다", async () => {
    setup(ME, "/access?view=mine");
    // 네임스페이스로 묶어서 보인다.
    const shop = within(await screen.findByRole("region", { name: "shop" }));
    expect(shop.getByText("pods › 모든 이름")).toBeInTheDocument();
    expect(shop.getByText("변경 이력 보기")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /거두기/ })).toBeNull();
  });

  it("쿠버네티스 권한이 실제로 적용됐는지 보여 준다", async () => {
    const scope = clusterScope("shop");
    dir = { ...DIR, grants: [
      { id: "c1", user: "dev", permission: "cluster.pods.logs", scope, delegable: false, cluster: "applied" },
      { id: "c2", user: "dev", permission: "cluster.yaml.get", scope, delegable: false, cluster: "denied" },
    ] };
    const user = setup(ROOT, "/access?subject=user:dev");
    // 묶어 보기에서는 실패한 것만 표시하고, 하나씩 보기에서 자세히 본다.
    expect(await screen.findByLabelText("쿠버네티스 권한 연결 실패")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "하나씩 보기" }));
    expect(await screen.findByText("쿠버네티스 권한(RBAC)도 적용됨")).toBeInTheDocument();
    expect(screen.getByText(/정책이나 권한이 거부함/)).toBeInTheDocument();
    expect(screen.getAllByText("shop 네임스페이스 전체")).toHaveLength(2);
  });

  it.each<[string, Partial<BinderStatus> | null, RegExp]>([
    ["정상", {}, /권한 관리기 정상.*288개 적용됨.*마지막 성공/],
    ["기록 없음", { triedAt: null, okAt: null }, /기록이 아직 없습니다/],
    ["멈춤", { stopped: true }, /2분 넘게.*남아 있을 수 있습니다.*마지막 성공/],
    ["멈추기 전에도 실패", { stopped: true, problem: "revoke", unrevoked: 1 }, /2분 넘게/],
    ["거두지 못함", { problem: "revoke", unrevoked: 2 }, /거둔 권한 2개가 클러스터에 남아 있습니다/],
    ["클러스터를 읽지 못함", { problem: "read" }, /클러스터를 읽지 못합니다/],
    ["DB 오류", { problem: "db", okAt: null }, /DB를 읽거나 쓰지 못합니다/],
    ["적용하지 못한 권한", { failed: 3 }, /적용하지 못한 권한이 3개/],
    ["상태를 읽지 못함", null, /상태를 확인하지 못했습니다/],
  ])("최고 관리자에게 관리기의 상태를 보여 준다: %s", async (name, patch, text) => {
    binder = patch ? { ...BINDER, ...patch } : undefined;
    setup({ ...ROOT, live: true });
    const box = await screen.findByRole("status", { name: "권한 관리기" });
    expect(box.textContent).toMatch(text);
    if (name !== "정상") expect(box).not.toHaveTextContent("권한 관리기 정상");
  });

  it("관리기의 상태는 최고 관리자가 아니면 묻지 않고, 실시간 기능을 쓰지 않고 기록도 없으면 보여 주지 않는다", async () => {
    setup(ME);
    await screen.findByRole("button", { name: "내 권한" });
    expect(asked.some((u) => u.includes("/access/binder"))).toBe(false);
    document.body.innerHTML = "";
    binder = { ...BINDER, triedAt: null, okAt: null };
    setup({ ...ROOT, live: false });
    await waitFor(() => expect(asked.some((u) => u.includes("/access/binder"))).toBe(true));
    await screen.findByRole("button", { name: /^권한 요청/ });
    expect(screen.queryByRole("status", { name: "권한 관리기" })).toBeNull();
  });

  it("관리기의 상태를 다시 읽지 못하면 전의 정상 상태를 보여 주지 않는다", async () => {
    localStorage.setItem("kubescope.refresh", "5s");
    resetRefreshForTest();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      setup({ ...ROOT, live: true });
      expect(await screen.findByText("권한 관리기 정상")).toBeInTheDocument();
      const ok = globalThis.fetch;
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input).includes("/access/binder") ? new Response("{}", { status: 503 }) : ok(input, init)));
      await vi.advanceTimersByTimeAsync(5_500);
      expect(await screen.findByText(/상태를 확인하지 못했습니다/)).toBeInTheDocument();
      expect(screen.queryByText("권한 관리기 정상")).toBeNull();
    } finally {
      vi.useRealTimers();
      localStorage.removeItem("kubescope.refresh");
      resetRefreshForTest();
    }
  });

  it("관리기가 나중에 적용한 것도 저절로 보이고, 잠깐 실패해도 쓰던 내용을 지우지 않고, 볼 수 없게 되면 지운다", async () => {
    localStorage.setItem("kubescope.refresh", "5s");
    resetRefreshForTest();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const grant = (cluster: "pending" | "applied") => ({ ...DIR, grants: [{ id: "c1", user: "dev", permission: "cluster.pods.logs", scope: clusterScope("shop"), delegable: false, cluster }] });
      dir = grant("pending");
      setup(ROOT, "/access?subject=user:dev");
      fireEvent.click(await screen.findByRole("button", { name: "하나씩 보기" }));
      expect(await screen.findByText(/아직 확인되지 않음/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "권한 주기·고치기" }));

      const ok = globalThis.fetch;
      let status = 0;
      let count = 0;
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/access/directory")) {
          count++;
          if (status) return new Response(JSON.stringify({ error: { code: "x", message: "실패" } }), { status });
          return new Response(JSON.stringify(grant("applied")));
        }
        return ok(input, init);
      }));
      await vi.advanceTimersByTimeAsync(5_500);
      expect(await screen.findByText("쿠버네티스 권한(RBAC)도 적용됨")).toBeInTheDocument();

      const before = count;
      status = 503;
      await vi.advanceTimersByTimeAsync(5_500);
      expect(count).toBeGreaterThan(before);
      expect(screen.getByRole("form", { name: "권한 주기" })).toBeInTheDocument();

      status = 403;
      await vi.advanceTimersByTimeAsync(5_500);
      await waitFor(() => expect(screen.queryByText("쿠버네티스 권한(RBAC)도 적용됨")).toBeNull());
    } finally {
      vi.useRealTimers();
      localStorage.clear();
      resetRefreshForTest();
    }
  });

  it("글로 쓴 쿠버네티스 권한도 범위를 확인한다", () => {
    const check = (actions: string[], patch: object) => missing({ actions, resources: [{ ...clusterScope("shop"), ...patch }], delegable: false }, CATALOG);
    expect(check(["cluster.pods.logs"], {})).toBeNull();
    expect(check(["cluster.pods.logs", "resource.view"], {})).toMatch(/다른 묶음/);
    expect(check(["cluster.pods.logs"], { namespace: "*" })).toBeNull();
    expect(check(["cluster.pods.logs"], { namespace: "team-*" })).toBeNull();
    expect(check(["cluster.pods.logs"], { namespace: "kube-system" })).toMatch(/줄 수 없습니다/);
    const risky = [perm("workload.restart", "재시작", { change: true, resources: ["apps/deployments"] })];
    const until = (ms: number | null) =>
      missing({ actions: ["workload.restart"], resources: [{ namespace: "shop", group: "apps", resource: "deployments", name: "web" }], delegable: false, ...(ms === null ? {} : { expires: new Date(Date.now() + ms).toISOString() }) }, risky);
    expect(until(null)).toMatch(/기간을 정해야/);
    expect(until(-60_000)).toMatch(/지났습니다/);
    expect(until(31 * 24 * 3600_000)).toMatch(/30일/);
    expect(until(8 * 3600_000)).toBeNull();
    expect(grantScopeText("cluster.pods.logs", clusterScope("*"), CATALOG, [])).toMatch(/모든 네임스페이스.*시스템 제외/);
    expect(grantScopeText("cluster.pods.logs", clusterScope("shop"), CATALOG, [])).toBe("shop 네임스페이스 전체");
    expect(check(["cluster.pods.logs"], { namespace: "" })).toMatch(/네임스페이스를 고르세요/);
    expect(check(["cluster.pods.logs"], { resource: "pods", group: "" })).toMatch(/네임스페이스 전체/);
  });
});
