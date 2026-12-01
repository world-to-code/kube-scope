import { describe, expect, it } from "vitest";
import type { AccessDirectory, AuditEntry } from "../api/types";
import { auditGrants, auditRecipient, browserText, resolveName } from "./audit";
import { looksGenerated, missing, parsePolicy, UNSET } from "./policy";

const entry = (patch: Partial<AuditEntry>): AuditEntry => ({ seq: 1, at: "2026-12-01T00:00:00Z", actorId: "a", actor: "a", action: "grant.create", target: "", outcome: "allowed", detail: {}, ...patch });
const d: AccessDirectory = { units: [], users: [{ id: "u", unit: "", name: "새 이름", root: false, disabled: false, linked: false }], groups: [], members: [], grants: [] };
const scope = { namespace: "demo", group: "", resource: "pods", name: "*" };

describe("감사 기록", () => {
  it("예전 기록과 새 기록의 권한과 받은 사람을 똑같이 읽는다", () => {
    const old = entry({ target: "grant-id", detail: { user: "u", group: "", scope, delegable: false, permission: "resource.view" } });
    const now = entry({ target: "u", detail: { grants: [{ permission: "resource.view", scope, delegable: false }] } });
    expect(auditGrants(old)).toEqual(auditGrants(now));
    expect(auditRecipient(old)).toBe("u");
    expect(auditRecipient(entry({ action: "grant.revoke", detail: { recipient: "u" } }))).toBe("u");
    expect(auditRecipient(entry({ action: "group.member.add", detail: { user: "u" } }))).toBe("");
    expect(auditGrants(entry({ detail: { grants: [null, 1, {}], omitted: true } }))).toEqual([]);
  });
  it("그때의 이름을 먼저 쓰고, 없으면 지금의 이름을 쓴다", () => {
    expect(resolveName(entry({ names: { u: { kind: "user", name: "옛 이름" } } }), d, "u").name).toBe("옛 이름");
    expect(resolveName(entry({}), d, "u").name).toBe("새 이름");
    expect(resolveName(entry({ action: "group.create", target: "g", detail: { name: "지운 그룹" } }), d, "g")).toEqual({ id: "g", kind: "group", name: "지운 그룹" });
    expect(resolveName(entry({}), d, "x")).toEqual({ id: "x", kind: "unknown", name: "" });
  });
  it("모르는 브라우저는 꾸미지 않는다", () => {
    expect(browserText("Mozilla/5.0 (X11; Linux x86_64) Chrome/140 Safari/537")).toBe("Chrome, Linux");
    expect(browserText("curl/8")).toBe("curl/8");
  });
});

describe("정책 문서", () => {
  const doc = (resource: string) => `{"statements":[{"actions":["resource.view"],"resources":[${resource}]}]}`;
  it("빠졌거나 모르는 항목은 짐작하지 않고 위치를 알린다", async () => {
    for (const [resource, message] of [
      ['{"resource":"pods","name":"a"}', "resources[0].namespace: 빠졌습니다"],
      ['{"namespace":"a","resource":"pods","name":"a","owner":"apps/deployments/a"}', "하나만"],
      ['{"namespace":"a","resource":"pods"}', "하나만"],
      ['{"namespace":"a","resource":"pods","name":"a","effect":"Deny"}', "모르는 항목 effect"],
      ['{"unit":"u","namespace":"a"}', "unit 은"],
      ['{"namespace":1,"resource":"pods","name":"a"}', "문자열이어야"],
    ] as const) {
      expect(await parsePolicy(doc(resource), "json")).toEqual({ error: expect.stringContaining(message) as string });
    }
    expect(await parsePolicy("[]", "json")).toHaveProperty("error");
    expect(await parsePolicy("{", "json")).toHaveProperty("error");
    expect(await parsePolicy("a: 1\na: 2", "yaml")).toHaveProperty("error");
    expect(await parsePolicy(doc('{"namespace":"","resource":"nodes","name":"*"}'), "yaml")).toHaveProperty("statements");
  });
  it("고르지 않은 네임스페이스와 클러스터 범위를 구별한다", () => {
    const s = (namespace: string) => ({ actions: ["resource.view"], delegable: false, resources: [{ namespace, group: "*", resource: "*", name: "*" }] });
    expect(missing(s(UNSET), [])).toContain("네임스페이스");
    expect(missing(s(""), [])).toBeNull();
  });
  it("컨트롤러가 만든 Pod 이름만 알아본다", () => {
    expect(looksGenerated({ ...scope, name: "web-7d9f8c6b5-x2x4z" })).toBe(true);
    expect(looksGenerated({ ...scope, name: "postgres-0" })).toBe(false);
    expect(looksGenerated({ ...scope, name: "web-*" })).toBe(false);
  });
});
