import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

/** 값이 delay 동안 안 바뀌면 그때 반영한다. */
export function useDebouncedCallback<A extends unknown[]>(fn: (...args: A) => void, delay: number): (...args: A) => void {
  const fnRef = useRef(fn);
  const timer = useRef<number | null>(null);
  useEffect(() => {
    fnRef.current = fn;
  });
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  return useCallback(
    (...args: A) => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = null;
        fnRef.current(...args);
      }, delay);
    },
    [delay],
  );
}

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      if (typeof window.matchMedia !== "function") return () => undefined;
      const mq = window.matchMedia(query);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => (typeof window.matchMedia === "function" ? window.matchMedia(query).matches : true),
    () => true,
  );
}

function readNumber(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

/** 끌어서 바꾸는 패널 너비. localStorage 에 기억한다. */
export function usePanelWidth(key: string, initial: number, min: number, max: number): [number, (w: number) => void] {
  const [width, setWidth] = useState(() => Math.min(max, Math.max(min, readNumber(key, initial))));
  const set = useCallback(
    (w: number) => {
      const next = Math.round(Math.min(max, Math.max(min, w)));
      setWidth(next);
      try {
        localStorage.setItem(key, String(next));
      } catch {
        // 저장 실패는 무시한다.
      }
    },
    [key, min, max],
  );
  return [width, set];
}
