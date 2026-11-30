// 개요의 "방금 일어난 일" 에서 확인하고 숨긴 항목. 이 브라우저에만 남고(기록은 지우지 않는다) 7일이 지나면 잊는다.
const KEY = "kubescope.overview.dismissed.v1";
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

export type Dismissed = Readonly<Record<string, number>>;

export function loadDismissed(now: number = Date.now()): Dismissed {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof v === "number" && now - v < KEEP_MS) out[k] = v;
    return out;
  } catch {
    return {};
  }
}

export function saveDismissed(d: Dismissed): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(d));
  } catch {
    // 저장하지 못하면 이번 화면에서만 숨겨진다
  }
}

export function dismiss(d: Dismissed, keys: readonly string[], now: number = Date.now()): Dismissed {
  const out: Record<string, number> = { ...d };
  for (const k of keys) out[k] = now;
  return out;
}
