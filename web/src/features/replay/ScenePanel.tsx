import { Suspense, lazy } from "react";
import { SkeletonBlock } from "../../components/States";
import { Frame } from "./panels";
import { SecurityTheater } from "./SecurityTheater";
import { useView, type PanelMode } from "./view";

// 그래프 라이브러리는 크다. 그릴 때에만 받는다.
const SceneGraph = lazy(() => import("./SceneGraph"));

const HINT = "색이 흐르는 선은 문제가 있는 리소스와 이어진 곳입니다. 설정상의 연결이며, 원인이나 실제 영향을 뜻하지는 않습니다.";

export function ScenePanel({ mode }: { mode: PanelMode }) {
  const { scene, story } = useView();
  const notes = [
    scene.hiddenPods > 0 ? `Pod ${scene.hiddenPods.toLocaleString("ko-KR")}개는 그리지 않았습니다` : "",
    story.relatedTruncated ? "주변 리소스나 그 기록을 일부만 담았습니다" : "",
    story.linksApprox ? "변화가 너무 많아, 선이 이어지고 끊긴 때는 정확하지 않습니다" : "",
  ].filter(Boolean);
  return (
    <Frame id="scene" mode={mode} hint={notes.length > 0 ? <span title={HINT}>{notes.join(". ")}.</span> : <span className="text-xs text-ink-3">{HINT}</span>}>
      <div className={`relative ${mode === "dock" ? "min-h-0 flex-1" : "h-[560px] border-t border-line"}`}>
        <SecurityTheater />
        <Suspense
          fallback={
            <div className="p-4">
              <SkeletonBlock className="h-32 w-full" />
              <span className="sr-only" role="status">
                관계 그림을 준비하는 중
              </span>
            </div>
          }
        >
          <SceneGraph inPage={mode === "stack"} />
        </Suspense>
      </div>
    </Frame>
  );
}
