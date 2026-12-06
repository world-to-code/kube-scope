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

const MONTHS: Record<string, string> = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };
const CLF_TIME = /\[(\d{2})\/([A-Z][a-z]{2})\/(\d{4}):(\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})\]/;
const ISO_TIME = /\[(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2}))\]/;
// 줄이 써진 시각보다 이만큼까지 앞선 요청 시각만 믿는다 (긴 요청, 시계 차이)
const MAX_LAG = 5 * 60_000;

/** 줄 안의 요청 시각: nginx·apache 의 %t 는 요청을 받은 때다. 없으면 null. */
function requestTime(body: string, o: Record<string, unknown> | null): number | null {
  let t = Number.NaN;
  const clf = CLF_TIME.exec(body);
  if (clf) t = Date.parse(`${clf[3]}-${MONTHS[clf[2] ?? ""] ?? "xx"}-${clf[1]}T${clf[4]}${clf[5]}:${clf[6]}`);
  else if (o) t = Date.parse(str(o.start_time));
  else {
    const iso = ISO_TIME.exec(body);
    if (iso) t = Date.parse(iso[1] ?? "");
  }
  return Number.isNaN(t) ? null : t;
}

/**
 * 줄 하나. 앞의 시각(쿠버네티스가 붙인 것)이 없으면 null.
 * 쿠버네티스의 시각은 줄이 써진 때(대개 응답을 마친 뒤)라, 그 요청이 일으킨 실행보다 늦다.
 * 그래서 줄 안에 요청을 받은 시각이 있고 써진 때보다 조금 앞서면 그것을 쓴다 (경과에서 요청이 실행보다 먼저 온다).
 */
export function parseAccessLine(line: string): WebRequest | null {
  const sp = line.indexOf(" ");
  if (sp < 0) return null;
  const written = Date.parse(line.slice(0, sp));
  if (Number.isNaN(written)) return null;
  const body = line.slice(sp + 1).trim();
  let json: Record<string, unknown> | null = null;
  if (body.startsWith("{")) {
    try {
      const o: unknown = JSON.parse(body);
      if (typeof o === "object" && o !== null) json = o as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  const req = requestTime(body, json);
  const at = req !== null && req <= written && written - req <= MAX_LAG ? req : written;
  if (body.startsWith("{")) {
    const r = json ? fromJson(json) : null;
    return r ? { ...r, at, raw: clip(body) } : null;
  }
  const m = REQUEST.exec(body);
  if (!m) return null;
  const envoy = ENVOY.exec(body);
  const xff = envoy?.[1] && envoy[1] !== "-" ? (envoy[1].split(",")[0] ?? "").trim() : "";
  const client = (COMBINED_IP.exec(body)?.[1]?.replace(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/, "$1") ?? UVICORN_IP.exec(body)?.[1] ?? xff);
  const agent = envoy ? (envoy[2] === "-" ? "" : (envoy[2] ?? "")) : (COMBINED_AGENT.exec(body)?.[1] ?? "");
  return { at, method: m[1] ?? "", path: clip(m[2] ?? ""), status: Number(m[3]), client, agent: clip(agent), raw: clip(body) };
}

// 사람·공격자가 아닌 상태 검사 (쿠버네티스 프로브, 로드밸런서·모니터링 헬스체크): 10초마다 찍혀 공격 요청을 덮는다
const HEALTH_AGENT = /^(kube-probe|ELB-HealthChecker|GoogleHC|Prometheus|Blackbox Exporter|Consul Health Check)\b/i;

/** 상태 검사 요청인지 (프로브·헬스체크 User-Agent). */
export function isHealthCheck(r: WebRequest): boolean {
  return HEALTH_AGENT.test(r.agent);
}

/** 로그 글 전체에서 [from, to] 의 요청. 오래된 것부터. 상태 검사는 뺀다. */
export function webRequests(text: string, from: number, to: number): WebRequest[] {
  const out: WebRequest[] = [];
  for (const line of text.split("\n")) {
    const r = parseAccessLine(line);
    if (r && r.at >= from && r.at <= to && !isHealthCheck(r)) out.push(r);
  }
  return out.sort((a, b) => a.at - b.at);
}
