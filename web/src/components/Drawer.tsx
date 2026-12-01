import { useEffect, useRef, type ReactNode } from "react";

/**
 * 좁은 화면에서 옆에서 열리는 패널. 바깥을 누르거나 Escape 를 누르면 닫힌다.
 * 열면 초점이 패널로 가고, 닫으면 열기 전의 자리로 돌아간다. 부모가 relative 여야 한다.
 */
export function Drawer({ label, side, className, onClose, children }: { label: string; side: "left" | "right"; className: string; onClose: () => void; children: ReactNode }) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    panel.current?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className={`absolute inset-0 z-30 flex ${side === "right" ? "justify-end" : ""}`}>
      <button type="button" tabIndex={-1} aria-label={`${label} 닫기`} className="absolute inset-0 cursor-default bg-ink/30" onClick={onClose} />
      <aside
        ref={panel}
        role="dialog"
        aria-label={label}
        tabIndex={-1}
        className={`relative h-full border-line shadow-pop outline-none ${side === "right" ? "slide-in border-l" : "slide-in-left border-r"} ${className}`}
      >
        {children}
      </aside>
    </div>
  );
}
