import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";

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

/** 켜지는 것만 늦춘다 (꺼지는 것은 바로). 처음부터 켜져 있으면 기다리지 않는다. */
export function useDelayedOn(on: boolean, delay: number): boolean {
  const [ready, setReady] = useState(on);
  if (!on && ready) setReady(false);
  useEffect(() => {
    if (!on) return;
    const id = window.setTimeout(() => setReady(true), delay);
    return () => window.clearTimeout(id);
  }, [on, delay]);
  return on && ready;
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

/** 요소의 크기(px). 크기를 아직 모르면 null — 레이아웃이 없는 환경(jsdom)에서는 계속 null 이다. */
export function useElementSize(ref: RefObject<HTMLElement | null>): { width: number; height: number } | null {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (!box) return;
      const next = { width: Math.round(box.width), height: Math.round(box.height) };
      setSize((prev) => (prev && prev.width === next.width && prev.height === next.height ? prev : next));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/** 값이 바뀐 횟수. 처음 그릴 때는 0 이라, 바뀐 순간에만 효과를 주는 데 쓴다. */
export function useChangeCount(value: string): number {
  const [state, setState] = useState({ value, count: 0 });
  if (state.value === value) return state.count;
  const next = { value, count: state.count + 1 };
  setState(next);
  return next.count;
}

/** 입력이 delay 동안 멈춘 뒤의 값. 글자마다 서버에 묻지 않게 한다. */
export function useDebounced<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setSettled(value), delay);
    return () => window.clearTimeout(id);
  }, [value, delay]);
  return settled;
}
