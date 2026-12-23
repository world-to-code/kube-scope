import { createContext, useContext } from "react";
import type { StoryResponse, StoryStep } from "../../api/types";
import type { StateAt, Win } from "../../lib/replay";
import type { Scene } from "../../lib/scene";

/** 패널을 그리는 방식: 작업 공간의 패널 안(dock)인가, 좁은 화면의 한 줄 쌓기(stack)인가. */
/** dock = 끌어 옮기는 작업 공간, card = 넓은 화면의 기본 칸 배치, stack = 좁은 화면에 한 줄로 */
export type PanelMode = "dock" | "stack" | "card";

/** 모든 패널이 같이 보는 재연 상태. 커서와 구간은 하나뿐이고 패널은 그것을 서로 다르게 그릴 뿐이다. */
export interface ReplayView {
  story: StoryResponse;
  /** 받아 온 구간 */
  win: Win;
  /** 그림의 시간 축 (변화가 있는 곳만 넓혀 보면 win 보다 좁다) */
  domain: Win;
  refTime: number;
  cursor: number;
  playing: boolean;
  reduced: boolean;
  /** 구간의 끝이 "지금" 인가 */
  live: boolean;
  scene: Scene;
  /** 어떤 시각에 일어난 일을 언제까지 방금 일어난 것으로 보여 주는가 */
  until: (at: number) => number;
  seek: (t: number) => void;
  patch: (changes: Record<string, string | null>) => void;
  showAll: boolean;
  canZoom: boolean;
  /** 보이는 단계: 주요 단계이거나, 누가·대상으로 거른 전부 */
  steps: StoryStep[];
  /** 주요 단계만이 아니라 전부 보는가 */
  allSteps: boolean;
  /** 처음부터 끝까지 트는 데 걸리는 시간 (ms) */
  playMs: number;
  currentIndex: number;
  actorParam: string | null;
  objectUid: string | null;
  state: StateAt;
}

export const ReplayViewContext = createContext<ReplayView | null>(null);

export function useView(): ReplayView {
  const v = useContext(ReplayViewContext);
  if (!v) throw new Error("재연 패널은 ReplayViewContext 안에서만 그릴 수 있습니다");
  return v;
}
