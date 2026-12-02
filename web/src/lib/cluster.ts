import { useSyncExternalStore } from "react";

const KEY = "kubescope.cluster";
const NAME = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;

/**
 * 보고 있는 다른 클러스터. 빈 값은 이 KubeScope 가 설치된 클러스터다.
 * 탭마다 따로 기억한다 (새 탭은 늘 자기 클러스터에서 시작한다). 주소의 ?cluster= 로도 열 수 있다.
 */
let current = "";
const listeners = new Set<() => void>();

function load(): string {
  try {
    const v = sessionStorage.getItem(KEY) ?? "";
    return NAME.test(v) ? v : "";
  } catch {
    return "";
  }
}

/** 시작할 때 한 번: 주소의 ?cluster= 를 옮겨 담고 주소에서는 지운다 (화면 상태 파라미터와 섞이지 않게). */
export function captureCluster(): void {
  current = load();
  const url = new URL(window.location.href);
  const v = url.searchParams.get("cluster");
  if (v === null) return;
  url.searchParams.delete("cluster");
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  setCluster(NAME.test(v) ? v : "");
}

export function getCluster(): string {
  return current;
}

/** 다른 클러스터로 바꾼다. 빈 값이면 자기 클러스터. 부른 쪽이 캐시를 비운다. */
export function setCluster(id: string): void {
  if (id !== "" && !NAME.test(id)) return;
  current = id;
  try {
    if (id) sessionStorage.setItem(KEY, id);
    else sessionStorage.removeItem(KEY);
  } catch {
    // 기억하지 못하면 새로고침할 때 자기 클러스터로 돌아간다.
  }
  for (const l of listeners) l();
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

/** 고른 다른 클러스터 (빈 값 = 자기 클러스터). */
export function useCluster(): string {
  return useSyncExternalStore(subscribe, getCluster, () => "");
}
