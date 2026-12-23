import { beforeEach, describe, expect, it } from "vitest";
import { recentInspected, rememberInspected } from "./recentInspect";

const ref = (uid: string) => ({ uid, kind: "Pod" as const, namespace: "shop", name: uid });

describe("최근 본 것", () => {
  beforeEach(() => localStorage.clear());

  it("새것이 앞, 같은 것은 하나만, 클러스터마다 따로", () => {
    rememberInspected("a", ref("1"), 1);
    rememberInspected("a", ref("2"), 2);
    rememberInspected("a", ref("1"), 3);
    rememberInspected("b", ref("9"), 4);
    expect(recentInspected("a").map((r) => r.uid)).toEqual(["1", "2"]);
    expect(recentInspected("b").map((r) => r.uid)).toEqual(["9"]);
  });

  it("8개까지만, 깨진 값은 빈 목록", () => {
    for (let i = 0; i < 12; i++) rememberInspected("a", ref(String(i)), i);
    expect(recentInspected("a")).toHaveLength(8);
    localStorage.setItem("kubescope.inspect.recent", "{깨짐");
    expect(recentInspected("a")).toEqual([]);
  });
});
