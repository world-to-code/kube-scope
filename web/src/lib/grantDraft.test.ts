import { describe, expect, it } from "vitest";
import type { AccessPermission } from "../api/types";
import { areaOf, draftEntries, draftStatements, emptyDraft, entryKey, includedIn, usable, type DraftContext, type GrantDraft } from "./grantDraft";

const perm = (id: string, patch: Partial<AccessPermission> = {}): AccessPermission => ({ id, label: id, management: false, keyed: false, ready: true, resources: [], implies: [], ...patch });
const feature = (id: string, patch: Partial<AccessPermission> = {}) => perm(id, { management: true, use: true, ...patch });
const CATALOG = [
  perm("resource.view"),
  perm("resource.create", { change: true }),
  perm("pod.logs", { resources: ["/pods"] }),
  perm("workload.restart", { resources: ["apps/deployments"], change: true }),
  perm("configmap.values.view", { keyed: true, resources: ["/configmaps"] }),
  perm("node.drain", { resources: ["/nodes"], change: true }),
  perm("terminal.kubectl", { resources: ["/namespaces"], change: true }),
  feature("channel.view", { channel: true, alerts: true }),
  feature("channel.edit", { channel: true, implies: ["channel.view"] }),
  feature("channel.manage", { channel: true, implies: ["channel.edit"] }),
  feature("audit.view"),
  feature("audit.questions.view", { top: true }),
  feature("siem.alert.view", { top: true }),
  perm("user.create", { management: true }),
];
const ctx: DraftContext = { catalog: CATALOG, units: [{ id: "all", name: "전체" }, { id: "team", name: "팀" }], top: "all", kindLabel: (v) => v };
const draft = (patch: Partial<GrantDraft>): GrantDraft => ({ ...emptyDraft("team"), ...patch });
const deploy = (name: string, namespace = "demo") => ({ group: "apps", resource: "deployments", kind: "Deployment", namespace, name });
const at = (d: GrantDraft) => draftEntries(d, ctx).entries.map((e) => `${e.permission} ${e.target}`);

describe("권한 고르기", () => {
  it("분류", () => {
    expect(CATALOG.map(areaOf)).toEqual([...Array<string>(5).fill("resource"), "node", "terminal", "channel", "channel", "channel", "audit", "audit", "siem", "admin"]);
  });

  it("고른 리소스와 딸린 것에만 주고, 맞지 않는 권한은 뺀다", () => {
    const base = emptyDraft("").resource;
    const d = draft({ actions: ["pod.logs", "workload.restart", "resource.create", "configmap.values.view"], resource: { ...base, picks: [deploy("web"), deploy("api")] } });
    expect(at(d)).toEqual(["pod.logs demo › Deployment web의 /pods", "pod.logs demo › Deployment api의 /pods", "workload.restart demo › Deployment web", "workload.restart demo › Deployment api"]);
    expect(at({ ...d, resource: { ...d.resource, owned: false } })).toHaveLength(2);
    expect(usable(CATALOG[1] as AccessPermission, d, ctx)).toBe(false); // 이름을 정한 것에 만들기는 없다
    expect(usable(CATALOG[1] as AccessPermission, draft({}), ctx)).toBeNull();
  });

  it("키를 적으면 그 키만, 비우면 모든 키", () => {
    const resource = { ...emptyDraft("").resource, how: "space" as const, namespaces: ["a"], kinds: ["*"] };
    const key = (v: string) => draftEntries(draft({ actions: ["configmap.values.view"], resource: { ...resource, key: v } }), ctx).entries[0]?.scope.key;
    expect([key(""), key(" app.yaml ")]).toEqual(["*", "app.yaml"]);
  });

  it("채널은 알림을 네임스페이스와 심각도로 좁히고, 알림과 무관한 권한은 채널 전체에 준다", () => {
    const channel = { unit: "", channels: [{ id: "c", name: "shop" }], namespaces: ["a", "b"], severities: ["critical"], sources: [] };
    const d = draft({ actions: ["channel.view", "channel.edit"], channel });
    expect(at(d)).toEqual(["channel.view # shop › a, critical 알림", "channel.view # shop › b, critical 알림", "channel.edit # shop"]);
    expect(at({ ...d, channel: { ...channel, unit: "team" } })).toEqual(["channel.view 팀 영역의 모든 채널", "channel.edit 팀 영역의 모든 채널"]);
  });

  it("맨 위에만 주는 권한은 고른 영역과 무관하게 맨 위로 간다", () => {
    expect(at(draft({ actions: ["audit.view", "audit.questions.view", "siem.alert.view"] }))).toEqual(["audit.view 팀 영역", "audit.questions.view 전체 영역", "siem.alert.view 전체 영역"]);
    expect(draftEntries(draft({ actions: ["siem.alert.view"] }), { ...ctx, top: "" }).entries).toEqual([]);
  });

  it("이미 받은 것과 뺀 것은 넣지 않는다", () => {
    const d = draft({ actions: ["node.drain"], node: { all: false, names: ["n1", "n2", "n3"] } });
    const all = draftEntries(d, ctx).entries;
    const held = [{ id: "g", permission: "node.drain", scope: { namespace: "", group: "", resource: "nodes", name: "n1" }, delegable: false }];
    const r = draftEntries({ ...d, excluded: [entryKey(all[1] as (typeof all)[number])] }, ctx, held);
    expect([r.entries.map((e) => e.scope.name), r.held, r.change]).toEqual([["n3"], 1, true]);
  });

  it("보기 권한만 기간 없이 줄 수 있고, 바꾸는 권한이 없으면 정한 기간을 그대로 쓴다", () => {
    const expires = "2026-12-31T00:00:00.000Z";
    const picks = { ...emptyDraft("").resource, owned: false, picks: [deploy("web")] };
    const run = (actions: string[], viewsForever: boolean) => {
      const d = draft({ actions, resource: picks, expires, viewsForever });
      return draftStatements(draftEntries(d, ctx).entries, d, CATALOG).map((s) => `${s.actions.join("+")} ${s.expires ?? "계속"}`);
    };
    expect(run(["resource.view", "workload.restart"], false)).toEqual([`resource.view+workload.restart ${expires}`]);
    expect(run(["resource.view", "workload.restart"], true)).toEqual(["resource.view 계속", `workload.restart ${expires}`]);
    expect(run(["resource.view"], true)).toEqual([`resource.view ${expires}`]);
  });

  it("포함된 권한을 끝까지 찾는다", () => {
    expect([...includedIn(["channel.manage"], CATALOG)]).toEqual([["channel.edit", "channel.manage"], ["channel.view", "channel.manage"]]);
  });
});
