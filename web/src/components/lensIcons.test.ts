import { describe, expect, it } from "vitest";
import { LENSES, lensKind } from "../lib/lens";
import { KIND_ICON } from "./iconData";
import { kindIcon } from "./KindGlyph";
import { LENS_ICON } from "./lensIcons";

describe("생태계 종류 그림", () => {
  it("렌즈 종류마다 자기 그림이 있다", () => {
    const missing = LENSES.map(lensKind).filter((k) => !LENS_ICON[k]);
    expect(missing).toEqual([]);
    expect(Object.keys(LENS_ICON).sort()).toEqual(LENSES.map(lensKind).sort());
  });

  it("그림이 서로 다르고 기본 종류 그림과도 다르다", () => {
    const key = (d: { l: string; dash?: boolean }) => `${d.l}|${d.dash ? 1 : 0}`;
    const lens = Object.values(LENS_ICON).map(key);
    expect(new Set(lens).size).toBe(lens.length);
    const base = new Set(Object.values(KIND_ICON).map(key));
    expect(lens.filter((k) => base.has(k))).toEqual([]);
  });

  it("kindIcon 이 렌즈 그림을 쓴다", () => {
    expect(kindIcon("HelmRelease")).toBe(LENS_ICON.HelmRelease);
    expect(kindIcon("Gateway")).toBe(KIND_ICON.Gateway);
  });
});
