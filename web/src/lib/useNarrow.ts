import { useEffect, useState } from "react";

/** ref 를 단 요소의 너비가 limit 보다 좁은지. 화면 너비가 아니라 실제로 남은 자리를 본다 (옆의 패널이 열리면 좁아진다). */
export function useNarrow(limit: number): [(el: HTMLElement | null) => void, boolean] {
  const [el, ref] = useState<HTMLElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setNarrow(entry.contentRect.width < limit);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [el, limit]);
  return [ref, narrow];
}

/** 변화 기록과 이벤트의 줄을 세 줄로 나누는 너비와, 그때의 줄 높이 */
export const NARROW_FEED = 720;
export const NARROW_ROW = 96;
