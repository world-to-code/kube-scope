import { describe, expect, it } from "vitest";
import type { AccessDirectory, AccessPermission } from "../api/types";
import { abilitiesOf } from "./access";

const catalog = [
  { id: "resource.view", label: "보기", management: false, keyed: false, ready: true },
  { id: "workload.restart", label: "재시작", management: false, keyed: false, ready: true, change: true },
  { id: "grant.create", label: "권한 주기", management: true, keyed: false, ready: true },
] as AccessPermission[];
const scope = (namespace: string) => ({ namespace, group: "", resource: "pods", name: "" });

describe("abilitiesOf", () => {
  it("직접·역할·그룹 권한을 범위마다 보기·바꾸기로 줄인다 (관리 권한은 뺀다)", () => {
    const d = {
      units: [{ id: "u", name: "운영" }],
      users: [],
      groups: [],
      members: [{ group: "g1", user: "a" }],
      grants: [
        { user: "a", permission: "resource.view", scope: scope("shop"), delegable: false },
        { user: "a", permission: "workload.restart", scope: scope("shop"), delegable: false, assignment: "as1" },
        { group: "g1", permission: "resource.view", scope: scope("*"), delegable: false },
        { user: "a", permission: "grant.create", scope: { ...scope(""), unit: "u" }, delegable: false },
        { user: "b", permission: "workload.restart", scope: scope("data"), delegable: false },
      ],
    } as unknown as AccessDirectory;
    expect(abilitiesOf(d, "user", "a", catalog)).toEqual({
      items: [
        { where: "모든 네임스페이스", view: true, change: false },
        { where: "shop", view: true, change: true },
      ],
      roles: 1,
      direct: 2,
      groups: 1,
    });
  });
});
