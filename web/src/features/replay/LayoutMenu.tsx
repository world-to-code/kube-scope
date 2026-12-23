import { useEffect, useRef, useState } from "react";
import { GearIcon } from "../../components/icons";
import { PANEL_HINT, PANEL_IDS, PANEL_TITLE, type PanelId } from "./layout";

/**
 * 재연 설정: 조용한 구간을 건너뛸지, 어떤 패널을 보일지 고르고 배치를 기본으로 되돌린다.
 * 체크를 끄면 그 패널이 닫히고, 켜면 기본 자리에 다시 놓인다.
 */
export function LayoutMenu({
  open,
  dock,
  skipQuiet,
  onSkipQuiet,
  notes,
  onToggle,
  onReset,
  free,
}: {
  /** 넓은 화면에서 패널을 끌어 배치할지 (끄면 정해진 칸 배치) */
  free?: { on: boolean; set: (on: boolean) => void };
  /** 지금 열려 있는 패널 */
  open: ReadonlySet<PanelId>;
  /** 패널을 끌어 배치하는 화면인가. 한 줄로 쌓은 화면에는 고를 패널이 없다 */
  dock: boolean;
  skipQuiet: boolean;
  onSkipQuiet: (on: boolean) => void;
  /** 패널 이름 옆에 붙일 짧은 말 (예: 경고 건수) */
  notes?: Partial<Record<PanelId, string>>;
  onToggle: (id: PanelId, on: boolean) => void;
  onReset: () => void;
}) {
  const [shown, setShown] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const firstRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!shown) return;
    firstRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setShown(false);
      buttonRef.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Node && rootRef.current?.contains(e.target)) return;
      setShown(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [shown]);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        aria-label="재연 설정"
        title="재연 설정"
        aria-haspopup="dialog"
        aria-expanded={shown}
        onClick={() => setShown(!shown)}
        className={`inline-flex h-9 w-9 items-center justify-center rounded-md border border-line-strong hover:bg-raised ${shown ? "bg-accent-soft text-accent" : "bg-surface text-ink"}`}
      >
        <GearIcon width={17} height={17} />
      </button>
      {shown ? (
        <div role="dialog" aria-label="재연 설정" className="pop-in absolute top-full right-0 z-50 mt-1.5 w-[320px] rounded-lg border border-line-strong bg-surface p-2 shadow-[var(--shadow-pop)]">
          <label className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 hover:bg-raised">
            <input ref={firstRef} type="checkbox" className="mt-[3px] h-4 w-4 shrink-0 accent-[var(--accent)]" checked={skipQuiet} onChange={(e) => onSkipQuiet(e.target.checked)} />
            <span>
              <span className="block text-sm font-semibold text-ink">조용한 구간 건너뛰기</span>
              <span className="block text-xs text-ink-3">아무 일도 없는 동안은 다음 일까지 빨리 감기</span>
            </span>
          </label>
          {free ? (
            <label className="mt-1 flex cursor-pointer items-start gap-2.5 rounded-md border-t border-line px-2 pt-2.5 pb-1.5 hover:bg-raised">
              <input type="checkbox" className="mt-[3px] h-4 w-4 shrink-0 accent-[var(--accent)]" checked={free.on} onChange={(e) => free.set(e.target.checked)} />
              <span>
                <span className="block text-sm font-semibold text-ink">패널을 끌어 배치하기</span>
                <span className="block text-xs text-ink-3">끄면 관계 · Pod 별 생애 · 이 시각의 상태 · 단계 기록을 정해진 칸에 둡니다</span>
              </span>
            </label>
          ) : null}
          {dock ? (
            <>
              <p className="mt-1 border-t border-line px-2 pt-2.5 pb-1 text-xs font-semibold text-ink-3">보일 패널</p>
              <ul>
                {PANEL_IDS.map((id) => (
                  <li key={id}>
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 hover:bg-raised">
                      <input type="checkbox" className="mt-[3px] h-4 w-4 shrink-0 accent-[var(--accent)]" checked={open.has(id)} onChange={(e) => onToggle(id, e.target.checked)} />
                      <span className="min-w-0">
                        <span className="flex items-baseline gap-2 text-sm font-semibold text-ink">
                          {PANEL_TITLE[id]}
                          {notes?.[id] ? <span className="tnum text-xs font-semibold text-st-degraded">{notes[id]}</span> : null}
                        </span>
                        <span className="block text-xs text-ink-3">{PANEL_HINT[id]}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              <p className="mt-1 border-t border-line px-2 pt-2.5 text-xs text-ink-2">패널은 제목을 끌어 다른 패널의 위·아래·옆이나 탭으로 옮기고, 패널 사이의 경계선을 끌어 크기를 바꿉니다.</p>
              <div className="px-2 pt-2.5 pb-1.5">
                <button type="button" onClick={onReset} className="inline-flex h-8 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised">
                  기본 배치로 되돌리기
                </button>
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
