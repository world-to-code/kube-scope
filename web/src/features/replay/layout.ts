/**
 * 재연 작업 공간의 패널 목록, 기본 자리, 그리고 브라우저에 기억해 둔 배치를 읽고 쓰는 일.
 * 도킹 라이브러리를 불러오지 않는 순수한 코드만 둔다 (저장된 값은 믿지 않고 전부 다시 확인한다).
 */

/** 배치의 모양이 바뀌어 예전 저장 값을 버려야 하면 끝의 버전을 올린다. */
export const LAYOUT_KEY = "kubescope.replay.layout.v3";

export const PANEL_IDS = ["scene", "lanes", "count", "steps", "state", "warn"] as const;
export type PanelId = (typeof PANEL_IDS)[number];

export const PANEL_TITLE: Record<PanelId, string> = {
  scene: "관계 재연",
  lanes: "Pod 별 생애",
  count: "파드 수 흐름",
  steps: "단계 기록",
  state: "이 시각의 상태",
  warn: "경고만",
};

/** 재연 설정의 패널 목록에 한 줄씩 붙는 설명. */
export const PANEL_HINT: Record<PanelId, string> = {
  scene: "생기고 사라지고 고장 나는 모습",
  lanes: "Pod 마다 한 줄, 단계별 막대",
  count: "원하는 수 · 준비됨 · 가용",
  steps: "누가 · 무엇에 · 무슨 일을",
  state: "커서 시각의 파드 수와 Pod 단계",
  warn: "구간 안의 경고 단계만",
};

/** 처음 열었을 때 보이는 패널. 나머지는 재연 설정에서 켠다. */
export const DEFAULT_OPEN: readonly PanelId[] = ["scene", "lanes", "count", "steps", "state"];

export function isPanelId(v: unknown): v is PanelId {
  return typeof v === "string" && (PANEL_IDS as readonly string[]).includes(v);
}

export type DockDirection = "within" | "left" | "right" | "above" | "below";
export interface Placement {
  ref: PanelId;
  direction: DockDirection;
}

/**
 * 패널을 다시 켤 때 놓을 자리. 앞에서부터, 기준 패널이 열려 있는 첫 번째 것을 쓴다.
 * 맨 앞이 기본 배치에서의 자리다 (왼쪽: 관계 재연 · Pod 별 생애 · 파드 수 흐름 탭, 오른쪽: 단계 기록과 탭들).
 */
export const PLACEMENT: Record<PanelId, readonly Placement[]> = {
  scene: [
    { ref: "lanes", direction: "within" },
    { ref: "count", direction: "within" },
    { ref: "steps", direction: "left" },
    { ref: "state", direction: "left" },
    { ref: "warn", direction: "left" },
  ],
  lanes: [
    { ref: "scene", direction: "within" },
    { ref: "count", direction: "within" },
    { ref: "steps", direction: "left" },
    { ref: "state", direction: "left" },
    { ref: "warn", direction: "left" },
  ],
  count: [
    { ref: "lanes", direction: "within" },
    { ref: "scene", direction: "within" },
    { ref: "steps", direction: "left" },
    { ref: "state", direction: "left" },
    { ref: "warn", direction: "left" },
  ],
  steps: [
    { ref: "state", direction: "within" },
    { ref: "warn", direction: "within" },
    { ref: "scene", direction: "right" },
    { ref: "lanes", direction: "right" },
    { ref: "count", direction: "right" },
  ],
  state: [
    { ref: "steps", direction: "within" },
    { ref: "warn", direction: "within" },
    { ref: "scene", direction: "right" },
    { ref: "lanes", direction: "right" },
    { ref: "count", direction: "right" },
  ],
  warn: [
    { ref: "steps", direction: "within" },
    { ref: "state", direction: "within" },
    { ref: "scene", direction: "right" },
    { ref: "lanes", direction: "right" },
    { ref: "count", direction: "right" },
  ],
};

/** 지금 열린 패널들 사이에서 `id` 를 놓을 자리. 기준으로 삼을 패널이 하나도 없으면 null (빈 화면에 그냥 놓는다). */
export function placementFor(id: PanelId, open: ReadonlySet<PanelId>): Placement | null {
  return PLACEMENT[id].find((p) => open.has(p.ref)) ?? null;
}

// ---- 저장된 배치 ----

interface SavedLeaf {
  type: "leaf";
  size?: number;
  data: { id: string; views: PanelId[]; activeView?: PanelId };
}
interface SavedBranch {
  type: "branch";
  size?: number;
  data: SavedNode[];
}
type SavedNode = SavedLeaf | SavedBranch;

/** 도킹 라이브러리가 그대로 읽을 수 있는 모양 (dockview 의 SerializedDockview 중 우리가 쓰는 부분). */
export interface SavedLayout {
  grid: { root: SavedNode; width: number; height: number; orientation: "HORIZONTAL" | "VERTICAL" };
  panels: Record<string, { id: PanelId; contentComponent: PanelId; title: string }>;
  activeGroup?: string;
}

const MAX_DEPTH = 8;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function size(v: unknown): number | undefined | null {
  if (v === undefined) return undefined;
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

function cleanNode(v: unknown, seen: Set<PanelId>, depth: number): SavedNode | null {
  if (!isRecord(v) || depth > MAX_DEPTH) return null;
  const s = size(v.size);
  if (s === null) return null;
  if (v.type === "branch") {
    if (!Array.isArray(v.data) || v.data.length === 0) return null;
    const data: SavedNode[] = [];
    for (const child of v.data) {
      const c = cleanNode(child, seen, depth + 1);
      if (!c) return null;
      data.push(c);
    }
    return { type: "branch", data, ...(s === undefined ? {} : { size: s }) };
  }
  if (v.type !== "leaf" || !isRecord(v.data)) return null;
  const { id, views, activeView } = v.data;
  if (typeof id !== "string" || id === "" || !Array.isArray(views) || views.length === 0) return null;
  const clean: PanelId[] = [];
  for (const view of views) {
    // 모르는 패널(이름이 바뀌었거나 없어진 것)이나 두 번 나온 패널이 있으면 통째로 버린다.
    if (!isPanelId(view) || seen.has(view)) return null;
    seen.add(view);
    clean.push(view);
  }
  const active = isPanelId(activeView) && clean.includes(activeView) ? activeView : undefined;
  return { type: "leaf", data: { id, views: clean, ...(active ? { activeView: active } : {}) }, ...(s === undefined ? {} : { size: s }) };
}

/**
 * 저장된 문자열을 배치로 읽는다. 깨졌거나, 모르는 패널을 가리키거나, 패널이 하나도 없으면 null.
 * 패널 정보(제목, 그릴 컴포넌트)는 저장된 것을 쓰지 않고 지금의 목록으로 다시 만든다.
 */
export function parseSavedLayout(raw: string | null | undefined): SavedLayout | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(v) || !isRecord(v.grid) || !isRecord(v.panels)) return null;
  const { width, height, orientation } = v.grid;
  if (typeof width !== "number" || typeof height !== "number" || !(width > 0) || !(height > 0) || !Number.isFinite(width + height)) return null;
  if (orientation !== "HORIZONTAL" && orientation !== "VERTICAL") return null;
  const seen = new Set<PanelId>();
  const root = cleanNode(v.grid.root, seen, 0);
  if (!root || root.type !== "branch" || seen.size === 0) return null;
  const keys = Object.keys(v.panels);
  if (keys.length !== seen.size || keys.some((k) => !isPanelId(k) || !seen.has(k))) return null;
  const panels: SavedLayout["panels"] = {};
  for (const id of seen) panels[id] = { id, contentComponent: id, title: PANEL_TITLE[id] };
  return { grid: { root, width, height, orientation }, panels, ...(typeof v.activeGroup === "string" ? { activeGroup: v.activeGroup } : {}) };
}

export function readSavedLayout(): SavedLayout | null {
  try {
    return parseSavedLayout(localStorage.getItem(LAYOUT_KEY));
  } catch {
    return null;
  }
}

export function writeSavedLayout(layout: unknown): void {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // 저장이 막혀 있으면 이번에 연 동안만 유지된다.
  }
}

export function clearSavedLayout(): void {
  try {
    localStorage.removeItem(LAYOUT_KEY);
  } catch {
    // 무시
  }
}
