import { useEffect, useRef, type ReactNode } from "react";

/**
 * 좁은 화면에서 옆에서 열리는 패널. 바깥을 누르거나 Escape 를 누르면 닫힌다.
 * 열면 초점이 패널로 가고, 닫으면 열기 전의 자리로 돌아간다. 부모가 relative 여야 하고, 부모 안의 나머지를 가린다.
 */
export function Drawer({ label, side, className, onClose, children }: { label: string; side: "left" | "right"; className: string; onClose: () => void; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    // 가려진 화면에는 Tab 으로도 갈 수 없게 한다. 이미 막혀 있던 것은 닫을 때 풀지 않는다.
    const behind = [...(root.current?.parentElement?.children ?? [])].filter((el) => el !== root.current && !el.hasAttribute("inert"));
    for (const el of behind) el.setAttribute("inert", "");
    panel.current?.focus();
    return () => {
      for (const el of behind) el.removeAttribute("inert");
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 여러 패널이 열려 있으면 맨 위의 것만 닫는다.
      if (e.key !== "Escape" || e.defaultPrevented || root.current?.closest("[inert]")) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div ref={root} className={`absolute inset-0 z-30 flex ${side === "right" ? "justify-end" : ""}`}>
      <button type="button" tabIndex={-1} aria-label={`${label} 닫기`} className="fade-in absolute inset-0 cursor-default bg-ink/30" onClick={onClose} />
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
