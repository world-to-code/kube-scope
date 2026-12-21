import { describe, expect, it } from "vitest";
import type { ResourceRef } from "../api/types";
import { feedRows, groupByRoot } from "./rootGroups";

const ref = (name: string): ResourceRef => ({ uid: name, kind: "Deployment", namespace: "shop", name });
type Item = { key: string; ts: number; root: ResourceRef };
const at = (key: string, min: number, root = "web"): Item => ({ key, ts: min * 60_000, root: ref(root) });
const read = (i: Item) => i;
const keys = (items: Item[], expanded: string[] = [], more = false) => feedRows(items, read, new Set(expanded), more).flatMap((r) => (r.open ? r.group.items.map((i) => i.key) : [`${r.key}:${r.group.items.length}`]));

describe("워크로드별로 묶기", () => {
  const items = [at("e", 60), at("x", 58, "db"), at("d", 55), at("c", 46), at("a", 20)];

  it("10분 안에 잇따른 것만 묶고, 하나뿐이면 혼자다", () => {
    expect(groupByRoot(items, read).map((g) => g.items.map((i) => i.key))).toEqual([["e", "d", "c"], ["x"], ["a"]]);
    expect(keys(items)).toEqual(["c:3", "x:1", "a:1"]);
  });

  it("펼친 묶음은 앞뒤로 기록이 더해져도 펼친 채로 있다", () => {
    const open = ["e", "d", "c"];
    expect(keys(items, open)).toEqual(["e", "d", "c", "x:1", "a:1"]);
    expect(keys([at("f", 62), ...items.slice(0, 4), at("b", 40)], open)).toEqual(["f", "e", "d", "c", "b", "x:1"]);
  });

  it("아직 안 불러온 기록이 이어질 수 있는 묶음을 알린다", () => {
    const partial = (more: boolean, list: Item[]) => feedRows(list, read, new Set(), more).filter((r) => r.group.items.length > 1).map((r) => r.partial);
    expect(partial(true, items.slice(0, 4))).toEqual([true]);
    expect(partial(false, items.slice(0, 4))).toEqual([false]);
    expect(partial(true, items)).toEqual([false]);
  });
});
