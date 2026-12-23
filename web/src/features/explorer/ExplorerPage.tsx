import { Suspense, lazy, useCallback, useState } from "react";
import { Drawer } from "../../components/Drawer";
import { ListIcon, PanelIcon } from "../../components/icons";
import { ResizeHandle } from "../../components/ResizeHandle";
import { SkeletonBlock } from "../../components/States";
import { useDelayedOn, useMediaQuery, usePanelWidth } from "../../lib/hooks";
import { namespaceLabel } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { ChangesFeed } from "./ChangesFeed";
import { DetailPanel } from "./DetailPanel";
import { EventsFeed } from "./EventsFeed";
import { FeedTabs } from "./FeedGroup";
import { ResourceList } from "./ResourceList";

// React Flow + ELK 는 그래프 탭을 처음 열 때 받는다.
const GraphView = lazy(() => import("./GraphView"));

const LEFT = { min: 280, max: 560, initial: 336 };
const RIGHT = { min: 340, max: 720, initial: 400 };
const ICON_BUTTON = "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-raised hover:text-ink";

export default function ExplorerPage() {
  const [url, update] = useUrlState();
  const wide = useMediaQuery("(min-width: 1024px)");
  // 목록을 나란히 두면 가운데가 너무 좁은 화면에서는 단추로 연다.
  const listBeside = useMediaQuery("(min-width: 768px)");
  const [listOpen, setListOpen] = useState(false);
  const closeList = useCallback(() => setListOpen(false), []);
  const closeDetail = useCallback(() => update({ uid: null }, { replace: false }), [update]);
  const [leftW, setLeftW] = usePanelWidth("kubescope.panel.left", LEFT.initial, LEFT.min, LEFT.max);
  const [rightW, setRightW] = usePanelWidth("kubescope.panel.right", RIGHT.initial, RIGHT.min, RIGHT.max);
  const [besideOpen, setBesideOpen] = usePanelWidth("kubescope.side.explorer", 1, 0, 1);
  const beside = listBeside && besideOpen === 1;
  const [detailOpen, setDetailOpen] = usePanelWidth("kubescope.panel.detailOpen", 1, 0, 1);
  // 고른 것이 없으면 빈 패널 대신 가운데 화면을 넓게 쓴다.
  // 그래프에서 더블클릭할 때 첫 클릭에 패널이 열리면 둘째 클릭이 패널에 떨어진다. 그래서 조금 늦게 연다.
  const detailReady = useDelayedOn(url.uid !== null, 320);
  // 변화 기록과 이벤트는 그 자체가 목록이라 리소스 목록을 옆에 두지 않는다.
  const graph = url.tab === "graph";
  const listButton = listBeside ? (
    <button type="button" onClick={() => setBesideOpen(beside ? 0 : 1)} aria-expanded={beside} aria-label={beside ? "리소스 목록 접기" : "리소스 목록 펼치기"} title={beside ? "리소스 목록 접기" : "리소스 목록 펼치기"} className={ICON_BUTTON}>
      <PanelIcon width={16} height={16} className="-scale-x-100" />
    </button>
  ) : (
    <button type="button" onClick={() => setListOpen(true)} aria-label="리소스 목록 열기" title="리소스 목록" className={ICON_BUTTON}>
      <ListIcon width={18} height={18} />
    </button>
  );
  const detailButton = wide ? (
    <button
      type="button"
      onClick={() => setDetailOpen(detailOpen === 1 ? 0 : 1)}
      aria-pressed={detailOpen === 1}
      aria-label={detailOpen === 1 ? "상세 패널 접기" : "상세 패널 펼치기"}
      title={detailOpen === 1 ? "상세 패널 접기" : "상세 패널 펼치기"}
      className={`${ICON_BUTTON} ${detailOpen === 1 ? "text-accent!" : ""}`}
    >
      <PanelIcon width={17} height={17} />
    </button>
  ) : null;
  const showDetail = wide && detailReady && (!graph || detailOpen === 1);

  return (
    <div className="relative flex h-full min-h-0 min-w-0">
      {graph ? <h2 className="sr-only">살펴보기, {url.namespace ? namespaceLabel(url.namespace) : "전체 네임스페이스"}</h2> : null}
      {graph && beside ? (
        <>
          <aside aria-label="리소스" className="h-full shrink-0" style={{ width: wide ? leftW : 280 }}>
            <ResourceList />
          </aside>
          {wide ? <ResizeHandle label="리소스 목록 너비" side="left" width={leftW} min={LEFT.min} max={LEFT.max} onChange={setLeftW} /> : <div className="w-px shrink-0 bg-line" />}
        </>
      ) : null}

      <section className="h-full min-w-0 flex-1 bg-surface">
        {graph ? (
          <Suspense
            fallback={
              <div className="p-4">
                <SkeletonBlock className="h-40 w-full" />
              </div>
            }
          >
            <GraphView lead={listButton} trail={detailButton} />
          </Suspense>
        ) : (
          <div className="@container flex h-full min-h-0 flex-col">
            <FeedTabs value={url.tab === "changes" ? "changes" : "events"} onChange={(tab) => update({ tab, only: "" })} />
            <div className="min-h-0 flex-1">{url.tab === "changes" ? <ChangesFeed /> : <EventsFeed />}</div>
          </div>
        )}
      </section>

      {showDetail ? (
        <>
          <ResizeHandle label="상세 패널 너비" side="right" width={rightW} min={RIGHT.min} max={RIGHT.max} onChange={setRightW} />
          <aside aria-label="리소스 상세" className="slide-in h-full shrink-0" style={{ width: rightW }}>
            <DetailPanel />
          </aside>
        </>
      ) : null}
      {graph && !listBeside && listOpen ? (
        <Drawer label="리소스 목록" side="left" className="w-[min(340px,90vw)]" onClose={closeList}>
          {/* 리소스를 고르면 상세가 열리므로 목록은 닫는다. */}
          <div
            className="h-full"
            onClick={(e) => {
              if (e.target instanceof Element && e.target.closest('[role="option"]')) closeList();
            }}
          >
            <ResourceList />
          </div>
        </Drawer>
      ) : null}
      {!wide && detailReady ? (
        <Drawer label="리소스 상세" side="right" className="w-[min(460px,94vw)]" onClose={closeDetail}>
          <DetailPanel />
        </Drawer>
      ) : null}
    </div>
  );
}
