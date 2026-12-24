import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * 가운데 확인 창. 바깥을 누르거나 Esc 로 닫고, 열 때 창에 초점을 두었다가 닫으면 누른 단추로 돌려준다.
 * 되돌리기 어려운 일(지우기, 재시작, 크기 조정)을 하기 전에 화면 가운데에서 한 번 더 묻는다.
 */
export function CenterDialog({ label, title, onClose, children, wide = false }: { label: string; title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  const closing = useRef(onClose);
  useEffect(() => {
    closing.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const before = document.activeElement;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closing.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);
  return createPortal(
    <div className="fade-in fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
      <button type="button" tabIndex={-1} aria-hidden="true" className="absolute inset-0 cursor-default" onClick={() => closing.current()} />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} className={`pop-in relative flex max-h-[90vh] w-full ${wide ? "max-w-2xl" : "max-w-lg"} flex-col gap-3 overflow-y-auto rounded-xl border border-line bg-surface p-5 text-sm text-ink shadow-pop outline-none`}>
        <h3 className="text-base font-bold break-all text-ink">{title}</h3>
        {children}
      </div>
    </div>,
    document.body,
  );
}
