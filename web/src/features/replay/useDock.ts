import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DockviewApi, DockviewReadyEvent, SerializedDockview } from "dockview-react";
import { DEFAULT_OPEN, PANEL_TITLE, clearSavedLayout, isPanelId, placementFor, readSavedLayout, writeSavedLayout, type PanelId } from "./layout";

function openIds(api: DockviewApi): PanelId[] {
  return api.panels.map((p) => p.id).filter(isPanelId);
}

/** 기본 배치: 왼쪽에 관계 재연(위) · Pod 별 생애와 파드 수 흐름(아래, 탭), 오른쪽에 단계 기록과 이 시각의 상태(탭). */
function applyDefault(api: DockviewApi): void {
  const add = (id: PanelId, position?: { referencePanel: PanelId; direction: "right" | "below" | "within" }, inactive = false) =>
    api.addPanel({ id, component: id, title: PANEL_TITLE[id], ...(position ? { position } : {}), inactive });
  add("scene");
  add("steps", { referencePanel: "scene", direction: "right" });
  add("lanes", { referencePanel: "scene", direction: "below" });
  add("count", { referencePanel: "lanes", direction: "within" }, true);
  add("state", { referencePanel: "steps", direction: "within" }, true);
  const { width, height } = api;
  if (width > 0 && height > 0) {
    api.getPanel("steps")?.group.api.setSize({ width: Math.round(Math.min(width * 0.34, 560)) });
    // 관계 재연이 주인공이다. 아래에는 시간 축으로 보는 패널을 낮게 둔다.
    api.getPanel("lanes")?.group.api.setSize({ height: Math.round(Math.min(Math.max(height * 0.3, 180), 280)) });
  }
  api.getPanel("scene")?.api.setActive();
}

function restore(api: DockviewApi): void {
  const saved = readSavedLayout();
  if (saved) {
    try {
      // 모양은 parseSavedLayout 이 확인했다. 그래도 라이브러리가 거절하면 기본 배치로 간다.
      api.fromJSON(saved as unknown as SerializedDockview);
      if (openIds(api).length > 0) return;
    } catch {
      // 아래에서 기본 배치로
    }
    try {
      api.clear();
    } catch {
      // 무시
    }
    clearSavedLayout();
  }
  applyDefault(api);
}

export interface Dock {
  /** 지금 열려 있는 패널 */
  open: ReadonlySet<PanelId>;
  toggle: (id: PanelId, on: boolean) => void;
  reset: () => void;
  onReady: (e: DockviewReadyEvent) => void;
}

const SAVE_DELAY = 200;

/** 작업 공간의 배치를 다루는 손잡이. 톱니바퀴 메뉴와 `Workspace` 가 같이 쓴다. */
export function useDock(): Dock {
  const apiRef = useRef<DockviewApi | null>(null);
  const timer = useRef<number | null>(null);
  const [open, setOpen] = useState<ReadonlySet<PanelId>>(() => new Set(DEFAULT_OPEN));

  // 구독은 따로 풀지 않는다: 라이브러리가 자기 인스턴스를 치울 때 같이 사라진다.
  // (개발 모드의 StrictMode 는 효과를 한 번 더 돌리지만 인스턴스는 그대로 두므로, 여기서 풀면 다시 붙지 않는다.)
  const onReady = useCallback((e: DockviewReadyEvent) => {
    const api = e.api;
    apiRef.current = api;
    restore(api);
    const sync = () =>
      setOpen((prev) => {
        const next = openIds(api);
        return next.length === prev.size && next.every((id) => prev.has(id)) ? prev : new Set(next);
      });
    sync();
    const save = () => {
      timer.current = null;
      if (apiRef.current !== api) return;
      // 패널을 전부 닫은 채로 떠났다면 다음에는 기본 배치로 연다.
      if (openIds(api).length === 0) clearSavedLayout();
      else writeSavedLayout(api.toJSON());
    };
    api.onDidLayoutChange(() => {
      sync();
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(save, SAVE_DELAY);
    });
    api.onDidAddPanel(sync);
    api.onDidRemovePanel(sync);
  }, []);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );

  const toggle = useCallback((id: PanelId, on: boolean) => {
    const api = apiRef.current;
    if (!api) return;
    const panel = api.getPanel(id);
    if (!on) {
      if (panel) api.removePanel(panel);
      return;
    }
    if (panel) {
      panel.api.setActive();
      return;
    }
    // 크게 보는 중이면 새 패널이 가려지므로 먼저 원래대로 돌린다.
    if (api.hasMaximizedGroup()) api.exitMaximizedGroup();
    const place = placementFor(id, new Set(openIds(api)));
    const before = place ? (api.getPanel(place.ref)?.group.api.height ?? 0) : 0;
    const added = api.addPanel({ id, component: id, title: PANEL_TITLE[id], ...(place ? { position: { referencePanel: place.ref, direction: place.direction } } : {}) });
    // 기본 배치처럼: 시간 축으로 보는 패널은 관계 재연보다 낮게.
    if (place && before > 0 && (place.direction === "below" || place.direction === "above")) {
      const low = id === "scene" ? api.getPanel(place.ref) : added;
      low?.group.api.setSize({ height: Math.round(Math.min(Math.max(before * 0.32, 180), 280)) });
    }
  }, []);

  const reset = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    clearSavedLayout();
    api.clear();
    applyDefault(api);
  }, []);

  return useMemo(() => ({ open, toggle, reset, onReady }), [open, toggle, reset, onReady]);
}
