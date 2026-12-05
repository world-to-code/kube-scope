/**
 * 웹 서버 접근 로그 한 줄 → 요청. 파드 로그(쿠버네티스 API, 줄마다 앞에 RFC3339 시각)에서 읽는다.
 * 네트워크 플러그인(Cilium·Hubble 등)이나 로그 수집기 없이, 웹 서버가 표준 출력에 남기는 흔한 모양을 알아본다:
 * - Common/Combined (nginx·apache): `1.2.3.4 - - [05/Dec/2026:13:06:57 +0000] "GET /a HTTP/1.1" 200 12 "ref" "ua"`
 * - uvicorn·gunicorn 계열: `INFO:     10.0.0.1:5000 - "GET /a?x=1 HTTP/1.1" 200 OK`
 * - Envoy·Istio 사이드카(istio-proxy) 기본 형식과 JSON(method, path, response_code, downstream_remote_address, user_agent)
 * - Linkerd 프록시(linkerd-proxy) 접근 로그: apache 형식(`10.0.0.1:5000 - - [2026-12-05T13:06:57Z] "GET ..." 200 ...`)과 JSON(`client.addr`, uri, status)
 * - JSON: Caddy(`request.method`·`request.uri`·`status`) 와 흔한 키(method, path|uri|url, status|code, remote_addr|client_ip …)
 * 모르는 줄은 버린다. 요청 내용은 밖에서 온 글이다: 화면에 글로만 보인다.
 */
export interface WebRequest {
  at: number;
  method: string;
  path: string;
  status: number | null;
  client: string;
  agent: string;
  raw: string;
}

const METHODS = "GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|CONNECT|TRACE|PROPFIND";
const REQUEST = new RegExp(`"(${METHODS}) (\\S+)(?: HTTP/[\\d.]+)?" (\\d{3})`);
const COMBINED_IP = /^(\S+) \S+ \S+ \[/;
const UVICORN_IP = /(?:^|\s)(\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:]+\]):\d+ - "/i;
const COMBINED_AGENT = /" \d{3} \S+ "[^"]*" "([^"]*)"/;
// Envoy(Istio 사이드카) 기본 형식: "GET /a HTTP/1.1" 200 - via_upstream - "-" 0 12 3 2 "XFF" "UA" "요청 ID" "호스트" "업스트림"
const ENVOY = /" \d{3} \S+ \S+ \S+ "[^"]*" \d+ \d+ \d+ \S+ "([^"]*)" "([^"]*)"/;
const MAX_TEXT = 300;

const clip = (s: string) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s);

function str(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

function fromJson(o: Record<string, unknown>): Omit<WebRequest, "at" | "raw"> | null {
  const req = (typeof o.request === "object" && o.request !== null ? o.request : {}) as Record<string, unknown>;
  const method = str(req.method ?? o.method ?? o.http_method ?? o.request_method).toUpperCase();
  const path = str(req.uri ?? o.path ?? o.uri ?? o.url ?? o.request_uri);
  if (!new RegExp(`^(${METHODS})$`).test(method) || path === "") return null;
  const code = Number(o.status ?? o.status_code ?? o.code ?? o.response_status ?? o.response_code);
  const headers = (typeof req.headers === "object" && req.headers !== null ? req.headers : {}) as Record<string, unknown>;
  const ua = headers["User-Agent"] ?? headers["user-agent"];
  return {
    method,
    path: clip(path),
    status: Number.isInteger(code) && code >= 100 && code < 600 ? code : null,
    client: str(req.client_ip ?? req.remote_ip ?? o.client_ip ?? o.remote_addr ?? o.remote_ip ?? o.ip ?? o.x_forwarded_for ?? o.downstream_remote_address ?? o["client.addr"]).replace(/:\d+$/, ""),
    agent: clip(Array.isArray(ua) ? str(ua[0]) : str(ua ?? o.user_agent ?? o.http_user_agent)),
  };
}

/** 줄 하나. 앞의 시각(쿠버네티스가 붙인 것)이 없으면 null. */
export function parseAccessLine(line: string): WebRequest | null {
  const sp = line.indexOf(" ");
  if (sp < 0) return null;
  const at = Date.parse(line.slice(0, sp));
  if (Number.isNaN(at)) return null;
  const body = line.slice(sp + 1).trim();
  if (body.startsWith("{")) {
    try {
      const o: unknown = JSON.parse(body);
      if (typeof o !== "object" || o === null) return null;
      const r = fromJson(o as Record<string, unknown>);
      return r ? { ...r, at, raw: clip(body) } : null;
    } catch {
      return null;
    }
  }
  const m = REQUEST.exec(body);
  if (!m) return null;
  const envoy = ENVOY.exec(body);
  const xff = envoy?.[1] && envoy[1] !== "-" ? (envoy[1].split(",")[0] ?? "").trim() : "";
  const client = (COMBINED_IP.exec(body)?.[1]?.replace(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/, "$1") ?? UVICORN_IP.exec(body)?.[1] ?? xff);
  const agent = envoy ? (envoy[2] === "-" ? "" : (envoy[2] ?? "")) : (COMBINED_AGENT.exec(body)?.[1] ?? "");
  return { at, method: m[1] ?? "", path: clip(m[2] ?? ""), status: Number(m[3]), client, agent: clip(agent), raw: clip(body) };
}

/** 로그 글 전체에서 [from, to] 의 요청. 오래된 것부터. */
export function webRequests(text: string, from: number, to: number): WebRequest[] {
  const out: WebRequest[] = [];
  for (const line of text.split("\n")) {
    const r = parseAccessLine(line);
    if (r && r.at >= from && r.at <= to) out.push(r);
  }
  return out.sort((a, b) => a.at - b.at);
}
