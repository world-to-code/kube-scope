import { useEffect } from "react";

const YAML = "고치던 YAML이 있습니다. 버리고 이동할까요?";

// 고치던 글이나 열어 둔 터미널은 떠나면 사라지므로, 무엇을 물을지만 기억하고 떠나기 전에 묻는다.
const editing = new Map<symbol, string>();

/** 떠나면 사라지는 것이 있는 동안, 새로고침하거나 창을 닫기 전에 브라우저가 묻게 한다. */
export function useUnsaved(dirty: boolean, question = YAML): void {
  useEffect(() => {
    if (!dirty) return;
    const id = Symbol("unsaved");
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    editing.set(id, question);
    window.addEventListener("beforeunload", warn);
    return () => {
      editing.delete(id);
      window.removeEventListener("beforeunload", warn);
    };
  }, [dirty, question]);
}

export const hasUnsaved = (): boolean => editing.size > 0;

/** 떠나도 되는지. 사라지는 것이 있으면 묻는다. */
export const confirmLeave = (): boolean => [...editing.values()].every((question) => window.confirm(question));
