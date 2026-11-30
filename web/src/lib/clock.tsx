import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

const TICK_MS = 10_000;
const quantize = (ms: number) => Math.floor(ms / TICK_MS) * TICK_MS;

const ClockContext = createContext<number | null>(null);

/**
 * 10초마다 한 번 움직이는 "지금". 상대 시간 표시와 시간 막대의 창이 이 값을 쓴다.
 * 과거 시점을 보는 동안(frozen)은 멈춰서 화면이 움직이지 않는다.
 */
export function ClockProvider({ frozen, children }: { frozen: boolean; children: ReactNode }) {
  const [now, setNow] = useState(() => quantize(Date.now()));
  useEffect(() => {
    if (frozen) return;
    // 탭이 가려져 있는 동안은 쉬고, 다시 보이면 바로 맞춘다.
    const tick = () => {
      if (document.visibilityState !== "hidden") setNow(quantize(Date.now()));
    };
    tick();
    const id = window.setInterval(tick, TICK_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [frozen]);
  return <ClockContext.Provider value={now}>{children}</ClockContext.Provider>;
}

const FALLBACK_NOW = quantize(Date.now());

// eslint-disable-next-line react-refresh/only-export-components
export function useNow(): number {
  return useContext(ClockContext) ?? FALLBACK_NOW;
}
