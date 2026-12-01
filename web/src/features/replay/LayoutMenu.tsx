import { useEffect, useRef, useState } from "react";
import { GearIcon } from "../../components/icons";
import { PANEL_HINT, PANEL_IDS, PANEL_TITLE, type PanelId } from "./layout";

/**
 * 화면 구성: 어떤 패널을 보일지 고르고, 배치를 기본으로 되돌린다.
 * 체크를 끄면 그 패널이 닫히고, 켜면 기본 자리에 다시 놓인다.
 */
export function LayoutMenu({
  open,
  notes,
  onToggle,
  onReset,
}: {
  /** 지금 열려 있는 패널 */
  open: ReadonlySet<PanelId>;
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
        aria-label="화면 구성"
        title="화면 구성 — 보일 패널 고르기"
        aria-haspopup="dialog"
        aria-expanded={shown}
        onClick={() => setShown(!shown)}
        className={`inline-flex h-9 w-9 items-center justify-center rounded-md border border-line-strong hover:bg-raised ${shown ? "bg-accent-soft text-accent" : "bg-surface text-ink"}`}
      >
        <GearIcon width={17} height={17} />
      </button>
      {shown ? (
        <div role="dialog" aria-label="화면 구성" className="rise-in absolute top-full right-0 z-50 mt-1.5 w-[320px] rounded-lg border border-line-strong bg-surface p-2 shadow-[var(--shadow-pop)]">
          <p className="px-2 pt-1.5 pb-1 text-xs font-semibold text-ink-3">보일 패널</p>
          <ul>
            {PANEL_IDS.map((id, i) => (
              <li key={id}>
                <label className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 hover:bg-raised">
                  <input ref={i === 0 ? firstRef : undefined} type="checkbox" className="mt-[3px] h-4 w-4 shrink-0 accent-[var(--accent)]" checked={open.has(id)} onChange={(e) => onToggle(id, e.target.checked)} />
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
            <li>
              <label className="flex items-start gap-2.5 rounded-md px-2 py-1.5 opacity-60">
                <input type="checkbox" className="mt-[3px] h-4 w-4 shrink-0" checked={false} disabled readOnly />
                <span className="min-w-0">
                  <span className="flex items-baseline gap-2 text-sm font-semibold text-ink">
                    로그
                    <span className="rounded-full border border-line-strong px-1.5 text-xs font-medium text-ink-2">준비 중</span>
                  </span>
                  <span className="block text-xs text-ink-3">로그는 아직 수집하지 않습니다</span>
                </span>
              </label>
            </li>
          </ul>
          <p className="mt-1 border-t border-line px-2 pt-2.5 text-xs text-ink-2">패널은 제목을 끌어 다른 패널의 위·아래·옆이나 탭으로 옮기고, 패널 사이의 경계선을 끌어 크기를 바꿉니다.</p>
          <div className="px-2 pt-2.5 pb-1.5">
            <button type="button" onClick={onReset} className="inline-flex h-8 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised">
              기본 배치로 되돌리기
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
