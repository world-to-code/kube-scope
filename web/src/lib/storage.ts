import { useCallback, useMemo, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** localStorage 에 기억하는 켬/끔 값. 저장이 막혀 있으면 기본값으로 동작한다. */
export function useStoredFlag(key: string, fallback: boolean): [boolean, (v: boolean) => void] {
  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );
  const value = raw === null ? fallback : raw === "1";
  const set = useCallback(
    (v: boolean) => {
      try {
        localStorage.setItem(key, v ? "1" : "0");
      } catch {
        // 무시
      }
      listeners.forEach((l) => l());
    },
    [key],
  );
  return [value, set];
}

/** localStorage 에 기억하는 이름의 집합 (접어 둔 묶음 등). 깨진 값은 빈 집합으로 본다. */
export function useStoredSet(key: string): [ReadonlySet<string>, (name: string) => void, (names: readonly string[]) => void] {
  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );
  const value = useMemo<ReadonlySet<string>>(() => {
    try {
      const parsed: unknown = JSON.parse(raw ?? "[]");
      return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []);
    } catch {
      return new Set<string>();
    }
  }, [raw]);
  const set = useCallback(
    (names: readonly string[]) => {
      try {
        localStorage.setItem(key, JSON.stringify([...new Set(names)]));
      } catch {
        // 무시
      }
      listeners.forEach((l) => l());
    },
    [key],
  );
  const toggle = useCallback((name: string) => set(value.has(name) ? [...value].filter((v) => v !== name) : [...value, name]), [set, value]);
  return [value, toggle, set];
}

/** 이 브라우저에 저장한 값 중 이름이 주어진 말로 시작하는 것의 열쇠. */
export function storedKeys(prefixes: readonly string[]): string[] {
  try {
    return Object.keys(localStorage).filter((k) => prefixes.some((p) => k.startsWith(p)));
  } catch {
    return [];
  }
}

/** 저장한 값을 지워 기본값으로 되돌린다. 지운 개수를 돌려준다. */
export function clearStored(prefixes: readonly string[]): number {
  const keys = storedKeys(prefixes);
  for (const k of keys) {
    try {
      localStorage.removeItem(k);
    } catch {
      // 무시
    }
  }
  listeners.forEach((l) => l());
  return keys.length;
}

/** localStorage 에 기억한 문자열 목록. 없거나 읽을 수 없으면 null. */
export function recallList(key: string): string[] | null {
  try {
    const v: unknown = JSON.parse(read(key) ?? "null");
    return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null;
  } catch {
    return null;
  }
}

export function rememberList(key: string, list: readonly string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // 무시
  }
}

/** localStorage 에 기억하는 문자열 하나. 없거나 읽을 수 없으면 null, null 을 넣으면 지운다. */
export function useStoredText(key: string): [string | null, (v: string | null) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );
  const set = useCallback(
    (v: string | null) => {
      try {
        if (v === null) localStorage.removeItem(key);
        else localStorage.setItem(key, v);
      } catch {
        // 무시
      }
      listeners.forEach((l) => l());
    },
    [key],
  );
  return [value, set];
}
