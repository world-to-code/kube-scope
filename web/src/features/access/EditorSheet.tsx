import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * 권한 편집기를 넓게 여는 창. body 에 바로 그려서 화면의 스크롤 칸이나 애니메이션 안에 갇히지 않게 한다.
 * 창의 높이는 화면에 맞추고 안쪽만 스크롤한다 (요약 칸이 따라 내려온다).
 * Escape 나 바깥을 누르면 닫고, 닫으면 연 단추로 초점을 돌려준다.
 */
export function EditorSheet({ title, onClose, children, size = "lg" }: { title: string; onClose: () => void; children: ReactNode; size?: "md" | "lg" }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      // 편집기 안의 추천 목록 등이 먼저 Escape 를 쓴다.
      if (e.key !== "Escape" || e.defaultPrevented) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, [onClose]);
  return createPortal(
    <div className="fade-in fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-2 sm:p-6">
      <button type="button" tabIndex={-1} aria-label={`${title} 닫기`} className="absolute inset-0 cursor-default" onClick={onClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`pop-in relative flex max-h-full w-full ${size === "md" ? "max-w-2xl" : "max-w-6xl"} flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-pop outline-none`}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-surface px-6 py-3.5">
          <h3 className="text-base font-bold text-ink">{title}</h3>
          <button type="button" onClick={onClose} aria-label="닫기" className="grid size-8 place-items-center rounded-md text-lg text-ink-2 hover:bg-raised">
            ×
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
