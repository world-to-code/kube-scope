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
    // 먼저 받아(capture) 막는다. 서랍 위에 뜬 창이면 Escape 한 번에 창만 닫힌다
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      closing.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);
  return createPortal(
    <div className="fade-in fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
      <button type="button" tabIndex={-1} aria-hidden="true" className="absolute inset-0 cursor-default" onClick={() => closing.current()} />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} className={`pop-in relative flex max-h-[90vh] w-full ${wide ? "max-w-2xl" : "max-w-lg"} flex-col gap-3 overflow-y-auto rounded-xl border border-line bg-surface p-5 text-sm text-ink shadow-pop outline-none`}>
        <div className="-mt-1 flex items-start justify-between gap-3">
          <h3 className="pt-1 text-base font-bold break-all text-ink">{title}</h3>
          <button type="button" aria-label={`${label} 창 닫기`} onClick={() => closing.current()} className="-mr-2 grid size-8 shrink-0 place-items-center rounded-md text-lg text-ink-3 hover:bg-raised hover:text-ink">
            ×
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/**
 * 창 아래 단추 줄. 오른쪽 끝에 실행 단추가 오고 그 왼쪽에 취소가 온다.
 * 실행 단추를 먼저 적는다 (줄은 오른쪽부터 채운다).
 */
export function DialogActions({ children }: { children: ReactNode }) {
  return <div className="mt-1 flex flex-row-reverse flex-wrap items-center gap-2 border-t border-line pt-4">{children}</div>;
}
