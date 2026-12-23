/**
 * 배포가 바뀌면 열려 있던 탭은 옛 index 를 들고 있어, 처음 여는 화면의 파일(이름에 해시가 붙은 것)이 404 가 된다.
 * 그런 오류면 새 버전을 받도록 한 번 다시 불러온다. 다시 불러와도 같은 오류면(진짜 장애) 되풀이하지 않는다.
 */
const STALE = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i;
const KEY = "kubescope-stale-reload";
const GAP_MS = 30_000;

export function isStaleChunk(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return STALE.test(message);
}

/** 최근에 같은 까닭으로 다시 불러오지 않았으면 다시 불러오고 true. */
export function reloadOnce(now = Date.now(), reload = () => window.location.reload()): boolean {
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? "0") || 0;
    if (now - last < GAP_MS) return false;
    sessionStorage.setItem(KEY, String(now));
  } catch {
    return false;
  }
  reload();
  return true;
}
