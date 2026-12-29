/**
 * 데모 빌드(`pnpm build:demo`)에서만 불리는 진입점. 백엔드 없이 브라우저 안에서 가짜 클러스터로 답한다.
 * - `/api/*` GET 은 개발용 목 API(web/mock)의 처리기가 그대로 답한다.
 * - 로그인은 아무 값이나 받는다. 아이디만 이 탭에 적어 두고 비밀번호는 버린다.
 * - 그 밖의 바꾸는 요청(POST 등)과 터미널(WebSocket)은 "데모에서는 쓸 수 없음" 으로 거절한다.
 * 일반 빌드에는 들어가지 않는다 (main.tsx 가 `import.meta.env.MODE === "demo"` 일 때만 동적으로 불러온다).
 */
import { createHandlers, MockHttpError } from "../../mock/handlers.ts";
import { buildWorld } from "../../mock/world.ts";

export const DEMO_MESSAGE = "데모에서는 쓸 수 없습니다. 직접 설치해 써 보세요.";

function isApi(url: URL): boolean {
  return url.origin === window.location.origin && url.pathname.startsWith("/api/");
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/** 계산만 하고 아무것도 바꾸지 않아 데모에서도 받는 POST. 본문은 body 파라미터로 넘긴다. */
const PREVIEWS = ["/api/v1/security/reach/preview", "/api/v1/security/reach/test"];

const LOGIN_KEY = "kubescope.demo.login";
const SESSION_MS = 12 * 3600_000;

/** 데모의 로그인. 해당하는 요청이 아니면 null */
function auth(path: string, method: string, body?: unknown): Response | null {
  if (path === "/api/v1/auth/me") {
    const name = sessionStorage.getItem(LOGIN_KEY);
    return json(200, { enabled: true, method: "local", user: name ? { name, groups: [], expiresAt: new Date(Date.now() + SESSION_MS).toISOString() } : null });
  }
  if (method === "POST" && path === "/api/v1/auth/local/login") {
    const { login } = JSON.parse(String(body)) as { login: string };
    sessionStorage.setItem(LOGIN_KEY, login.trim() || "demo");
    return new Response(null, { status: 204 });
  }
  if (method === "POST" && path === "/api/v1/auth/logout") {
    sessionStorage.removeItem(LOGIN_KEY);
    return new Response(null, { status: 204 });
  }
  return null;
}

/** 목 처리기에 묻는다. 처리기는 순수 함수라 브라우저에서도 그대로 돈다. */
export function answer(handle: (path: string, q: URLSearchParams) => unknown, url: URL, method: string, body?: unknown): Response {
  if (method === "POST" && PREVIEWS.includes(url.pathname) && typeof body === "string") {
    url = new URL(url);
    url.searchParams.set("body", body);
  } else if (method !== "GET" && method !== "HEAD") return json(403, { error: { code: "demo_read_only", message: DEMO_MESSAGE } });
  try {
    return json(200, handle(url.pathname, url.searchParams));
  } catch (err) {
    if (err instanceof MockHttpError) return json(err.status, { error: { code: err.code, message: err.message } });
    return json(500, { error: { code: "internal", message: err instanceof Error ? err.message : "알 수 없는 오류" } });
  }
}

/** 터미널 자리에 들어가는 가짜 연결: 열리면 안내 한 줄을 쓰고 끝낸다. */
function demoSocket(): typeof WebSocket {
  const Real = window.WebSocket;
  class DemoSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    binaryType: BinaryType = "arraybuffer";
    onopen: ((e: Event) => void) | null = null;
    onmessage: ((e: MessageEvent) => void) | null = null;
    onclose: ((e: Event) => void) | null = null;
    onerror: ((e: Event) => void) | null = null;
    constructor() {
      super();
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.(new Event("open"));
        this.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ ready: true }) }));
        this.onmessage?.(new MessageEvent("message", { data: new TextEncoder().encode(`\x1b[33m${DEMO_MESSAGE}\x1b[0m\r\n`).buffer }));
      }, 50);
    }
    send(): void {}
    close(): void {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.onclose?.(new Event("close"));
    }
  }
  return new Proxy(Real, {
    construct(target, args: [string | URL, (string | string[])?]) {
      const url = new URL(String(args[0]), window.location.href);
      if (url.host === window.location.host && url.pathname.startsWith("/api/")) return new DemoSocket() as unknown as WebSocket;
      return new target(...args);
    },
  });
}

function banner(): void {
  const el = document.createElement("div");
  el.setAttribute("role", "note");
  el.style.cssText =
    "position:fixed;right:12px;bottom:12px;z-index:9999;padding:8px 12px;border-radius:8px;font:13px/1.4 system-ui,sans-serif;" +
    "background:#1e293b;color:#f8fafc;box-shadow:0 4px 16px rgba(0,0,0,.25);max-width:320px";
  const home = new URL("..", new URL(import.meta.env.BASE_URL, window.location.href)).href;
  el.innerHTML = `<strong>데모</strong> · 가짜 클러스터를 보여 줍니다. 바꾸는 동작과 터미널은 막혀 있습니다. <a href="${home}" style="color:#93c5fd">소개로 돌아가기</a>`;
  document.body.appendChild(el);
}

export function installDemo(): void {
  const handle = createHandlers(buildWorld(Date.now()));
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : null;
    const url = new URL(req ? req.url : String(input), window.location.href);
    if (!isApi(url)) return realFetch(input, init);
    const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
    return auth(url.pathname, method, init?.body) ?? answer(handle, url, method, init?.body);
  };
  window.WebSocket = demoSocket();
  banner();
}
