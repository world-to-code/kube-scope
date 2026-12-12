const KEY = "kubescope.invite";
const INVITE_PATH = `${import.meta.env.BASE_URL}invite`;

/**
 * 초대 링크(/invite#값)로 들어왔으면 값을 이 탭에만 잠깐 두고 주소에서 지운다.
 * 로그인하러 다녀오면 # 뒤가 사라지고, 주소에 남겨 두면 방문 기록에 남기 때문이다.
 */
export function captureInvite(): void {
  const { pathname, hash } = window.location;
  if (pathname !== INVITE_PATH) return;
  try {
    if (hash.length > 1) sessionStorage.setItem(KEY, hash.slice(1));
  } catch {
    return; // 저장하지 못하면 주소에 남겨 둔다. 로그인한 뒤 링크를 다시 열면 된다.
  }
  window.history.replaceState(null, "", import.meta.env.BASE_URL);
}

export function pendingInvite(): string | null {
  try {
    return sessionStorage.getItem(KEY) ?? (window.location.pathname === INVITE_PATH ? window.location.hash.slice(1) || null : null);
  } catch {
    return window.location.pathname === INVITE_PATH ? window.location.hash.slice(1) || null : null;
  }
}

export function clearInvite(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // 저장소를 쓸 수 없으면 지울 것도 없다.
  }
}
