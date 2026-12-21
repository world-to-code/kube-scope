import { Suspense, lazy, useCallback, useRef, useState, type KeyboardEvent } from "react";
import { Drawer } from "../../components/Drawer";
import { ListIcon, PanelIcon } from "../../components/icons";
import { ResizeHandle } from "../../components/ResizeHandle";
import { SkeletonBlock } from "../../components/States";
import { useDelayedOn, useMediaQuery, usePanelWidth } from "../../lib/hooks";
import { namespaceLabel } from "../../lib/kinds";
import { useUrlState, type ExplorerTab } from "../../lib/params";
import { ChangesFeed } from "./ChangesFeed";
import { DetailPanel } from "./DetailPanel";
import { EventsFeed } from "./EventsFeed";
import { ResourceList } from "./ResourceList";

// React Flow + ELK 는 그래프 탭을 처음 열 때 받는다.
const GraphView = lazy(() => import("./GraphView"));

const TABS: ReadonlyArray<{ key: ExplorerTab; label: string }> = [
  { key: "graph", label: "관계 그래프" },
  { key: "changes", label: "변화 기록" },
  { key: "events", label: "이벤트" },
];

const LEFT = { min: 280, max: 560, initial: 336 };
const RIGHT = { min: 340, max: 720, initial: 400 };

function Tabs({ active, onChange }: { active: ExplorerTab; onChange: (t: ExplorerTab) => void }) {
  const refs = useRef(new Map<ExplorerTab, HTMLButtonElement>());
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = TABS.findIndex((t) => t.key === active);
    let next: number;
    if (e.key === "ArrowRight") next = (i + 1) % TABS.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    else return;
    e.preventDefault();
    const tab = TABS[next];
    if (!tab) return;
    onChange(tab.key);
    refs.current.get(tab.key)?.focus();
  };
  return (
    <div role="tablist" aria-label="가운데 보기" onKeyDown={onKeyDown} className="flex h-full items-stretch gap-1">
      {TABS.map((t) => {
        const selected = t.key === active;
        return (
          <button
            key={t.key}
            ref={(el) => {
              if (el) refs.current.set(t.key, el);
              else refs.current.delete(t.key);
            }}
            type="button"
            role="tab"
            id={`tab-${t.key}`}
            aria-selected={selected}
            aria-controls="explorer-tabpanel"
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.key)}
            className={`relative px-2.5 text-base whitespace-nowrap sm:px-3.5 focus-visible:outline-offset-[-2px] ${
              selected ? "font-bold text-ink after:absolute after:inset-x-2 after:bottom-0 after:h-[3px] after:rounded-full after:bg-accent" : "font-medium text-ink-2 hover:text-ink"
            }`}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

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
  const showDetail = wide && detailOpen === 1 && detailReady;

  return (
    <div className="relative flex h-full min-h-0 min-w-0">
      <h2 className="sr-only">살펴보기, {url.namespace ? namespaceLabel(url.namespace) : "전체 네임스페이스"}</h2>
      {beside ? (
        <aside aria-label="리소스" className="h-full shrink-0" style={{ width: wide ? leftW : 280 }}>
          <ResourceList />
        </aside>
      ) : null}
      {!beside ? null : wide ? <ResizeHandle label="리소스 목록 너비" side="left" width={leftW} min={LEFT.min} max={LEFT.max} onChange={setLeftW} /> : <div className="w-px shrink-0 bg-line" />}

      <section className="flex h-full min-w-0 flex-1 flex-col bg-surface">
        <div className="flex h-11 shrink-0 items-stretch border-b border-line pr-3 pl-2">
          {listBeside ? (
            <button
              type="button"
              onClick={() => setBesideOpen(beside ? 0 : 1)}
              aria-expanded={beside}
              aria-label={beside ? "리소스 목록 접기" : "리소스 목록 펼치기"}
              title={beside ? "리소스 목록 접기" : "리소스 목록 펼치기"}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center self-center rounded-md text-ink-2 hover:bg-raised hover:text-ink"
            >
              <PanelIcon width={16} height={16} className="-scale-x-100" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setListOpen(true)}
              aria-label="리소스 목록 열기"
              title="리소스 목록"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center self-center rounded-md text-ink hover:bg-raised"
            >
              <ListIcon width={18} height={18} />
            </button>
          )}
          <Tabs active={url.tab} onChange={(tab) => update({ tab }, { replace: false })} />
          {wide ? (
            <button
              type="button"
              onClick={() => setDetailOpen(detailOpen === 1 ? 0 : 1)}
              aria-pressed={detailOpen === 1}
              aria-label={detailOpen === 1 ? "상세 패널 접기" : "상세 패널 펼치기"}
              title={detailOpen === 1 ? "상세 패널 접기" : "상세 패널 펼치기"}
              className={`ml-auto inline-flex h-8 w-8 items-center justify-center self-center rounded-md hover:bg-raised ${detailOpen === 1 ? "text-accent" : "text-ink-3"}`}
            >
              <PanelIcon width={17} height={17} />
            </button>
          ) : null}
        </div>
        <div id="explorer-tabpanel" role="tabpanel" aria-labelledby={`tab-${url.tab}`} className="min-h-0 flex-1">
          {url.tab === "graph" ? (
            <Suspense
              fallback={
                <div className="p-4">
                  <SkeletonBlock className="h-40 w-full" />
                </div>
              }
            >
              <GraphView />
            </Suspense>
          ) : url.tab === "changes" ? (
            <ChangesFeed />
          ) : (
            <EventsFeed />
          )}
        </div>
      </section>

      {showDetail ? (
        <>
          <ResizeHandle label="상세 패널 너비" side="right" width={rightW} min={RIGHT.min} max={RIGHT.max} onChange={setRightW} />
          <aside aria-label="리소스 상세" className="slide-in h-full shrink-0" style={{ width: rightW }}>
            <DetailPanel />
          </aside>
        </>
      ) : null}
      {!listBeside && listOpen ? (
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
