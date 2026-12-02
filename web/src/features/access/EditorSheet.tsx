import { useEffect, useRef, type ReactNode } from "react";

/**
 * 권한 편집기를 넓게 여는 창. 화면 위에 띄워서 목록 옆의 좁은 칸에 갇히지 않게 한다.
 * Escape 나 바깥을 누르면 닫고, 닫으면 연 단추로 초점을 돌려준다.
 */
export function EditorSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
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
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-ink/40 p-2 sm:p-6">
      <button type="button" tabIndex={-1} aria-label={`${title} 닫기`} className="fixed inset-0 cursor-default" onClick={onClose} />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} className="relative w-full max-w-5xl overflow-hidden rounded-xl border border-line bg-raised shadow-pop outline-none">
        <div className="flex items-center justify-between gap-2 border-b border-line bg-surface px-5 py-3">
          <h3 className="text-base font-bold text-ink">{title}</h3>
          <button type="button" onClick={onClose} aria-label="닫기" className="grid size-8 place-items-center rounded-md text-lg text-ink-2 hover:bg-raised">
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
