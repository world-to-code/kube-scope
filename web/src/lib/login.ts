import { API_BASE } from "../api/client";

/** 로그인한 뒤 보던 화면으로 돌아오는 주소. 실패 이유(login)는 빼서 다시 나오지 않게 한다. */
export function loginHref(pathname: string, search: string): string {
  const sp = new URLSearchParams(search);
  sp.delete("login");
  const qs = sp.toString();
  return `${API_BASE}/auth/login?${new URLSearchParams({ next: pathname + (qs ? `?${qs}` : "") }).toString()}`;
}
