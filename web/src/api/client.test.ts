import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, buildQuery, toApiError } from "./client";
import { getCluster, setCluster } from "../lib/cluster";

afterEach(() => vi.unstubAllGlobals());

function mockFetch(response: Response | (() => never)) {
  const fn = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () => (typeof response === "function" ? response() : response));
  vi.stubGlobal("fetch", fn);
  return fn;
}

describe("buildQuery", () => {
  it("빈 값은 빼고 키를 정렬한다", () => {
    expect(buildQuery({ q: "", namespace: "shop", at: undefined, cursor: null, limit: 500 })).toBe("?limit=500&namespace=shop");
  });

  it("배열은 쉼표로 잇고, 빈 배열은 뺀다", () => {
    expect(buildQuery({ status: ["error", "degraded", "pending"], kind: [] })).toBe("?status=error%2Cdegraded%2Cpending");
  });

  it("불리언과 0 은 그대로 보낸다", () => {
    expect(buildQuery({ onlyStatus: false, limit: 0 })).toBe("?limit=0&onlyStatus=false");
  });

  it("파라미터가 없으면 빈 문자열", () => {
    expect(buildQuery({})).toBe("");
    expect(buildQuery({ a: undefined })).toBe("");
  });

  it("시각의 콜론 같은 문자를 인코딩한다", () => {
    expect(buildQuery({ at: "2026-11-30T10:39:39Z" })).toBe("?at=2026-11-30T10%3A39%3A39Z");
  });
});

describe("api 함수의 URL", () => {
  it("resources: 필터와 쪽 정보를 질의로 만든다", async () => {
    const fn = mockFetch(new Response(JSON.stringify({ at: "x", items: [], nextCursor: null, total: 0 })));
    await api.resources({ namespace: "payments", kind: ["Pod", "Deployment"], status: ["error"], q: "api", limit: 500, cursor: "abc" });
    expect(fn).toHaveBeenCalledOnce();
    expect(fn.mock.calls[0]?.[0]).toBe("/api/v1/resources?cursor=abc&kind=Pod%2CDeployment&limit=500&namespace=payments&q=api&status=error");
  });

  it("resource: uid 를 경로에 인코딩해 넣는다", async () => {
    const fn = mockFetch(new Response("{}"));
    await api.resource("a/b c", { at: "2026-11-30T10:00:00Z" });
    expect(fn.mock.calls[0]?.[0]).toBe("/api/v1/resources/a%2Fb%20c?at=2026-11-30T10%3A00%3A00Z");
  });

  it("changes: onlyStatus 를 문자열로 보낸다", async () => {
    const fn = mockFetch(new Response(JSON.stringify({ items: [], nextCursor: null })));
    await api.changes({ onlyStatus: true, to: "2026-11-30T10:00:00Z" });
    expect(fn.mock.calls[0]?.[0]).toBe("/api/v1/changes?onlyStatus=true&to=2026-11-30T10%3A00%3A00Z");
  });

  it("meta: 질의 없이 부른다", async () => {
    const fn = mockFetch(new Response("{}"));
    await api.meta();
    expect(fn.mock.calls[0]?.[0]).toBe("/api/v1/meta");
  });
});

describe("오류 변환", () => {
  it("API 오류 본문의 code 와 message 를 쓴다", async () => {
    mockFetch(new Response(JSON.stringify({ error: { code: "bad_request", message: "at 은 RFC 3339 여야 합니다" } }), { status: 400 }));
    const err = await api.namespaces({ at: "nope" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: "bad_request", message: "at 은 RFC 3339 여야 합니다" });
  });

  it("404 는 isNotFound", async () => {
    mockFetch(new Response(JSON.stringify({ error: { code: "not_found", message: "없음" } }), { status: 404 }));
    const err = await api.resource("x", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).isNotFound).toBe(true);
  });

  it("JSON 이 아닌 오류 본문이면 HTTP 상태로 메시지를 만든다", async () => {
    const err = await toApiError(new Response("<html>Bad Gateway</html>", { status: 502, statusText: "Bad Gateway" }));
    expect(err.status).toBe(502);
    expect(err.code).toBe("http_502");
    expect(err.message).toContain("502");
  });

  it("네트워크 실패는 network_error", async () => {
    mockFetch(() => {
      throw new TypeError("Failed to fetch");
    });
    const err = await api.meta().catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 0, code: "network_error" });
  });

  it("성공인데 JSON 이 아니면 invalid_response", async () => {
    mockFetch(new Response("<html>", { status: 200 }));
    const err = await api.meta().catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "invalid_response" });
  });

  it("취소(AbortError)는 그대로 던진다", async () => {
    mockFetch(() => {
      throw new DOMException("aborted", "AbortError");
    });
    const err = await api.meta().catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ name: "AbortError" });
  });
});

describe("다른 클러스터", () => {
  afterEach(() => setCluster(""));

  it("조회와 live 에는 cluster 를 붙이고, 권한 관리에는 붙이지 않는다", async () => {
    setCluster("east");
    const fn = mockFetch(new Response(JSON.stringify({ clusterId: "east" })));
    await api.meta();
    expect(fn.mock.calls[0]?.[0]).toBe("/api/v1/meta?cluster=east");
    fn.mockResolvedValue(new Response(JSON.stringify({ items: [] })));
    await api.clusters();
    expect(fn.mock.calls[1]?.[0]).toBe("/api/v1/access/clusters");
    fn.mockResolvedValue(new Response(JSON.stringify({})));
    await api.resourceYaml({ kind: "Pod", namespace: "a", name: "b", uid: "u" }, new AbortController().signal).catch(() => undefined);
    expect(String(fn.mock.calls[2]?.[0])).toBe("/api/v1/live/resources/yaml?cluster=east");
  });

  it("자기 클러스터면 붙이지 않는다", async () => {
    const fn = mockFetch(new Response(JSON.stringify({ clusterId: "default" })));
    await api.meta();
    expect(fn.mock.calls[0]?.[0]).toBe("/api/v1/meta");
  });

  it("이상한 이름은 고르지 않는다", () => {
    setCluster("../x");
    expect(getCluster()).toBe("");
  });
});
