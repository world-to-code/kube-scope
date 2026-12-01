import { useEffect } from "react";

// 고치던 글은 저장하지 않으므로, 있는지만 기억하고 떠나기 전에 묻는다.
const editing = new Set<symbol>();

/** 저장하지 않은 글이 있는 동안, 새로고침하거나 창을 닫기 전에 브라우저가 묻게 한다. */
export function useUnsaved(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const id = Symbol("unsaved");
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    editing.add(id);
    window.addEventListener("beforeunload", warn);
    return () => {
      editing.delete(id);
      window.removeEventListener("beforeunload", warn);
    };
  }, [dirty]);
}

/** 떠나도 되는지. 고치던 글이 있으면 묻는다. */
export const confirmLeave = (): boolean => editing.size === 0 || window.confirm("고치던 YAML이 있습니다. 버리고 이동할까요?");
