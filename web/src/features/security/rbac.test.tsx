import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RbacResponse } from "../../api/types";
import { kubescopeUser, matches, rbacRows, ruleText, sortRows, subjectText } from "../../lib/rbac";
import { renderApp, stubFetch } from "../../test/utils";
import SecurityPage from "./SecurityPage";

afterEach(() => vi.unstubAllGlobals());

const UID = "11111111-1111-4111-8111-111111111111";
const DATA: RbacResponse = {
  at: "2026-12-01T00:00:00Z",
  collected: true,
  roles: [
    { uid: "admin", kind: "ClusterRole", namespace: "", name: "cluster-admin", aggregated: false, rules: [{ apiGroups: ["*"], resources: ["*"], verbs: ["*"] }], risks: [{ code: "all", named: false }] },
    { uid: "ci", kind: "ClusterRole", namespace: "", name: "ci", aggregated: true, rules: [{ apiGroups: [""], resources: ["secrets"], verbs: ["get"], nameCount: 2 }], risks: [{ code: "secrets", named: true }] },
    { uid: "view", kind: "ClusterRole", namespace: "", name: "view", aggregated: false, rules: [], risks: [] },
  ],
  bindings: [
    { uid: "b-view", kind: "RoleBinding", namespace: "shop", name: "kubescope-view", roleKind: "ClusterRole", roleName: "view", role: "view", subjects: [{ kind: "ServiceAccount", name: `u-${UID}`, namespace: "kubescope-users" }] },
    { uid: "b-ci", kind: "RoleBinding", namespace: "shop", name: "ci", roleKind: "ClusterRole", roleName: "ci", role: "ci", subjects: [{ kind: "ServiceAccount", name: "runner", namespace: "cicd" }] },
    { uid: "b-admin", kind: "ClusterRoleBinding", namespace: "", name: "admins", roleKind: "ClusterRole", roleName: "cluster-admin", role: "admin", subjects: [{ kind: "Group", name: "system:masters" }] },
    { uid: "b-gone", kind: "RoleBinding", namespace: "shop", name: "gone", roleKind: "Role", roleName: "removed", role: "", subjects: [] },
  ],
};
const DIR = { units: [], users: [{ id: UID, unit: "t", name: "김개발", root: false, disabled: false, linked: true }], groups: [], members: [], grants: [] };

function page(root: boolean, data: RbacResponse = DATA, usage: unknown = { collected: false, since: "", days: 0, last: {} }) {
  const { calls } = stubFetch({
    "/api/v1/auth/me": () => ({ enabled: true, method: "local", user: { name: "u", groups: [], expiresAt: "2099-01-01T00:00:00Z" } }),
    "/api/v1/access/me": () => ({ id: "u", name: "u", root, grants: [], catalog: [] }),
    "/api/v1/access/directory": () => DIR,
    "/api/v1/security/rbac/usage": () => usage,
    "/api/v1/security/rbac": () => data,
    "/api/v1/security": () => ({ at: data.at, collected: { networkPolicies: true, podSettings: true, reports: true }, pods: [], policies: [], admission: [], results: [], resultsOmitted: 0, violations: [] }),
  });
  renderApp(<SecurityPage />, "/security?view=rbac");
  return calls;
}

describe("RBAC 도우미", () => {
  it("위험한 것부터 놓고, KubeScope 사용자는 이름으로 보여 준다", () => {
    const rows = sortRows(rbacRows(DATA));
    expect(rows.map((r) => r.binding.uid)).toEqual(["b-admin", "b-ci", "b-gone", "b-view"]);
    expect(rows.find((r) => r.binding.uid === "b-gone")?.role).toBeUndefined();
    const sa = { kind: "ServiceAccount", name: `u-${UID}`, namespace: "kubescope-users" };
    expect(kubescopeUser(sa)).toBe(UID);
    expect(kubescopeUser({ ...sa, namespace: "default" })).toBeNull();
    expect(kubescopeUser({ ...sa, kind: "User" })).toBeNull();
    expect(subjectText(sa, DIR)).toBe("KubeScope 사용자 김개발");
    expect(subjectText(sa)).toBe("KubeScope 사용자 11111111");
    expect(subjectText({ kind: "ServiceAccount", name: "runner", namespace: "cicd" })).toBe("cicd/runner");
    const view = rows[3];
    if (!view) throw new Error("행이 없다");
    expect(matches(view, "김개발 view", DIR)).toBe(true);
    expect(matches(view, "김개발 admin", DIR)).toBe(false);
    expect(ruleText({ apiGroups: [""], resources: ["secrets"], verbs: ["get"], nameCount: 2 })).toBe("core › secrets (이름 2개로 좁힘): get");
    expect(ruleText({ apiGroups: ["rbac.authorization.k8s.io"], resources: ["clusterroles"], verbs: ["bind"], resourceNames: ["view"] })).toBe("rbac.authorization.k8s.io › clusterroles (이름: view): bind");
  });
});

describe("RBAC 화면", () => {
  it("최고 관리자가 아니면 탭도 없고 묻지도 않는다", async () => {
    const calls = page(false);
    expect(await screen.findByRole("button", { name: "현황", pressed: true })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "설정 검사" }));
    expect(screen.getByRole("button", { name: "Pod 보안 기준", pressed: true })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "RBAC" })).toBeNull();
    expect(calls.some((c) => c.startsWith("/api/v1/security/rbac"))).toBe(false);
  });

  it("강한 권한만 먼저 보여 주고, 찾고, 펼쳐서 규칙을 본다", async () => {
    const user = userEvent.setup();
    page(true);
    const list = await screen.findByRole("list", { name: "RBAC 바인딩" });
    expect(screen.getByRole("button", { name: "RBAC", pressed: true })).toBeInTheDocument();
    expect(screen.getByText("바인딩 4개 가운데 강한 권한 2개")).toBeInTheDocument();
    const rows = () => within(list).getAllByRole("button");
    expect(rows().map((r) => r.textContent)).toEqual([expect.stringMatching(/system:masters.*cluster-admin.*클러스터 전체.*모든 권한/), expect.stringMatching(/cicd\/runner.*shop.*Secret 읽기 \(이름 한정\)/)]);

    await user.click(screen.getByRole("checkbox", { name: /전체 보기/ }));
    expect(rows()).toHaveLength(4);
    expect(within(list).getByText(/역할이 없어 아무 권한도/)).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: "RBAC 찾기" }), "김개발");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent("KubeScope 사용자 김개발");

    await user.clear(screen.getByRole("searchbox", { name: "RBAC 찾기" }));
    await user.type(screen.getByRole("searchbox", { name: "RBAC 찾기" }), "runner");
    const first = rows()[0];
    if (!first) throw new Error("행이 없다");
    await user.click(first);
    expect(rows()[0]).toHaveAttribute("aria-expanded", "true");
    expect(within(list).getByText("core › secrets (이름 2개로 좁힘): get")).toBeInTheDocument();
    expect(within(list).getByText(/다른 역할을 모아 만든 역할/)).toBeInTheDocument();
  });

  it("강한 권한을 받은 사용자·ServiceAccount 는 마지막 변경, 그 기간에 없으면 기록 없음", async () => {
    const recent = new Date(Date.now() - 2 * 3600_000).toISOString();
    const data: RbacResponse = { ...DATA, bindings: DATA.bindings.map((b) => (b.uid === "b-admin" ? { ...b, subjects: [...b.subjects, { kind: "User", name: "kim" }] } : b)) };
    page(true, data, { collected: true, since: "2026-11-24T00:00:00Z", days: 30, last: { "ServiceAccount:cicd/runner": recent } });
    const list = await screen.findByRole("list", { name: "RBAC 바인딩" });
    expect(await within(list).findByText("30일 동안 기록 없음")).toBeInTheDocument();
    expect(within(list).getByText(/^마지막 변경 /)).toBeInTheDocument();
    // 그룹은 따지지 않는다
    expect(within(list).getAllByText(/기록 없음|마지막 변경/)).toHaveLength(2);
  });

  it("아직 수집하지 않았으면 권한이 없다고 하지 않는다", async () => {
    page(true, { ...DATA, collected: false, roles: [], bindings: [] });
    expect(await screen.findByText("RBAC이 아직 수집되지 않았습니다")).toBeInTheDocument();
  });
});
