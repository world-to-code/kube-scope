import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_OPEN, LAYOUT_KEY, PANEL_IDS, PANEL_TITLE, parseSavedLayout, placementFor, readSavedLayout, writeSavedLayout, type PanelId } from "./layout";

afterEach(() => localStorage.clear());

const leaf = (id: string, views: string[], size = 100, activeView?: string) => ({ type: "leaf", size, data: { id, views, ...(activeView ? { activeView } : {}) } });
const branch = (data: unknown[], size = 100) => ({ type: "branch", size, data });
const panelsFor = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, { id, contentComponent: id, title: "예전 제목" }]));
const layout = (root: unknown, ids: string[], extra: Record<string, unknown> = {}) => JSON.stringify({ grid: { root, width: 1200, height: 600, orientation: "HORIZONTAL" }, panels: panelsFor(ids), ...extra });

// 도킹 라이브러리가 실제로 저장하는 모양 (왼쪽에 위아래 둘, 오른쪽에 탭 둘)
const GOOD = layout(branch([branch([leaf("1", ["lanes"], 400, "lanes"), leaf("3", ["count"], 200, "count")], 720), leaf("2", ["steps", "state"], 480, "steps")], 600), ["lanes", "steps", "state", "count"], { activeGroup: "2" });

describe("저장된 배치 읽기", () => {
  it("제대로 된 배치는 그대로 읽고, 패널 정보는 지금의 목록으로 다시 만든다", () => {
    const got = parseSavedLayout(GOOD);
    expect(got).not.toBeNull();
    expect(got?.grid).toMatchObject({ width: 1200, height: 600, orientation: "HORIZONTAL" });
    expect(Object.keys(got?.panels ?? {}).sort()).toEqual(["count", "lanes", "state", "steps"]);
    // 저장돼 있던 제목이 아니라 지금의 제목
    expect(got?.panels.lanes).toEqual({ id: "lanes", contentComponent: "lanes", title: PANEL_TITLE.lanes });
    expect(got?.activeGroup).toBe("2");
    expect(JSON.stringify(got?.grid.root)).toContain('"views":["steps","state"],"activeView":"steps"');
  });

  it("없거나 깨진 값은 null (기본 배치로 간다)", () => {
    expect(parseSavedLayout(null)).toBeNull();
    expect(parseSavedLayout("")).toBeNull();
    expect(parseSavedLayout("{not json")).toBeNull();
    expect(parseSavedLayout("[]")).toBeNull();
    expect(parseSavedLayout('"lanes"')).toBeNull();
    expect(parseSavedLayout(JSON.stringify({ grid: {}, panels: {} }))).toBeNull();
    // 크기가 0 이거나 숫자가 아님
    expect(parseSavedLayout(GOOD.replace('"width":1200', '"width":0'))).toBeNull();
    expect(parseSavedLayout(GOOD.replace('"height":600', '"height":"600"'))).toBeNull();
    expect(parseSavedLayout(GOOD.replace('"orientation":"HORIZONTAL"', '"orientation":"DIAGONAL"'))).toBeNull();
    // 칸 크기가 음수
    expect(parseSavedLayout(layout(branch([leaf("1", ["lanes"], -5)]), ["lanes"]))).toBeNull();
  });

  it("모르는 패널, 두 번 나온 패널, 짝이 안 맞는 패널 목록은 통째로 버린다", () => {
    // 없어진 패널 (예: 아직 없는 로그)
    expect(parseSavedLayout(layout(branch([leaf("1", ["lanes"]), leaf("2", ["logs"])]), ["lanes", "logs"]))).toBeNull();
    // 같은 패널이 두 군데
    expect(parseSavedLayout(layout(branch([leaf("1", ["lanes"]), leaf("2", ["lanes"])]), ["lanes"]))).toBeNull();
    // 격자에는 있는데 panels 에 없음 / 그 반대
    expect(parseSavedLayout(layout(branch([leaf("1", ["lanes", "count"])]), ["lanes"]))).toBeNull();
    expect(parseSavedLayout(layout(branch([leaf("1", ["lanes"])]), ["lanes", "count"]))).toBeNull();
    // 패널이 하나도 없음
    expect(parseSavedLayout(layout(branch([]), []))).toBeNull();
    expect(parseSavedLayout(layout(branch([leaf("1", [])]), []))).toBeNull();
    // 끝없이 깊은 격자
    let deep: unknown = leaf("1", ["lanes"]);
    for (let i = 0; i < 20; i += 1) deep = branch([deep]);
    expect(parseSavedLayout(layout(deep, ["lanes"]))).toBeNull();
  });

  it("우리가 쓰지 않는 것(떠 있는 창, 숨긴 제목 줄, 패널 인자)은 읽으면서 떨어낸다", () => {
    const raw = JSON.parse(layout(branch([{ ...leaf("1", ["warn"], 100, "nope"), data: { id: "1", views: ["warn"], activeView: "nope", hideHeader: true, locked: true } }]), ["warn"], { floatingGroups: [{ data: {} }], popoutGroups: [{}] }));
    raw.panels.warn.params = { html: "<script>" };
    const got = parseSavedLayout(JSON.stringify(raw));
    expect(got).toEqual({
      grid: { root: { type: "branch", size: 100, data: [{ type: "leaf", size: 100, data: { id: "1", views: ["warn"] } }] }, width: 1200, height: 600, orientation: "HORIZONTAL" },
      panels: { warn: { id: "warn", contentComponent: "warn", title: PANEL_TITLE.warn } },
    });
  });

  it("localStorage 의 버전 붙은 열쇠로 읽고 쓴다", () => {
    expect(LAYOUT_KEY).toMatch(/^kubescope\.replay\.layout\.v\d+$/);
    expect(readSavedLayout()).toBeNull();
    writeSavedLayout(JSON.parse(GOOD));
    expect(localStorage.getItem(LAYOUT_KEY)).toBe(GOOD);
    expect(readSavedLayout()?.panels.count?.title).toBe(PANEL_TITLE.count);
    localStorage.setItem(LAYOUT_KEY, "{broken");
    expect(readSavedLayout()).toBeNull();
  });
});

describe("패널을 다시 켤 자리", () => {
  const open = (...ids: PanelId[]) => new Set<PanelId>(ids);

  it("기본 배치에서의 자리로 돌아간다", () => {
    expect(placementFor("count", open("lanes", "steps", "state"))).toEqual({ ref: "lanes", direction: "within" });
    expect(placementFor("lanes", open("scene", "steps"))).toEqual({ ref: "scene", direction: "within" });
    expect(placementFor("scene", open("count", "steps"))).toEqual({ ref: "count", direction: "within" });
    expect(placementFor("state", open("lanes", "count", "steps"))).toEqual({ ref: "steps", direction: "within" });
    expect(placementFor("warn", open(...DEFAULT_OPEN))).toEqual({ ref: "steps", direction: "within" });
  });

  it("기준 패널이 닫혀 있으면 그다음 자리, 아무것도 없으면 null", () => {
    expect(placementFor("count", open("steps"))).toEqual({ ref: "steps", direction: "left" });
    expect(placementFor("steps", open("lanes", "count"))).toEqual({ ref: "lanes", direction: "right" });
    expect(placementFor("warn", open("state"))).toEqual({ ref: "state", direction: "within" });
    for (const id of PANEL_IDS) expect(placementFor(id, open())).toBeNull();
    // 자기 자신을 기준으로 삼지 않는다
    for (const id of PANEL_IDS) expect(placementFor(id, open(id))).toBeNull();
  });
});
