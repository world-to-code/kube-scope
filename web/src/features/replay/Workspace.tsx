import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { DockviewReact, type DockviewMessages, type DockviewTheme, type IDockviewHeaderActionsProps, type IDockviewPanelProps } from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import "./dock.css";
import { MaximizeIcon, MinimizeIcon } from "../../components/icons";
import type { PanelId } from "./layout";
import { CountPanel, LanesPanel, StatePanel, StepsPanel, WarnPanel } from "./panels";
import { ScenePanel } from "./ScenePanel";
import type { Dock } from "./useDock";
import type { PanelMode } from "./view";

/** 색은 전부 앱의 토큰(--surface, --line …)에서 오므로 밝은/어두운 테마를 따로 두지 않는다 (dock.css). */
const THEME: DockviewTheme = {
  name: "kubescope",
  className: "dockview-theme-kubescope",
  dndPanelOverlay: "group",
  dndTabIndicator: "line",
  dndOverlayBorder: "2px solid var(--accent)",
};

/** 화면 낭독기에 읽어 주는 말. 라이브러리의 기본값은 영어다. */
const WHERE: Record<string, string> = { top: "위쪽", bottom: "아래쪽", left: "왼쪽", right: "오른쪽", center: "탭" };
const MESSAGES: Partial<DockviewMessages> = {
  panelOpened: (title) => `${title} 패널을 열었습니다`,
  panelClosed: (title) => `${title} 패널을 닫았습니다`,
  groupMaximized: (title) => `${title} 패널을 크게 봅니다`,
  groupRestored: (title) => `${title} 패널을 원래 크기로 되돌렸습니다`,
  closeTab: (title) => `${title} 패널 닫기`,
  closeTabPlain: () => "패널 닫기",
  movePickTarget: (source, target, current, total) => `${source} 패널을 옮깁니다. 대상은 ${target} (${total}개 중 ${current}번째). Enter 로 자리를 고르고 Escape 로 그만둡니다.`,
  movePickEdge: (position, target) => `${target} 의 ${WHERE[position] ?? position}. 화살표로 바꾸고 Enter 로 정하고 Escape 로 돌아갑니다.`,
  moveCommitted: (source, target, position) => `${source} 패널을 ${target} 의 ${WHERE[position] ?? position}(으)로 옮겼습니다.`,
  moveCancelled: () => "옮기기를 그만두었습니다.",
  moveNotAllowed: () => "그 자리로는 옮길 수 없습니다.",
};

const DockContext = createContext<Dock | null>(null);

const dockPanel = (Body: (p: { mode: PanelMode }) => ReactNode) =>
  function DockPanel() {
    return <Body mode="dock" />;
  };

const COMPONENTS: Record<PanelId, (p: IDockviewPanelProps) => ReactNode> = {
  scene: dockPanel(ScenePanel),
  lanes: dockPanel(LanesPanel),
  count: dockPanel(CountPanel),
  steps: dockPanel(StepsPanel),
  state: dockPanel(StatePanel),
  warn: dockPanel(WarnPanel),
};

/** 패널 묶음의 제목 줄 오른쪽: 이 묶음만 크게 보기 / 원래대로. */
function GroupActions({ api, containerApi }: IDockviewHeaderActionsProps) {
  const [max, setMax] = useState(() => api.isMaximized());
  const [alone, setAlone] = useState(() => containerApi.groups.length < 2);
  useEffect(() => {
    const update = () => {
      setMax(api.isMaximized());
      setAlone(containerApi.groups.length < 2);
    };
    const subs = [containerApi.onDidMaximizedGroupChange(update), containerApi.onDidLayoutChange(update)];
    return () => subs.forEach((s) => s.dispose());
  }, [api, containerApi]);
  if (alone && !max) return null;
  return (
    <button type="button" className="ks-dock-action" aria-pressed={max} aria-label={max ? "원래 크기로" : "이 패널만 크게 보기"} title={max ? "원래 크기로" : "이 패널만 크게 보기"} onClick={() => (max ? api.exitMaximized() : api.maximize())}>
      {max ? <MinimizeIcon width={15} height={15} /> : <MaximizeIcon width={15} height={15} />}
    </button>
  );
}

/** 패널을 전부 닫았을 때. */
function Empty() {
  const dock = useContext(DockContext);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-surface px-6 text-center">
      <p className="text-lg font-bold text-ink">열려 있는 패널이 없습니다</p>
      <p className="text-sm text-ink-2">오른쪽 위의 화면 구성(톱니바퀴)에서 볼 패널을 고르세요.</p>
      <button type="button" onClick={dock?.reset} className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised">
        기본 배치로 되돌리기
      </button>
    </div>
  );
}

/**
 * 재연 작업 공간: 패널을 제목으로 끌어 다른 패널의 위·아래·옆이나 탭으로 옮기고, 경계선으로 크기를 바꾼다.
 * 배치는 브라우저에 기억한다 (`layout.ts`). 패널의 내용은 바깥의 ReplayViewContext 에서 온다.
 */
export default function Workspace({ dock }: { dock: Dock }) {
  return (
    <DockContext.Provider value={dock}>
      <DockviewReact
        className="ks-dock"
        theme={THEME}
        components={COMPONENTS}
        onReady={dock.onReady}
        watermarkComponent={Empty}
        rightHeaderActionsComponent={GroupActions}
        singleTabMode="fullwidth"
        disableFloatingGroups
        messages={MESSAGES}
      />
    </DockContext.Provider>
  );
}
