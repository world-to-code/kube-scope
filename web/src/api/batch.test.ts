import { afterEach, describe, expect, it, vi } from "vitest";
import { enableBatch, fetchGet } from "./batch";

afterEach(() => {
  enableBatch(null);
  vi.unstubAllGlobals();
});

/** 줄을 하나씩 흘려 보내는 가짜 서버 */
function server(status = 200) {
  const calls: URL[] = [];
  let out!: ReadableStreamDefaultController<Uint8Array>;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://x");
      calls.push(url);
      if (!url.pathname.endsWith("/batch")) return new Response(JSON.stringify({ alone: url.pathname }));
      if (status !== 200) return new Response(JSON.stringify({ error: { code: "x", message: "y" } }), { status });
      const body = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) });
      init?.signal?.addEventListener("abort", () => out.error(new DOMException("", "AbortError")));
      return new Response(body);
    }),
  );
  enableBatch("/api/v1");
  return { calls, push: (s: string) => out.enqueue(new TextEncoder().encode(s)), close: () => out.close() };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

describe("조회 묶기", () => {
  it("같은 순간의 조회는 요청 하나로 나가고, 먼저 끝난 것부터 받는다", async () => {
    const s = server();
    const slow = fetchGet("/api/v1", "/graph");
    const fast = fetchGet("/api/v1", "/resources?kind=Pod&limit=1");
    const other = fetchGet("/api/v1", "/access/me"); // 다른 서버가 맡는 경로
    void fetchGet("/api/v1", "/cost?namespace=shop"); // 오래 걸리는 집계
    await tick();
    expect(s.calls.map((u) => u.pathname)).toEqual(["/api/v1/access/me", "/api/v1/cost", "/api/v1/batch"]);
    expect(s.calls[2]?.searchParams.getAll("q")).toEqual(["/graph", "/resources?kind=Pod&limit=1"]);
    s.push('data: {"i":1,"status":200,"body":{"na');
    s.push('me":"가"}}\n');
    expect(await (await fast).json()).toEqual({ name: "가" });
    s.push('data: {"i":0,"status":404,"body":{"error":{}}}\n');
    s.close();
    const r = await slow;
    expect([r.ok, r.status]).toEqual([false, 404]);
    expect((await other).ok).toBe(true);
  });

  it("하나만 나가면 묶지 않고, 묶음을 모르는 서버에는 따로 보낸다", async () => {
    const s = server(404);
    await fetchGet("/api/v1", "/meta");
    expect(s.calls.map((u) => u.pathname)).toEqual(["/api/v1/meta"]);
    const both = await Promise.all([fetchGet("/api/v1", "/meta"), fetchGet("/api/v1", "/namespaces")]);
    expect(await both[1].json()).toEqual({ alone: "/api/v1/namespaces" });
  });

  it("로그인이 끝났으면 모두 같은 오류를 받고, 중간에 끊기면 남은 것만 실패한다", async () => {
    server(401);
    const denied = await Promise.all([fetchGet("/api/v1", "/meta"), fetchGet("/api/v1", "/events")]);
    expect(denied.map((r) => r.status)).toEqual([401, 401]);
    const s = server();
    const a = fetchGet("/api/v1", "/meta");
    const b = fetchGet("/api/v1", "/events");
    const failed = expect(b).rejects.toThrow();
    await tick();
    s.push('data: {"i":0,"status":200,"body":{}}\n');
    s.close();
    expect((await a).ok).toBe(true);
    await failed;
  });

  it("취소한 조회만 끝나고 나머지는 이어진다", async () => {
    const s = server();
    const ctl = new AbortController();
    const a = fetchGet("/api/v1", "/meta", ctl.signal);
    const b = fetchGet("/api/v1", "/events");
    const gone = expect(a).rejects.toMatchObject({ name: "AbortError" });
    await tick();
    ctl.abort();
    await gone;
    s.push('data: {"i":1,"status":200,"body":{}}\n');
    s.close();
    expect((await b).ok).toBe(true);
  });
});
