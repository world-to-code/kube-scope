import { expect, it } from "vitest";
import type { Resource } from "../api/types";
import { isOldReplicaSet, withoutOld } from "./oldReplicaSets";

const rs = (uid: string, over: Partial<Resource> = {}): Resource => ({
  uid, kind: "ReplicaSet", namespace: "a", name: uid, status: "healthy", reason: "", observedAt: "", firstSeenAt: "", summary: { desired: 0, ready: 0 }, ...over,
}) as Resource;

it("비어 있고 문제가 없는 ReplicaSet 만 이전 버전으로 본다", () => {
  expect(isOldReplicaSet(rs("old"))).toBe(true);
  expect(isOldReplicaSet(rs("live", { summary: { desired: 2, ready: 2 } } as Partial<Resource>))).toBe(false);
  expect(isOldReplicaSet(rs("down", { summary: { desired: 0, ready: 1 } } as Partial<Resource>))).toBe(false); // 줄어드는 중
  expect(isOldReplicaSet(rs("bad", { status: "error" }))).toBe(false);
  expect(isOldReplicaSet(rs("unknown", { summary: undefined } as Partial<Resource>))).toBe(false);
  expect(isOldReplicaSet(rs("deploy", { kind: "Deployment" }))).toBe(false);
});

it("고른 것은 남기고 숨긴 수를 센다", () => {
  const items = [rs("a"), rs("b"), rs("c", { status: "error" })];
  expect(withoutOld(items, false, "a")).toEqual({ items: [items[0], items[2]], hidden: 1 });
  expect(withoutOld(items, true)).toEqual({ items, hidden: 0 });
});
