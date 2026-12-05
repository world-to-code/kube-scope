import { describe, expect, it } from "vitest";
import { parseAccessLine, webRequests } from "./accessLog";

const T = "2026-12-05T13:06:57.123456789Z";

describe("접근 로그", () => {
  it("Combined (nginx·apache)", () => {
    const r = parseAccessLine(`${T} 10.0.1.5 - - [05/Dec/2026:13:06:57 +0000] "POST /upload.php?p=/tmp/x HTTP/1.1" 200 12 "-" "Python-urllib/3.12"`);
    expect(r).toMatchObject({ method: "POST", path: "/upload.php?p=/tmp/x", status: 200, client: "10.0.1.5", agent: "Python-urllib/3.12" });
    expect(r?.at).toBe(Date.parse(T));
  });

  it("uvicorn", () => {
    expect(parseAccessLine(`${T} INFO:     10.0.2.7:51234 - "GET /run?cmd=id HTTP/1.1" 200 OK`)).toMatchObject({ method: "GET", path: "/run?cmd=id", status: 200, client: "10.0.2.7" });
  });

  it("JSON: Caddy 와 흔한 키", () => {
    const caddy = { level: "info", msg: "handled request", request: { remote_ip: "10.0.0.9", client_ip: "203.0.113.4", method: "GET", uri: "/?q=1' OR 1=1", headers: { "User-Agent": ["sqlmap/1.8"] } }, status: 403 };
    expect(parseAccessLine(`${T} ${JSON.stringify(caddy)}`)).toMatchObject({ method: "GET", path: "/?q=1' OR 1=1", status: 403, client: "203.0.113.4", agent: "sqlmap/1.8" });
    expect(parseAccessLine(`${T} ${JSON.stringify({ method: "put", path: "/x", status_code: 201, remote_addr: "10.1.1.1:443" })}`)).toMatchObject({ method: "PUT", status: 201, client: "10.1.1.1" });
  });

  it("요청이 아닌 줄과 시각 없는 줄은 버린다", () => {
    expect(parseAccessLine(`${T} [notice] Apache/2.4 configured -- resuming normal operations`)).toBeNull();
    expect(parseAccessLine(`${T} {"level":"info","msg":"started"}`)).toBeNull();
    expect(parseAccessLine(`10.0.1.5 - - [05/Dec/2026:13:06:57 +0000] "GET / HTTP/1.1" 200 1`)).toBeNull();
    expect(parseAccessLine(`${T} {broken json`)).toBeNull();
  });

  it("구간 안의 것만 오래된 것부터", () => {
    const line = (t: string, p: string) => `${t} 1.1.1.1 - - [x] "GET ${p} HTTP/1.1" 200 1`;
    const text = [line("2026-12-05T13:10:00Z", "/late"), line("2026-12-05T13:05:00Z", "/b"), line("2026-12-05T13:01:00Z", "/a"), line("2026-12-05T12:00:00Z", "/old")].join("\n");
    expect(webRequests(text, Date.parse("2026-12-05T13:00:00Z"), Date.parse("2026-12-05T13:06:00Z")).map((r) => r.path)).toEqual(["/a", "/b"]);
  });

  it("Envoy·Istio 사이드카 (기본 형식과 JSON)", () => {
    const text = `${T} [2026-12-05T13:06:57.100Z] "GET /admin?id=1%27 HTTP/1.1" 403 - via_upstream - "-" 0 12 3 2 "198.51.100.7, 10.0.0.1" "curl/8.5" "abc-123" "web.demo" "10.0.2.9:8080"`;
    expect(parseAccessLine(text)).toMatchObject({ method: "GET", path: "/admin?id=1%27", status: 403, client: "198.51.100.7", agent: "curl/8.5" });
    const json = { start_time: "2026-12-05T13:06:57.100Z", method: "POST", path: "/login", response_code: 401, downstream_remote_address: "10.0.1.5:51234", user_agent: "hydra" };
    expect(parseAccessLine(`${T} ${JSON.stringify(json)}`)).toMatchObject({ method: "POST", path: "/login", status: 401, client: "10.0.1.5", agent: "hydra" });
  });

  it("Linkerd 프록시: apache 형식과 JSON", () => {
    const a = parseAccessLine('2026-12-05T13:06:57Z 10.244.1.9:43210 - - [2026-12-05T13:06:57.1Z] "GET http://web.demo:80/shell.php?c=id HTTP/1.1" 200 12 "-" "curl/8.5"');
    expect(a).toMatchObject({ method: "GET", path: "http://web.demo:80/shell.php?c=id", status: 200, client: "10.244.1.9" });
    const j = parseAccessLine('2026-12-05T13:06:58Z {"client.addr":"10.244.1.9:43211","client.id":"-","host":"web.demo:80","method":"POST","status":500,"uri":"/upload","user_agent":"python-requests/2.32","version":"HTTP/1.1"}');
    expect(j).toMatchObject({ method: "POST", path: "/upload", status: 500, client: "10.244.1.9", agent: "python-requests/2.32" });
  });
});

