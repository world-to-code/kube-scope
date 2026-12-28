import { DEMO_MESSAGE, installDemo } from "./install";

describe("데모: 브라우저 안의 가짜 클러스터", () => {
  beforeAll(() => installDemo());

  it("GET 은 목 처리기가 답한다", async () => {
    const res = await fetch("/api/v1/meta");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { clusterId: string };
    expect(typeof body.clusterId).toBe("string");
  });

  it("아무 값으로나 로그인하고, 로그아웃하면 로그인 화면으로 돌아간다", async () => {
    const user = async () => ((await (await fetch("/api/v1/auth/me")).json()) as { enabled: boolean; user: { name: string } | null }).user;
    expect(await user()).toBeNull();
    const res = await fetch("/api/v1/auth/local/login", { method: "POST", body: JSON.stringify({ login: "아무개", password: "secret-value" }) });
    expect(res.status).toBe(204);
    expect((await user())?.name).toBe("아무개");
    expect(JSON.stringify({ ...sessionStorage, ...localStorage })).not.toContain("secret-value");
    await fetch("/api/v1/auth/logout", { method: "POST" });
    expect(await user()).toBeNull();
  });

  it("바꾸는 요청은 거절한다", async () => {
    const res = await fetch("/api/v1/live/workloads/change", { method: "POST", body: "{}" });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { message: string } };
    expect(body.error.message).toBe(DEMO_MESSAGE);
  });

  it("없는 경로는 404", async () => {
    expect((await fetch("/api/v1/nothing")).status).toBe(404);
  });

  it("터미널은 안내 한 줄을 쓰고 끝난다", async () => {
    const ws = new WebSocket(`ws://${location.host}/api/v1/live/pods/exec`);
    const got: unknown[] = [];
    await new Promise<void>((done) => {
      ws.onmessage = (e: MessageEvent<unknown>) => {
        got.push(e.data);
        if (got.length === 2) done();
      };
    });
    expect(got[0]).toBe(JSON.stringify({ ready: true }));
    expect(new TextDecoder().decode(got[1] as ArrayBuffer)).toContain(DEMO_MESSAGE);
    ws.close();
  });
});
