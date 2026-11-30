import { useSyncExternalStore } from "react";

/** 자동 갱신 주기. 상단 바에서 고르고 localStorage 에 기억한다. LIVE 의 모든 폴링이 이 값 하나에서 나온다. */
export type RefreshKey = "off" | "5s" | "10s" | "30s" | "1m" | "5m";

export const REFRESH_OPTIONS: ReadonlyArray<{ key: RefreshKey; label: string; ms: number | null }> = [
  { key: "off", label: "끔", ms: null },
  { key: "5s", label: "5초", ms: 5_000 },
  { key: "10s", label: "10초", ms: 10_000 },
  { key: "30s", label: "30초", ms: 30_000 },
  { key: "1m", label: "1분", ms: 60_000 },
  { key: "5m", label: "5분", ms: 300_000 },
];
export const DEFAULT_REFRESH: RefreshKey = "10s";
const STORAGE_KEY = "kubescope.refresh";
/** 느린 묶음(네임스페이스, 메타, 시간 기록)의 최소 주기. */
export const SLOW_FLOOR_MS = 30_000;

export function isRefreshKey(v: unknown): v is RefreshKey {
  return REFRESH_OPTIONS.some((o) => o.key === v);
}

export function refreshMs(key: RefreshKey): number | null {
  return REFRESH_OPTIONS.find((o) => o.key === key)?.ms ?? null;
}

/**
 * 질의 하나의 refetchInterval.
 * - 과거 시점(at)을 보는 중이거나 "끔" 이면 false (폴링 없음).
 * - fast: 목록, 그래프, 변화, 이벤트, 상세 — 고른 주기 그대로.
 * - slow: 네임스페이스, 메타, 시간 기록 — max(고른 주기, 30초).
 */
export function pollInterval(key: RefreshKey, at: string | null, tier: "fast" | "slow"): number | false {
  if (at !== null) return false;
  const ms = refreshMs(key);
  if (ms === null) return false;
  return tier === "fast" ? ms : Math.max(ms, SLOW_FLOOR_MS);
}

/** 화면 아래 LIVE 띠에 쓰는 말. */
export function refreshLabel(key: RefreshKey): string {
  const opt = REFRESH_OPTIONS.find((o) => o.key === key);
  return !opt || opt.ms === null ? "자동 갱신 꺼짐" : `${opt.label}마다 갱신`;
}

// ---- 저장소 (컴포넌트 밖의 질의 옵션에서도 읽어야 해서 모듈 수준에 둔다) ----

function load(): RefreshKey {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return isRefreshKey(raw) ? raw : DEFAULT_REFRESH;
  } catch {
    return DEFAULT_REFRESH;
  }
}

let current: RefreshKey | null = null;
/** 시간 기록 창의 기준 시각. 수동 새로고침과 주기 변경 때 지금으로 당긴다. */
// 화면의 시계(10초 단위)와 같은 눈금에 맞춰, 창의 경계가 초 단위로 어긋나지 않게 한다.
const stamp = () => Math.floor(Date.now() / 10_000) * 10_000;
let anchor = stamp();
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
const emit = () => listeners.forEach((l) => l());

export function getRefresh(): RefreshKey {
  current ??= load();
  return current;
}

export function setRefresh(key: RefreshKey): void {
  current = key;
  anchor = stamp();
  try {
    localStorage.setItem(STORAGE_KEY, key);
  } catch {
    // 저장이 막혀 있으면 이번 세션에서만 유지한다.
  }
  emit();
}

/** 수동 새로고침: 시간 기록 창을 지금으로 당긴다. */
export function bumpRefreshAnchor(): void {
  anchor = stamp();
  emit();
}

/** 시험용: 저장소에서 다시 읽게 한다. */
export function resetRefreshForTest(): void {
  current = null;
  anchor = stamp();
  emit();
}

export function useRefreshSetting(): RefreshKey {
  return useSyncExternalStore(subscribe, getRefresh, () => DEFAULT_REFRESH);
}

export function useRefreshAnchor(): number {
  return useSyncExternalStore(
    subscribe,
    () => anchor,
    () => anchor,
  );
}

/**
 * 시간 기록 창의 "지금". 느린 주기의 경계에서만 움직이고, 자동 갱신이 꺼져 있으면 마지막 새로고침 시각에 멈춘다.
 * (창이 곧 질의 키라서, 이 값이 움직일 때만 /timeline 을 다시 묻는다.)
 */
export function timelineNow(key: RefreshKey, now: number, anchorMs: number): number {
  const ms = refreshMs(key);
  if (ms === null) return anchorMs;
  const slow = Math.max(ms, SLOW_FLOOR_MS);
  return Math.max(anchorMs, Math.floor(now / slow) * slow);
}

/** 상단 바의 "방금 갱신 / N초 전 갱신". */
export function formatUpdated(updatedAt: number, now: number): string {
  if (updatedAt <= 0) return "아직 받은 데이터 없음";
  const sec = Math.max(0, Math.floor((now - updatedAt) / 1000));
  if (sec < 5) return "방금 갱신";
  if (sec < 60) return `${sec}초 전 갱신`;
  if (sec < 3600) return `${Math.floor(sec / 60)}분 전 갱신`;
  return `${Math.floor(sec / 3600)}시간 전 갱신`;
}

