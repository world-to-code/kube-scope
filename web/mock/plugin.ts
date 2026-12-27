import type { Plugin } from "vite";
import { createHandlers, MockHttpError } from "./handlers.ts";
import { buildWorld } from "./world.ts";

/**
 * KUBESCOPE_MOCK=1 일 때만 vite.config.ts 가 끼워 넣는 개발 서버 미들웨어.
 * /api/v1/* 을 메모리 안의 목 클러스터로 응답한다. `apply: "serve"` 라 빌드에는 관여하지 않는다.
 */
export function kubescopeMock(): Plugin {
  return {
    name: "kubescope-mock-api",
    apply: "serve",
    configureServer(server) {
      const handle = createHandlers(buildWorld(Date.now()));
      server.config.logger.info("  ➜  KubeScope 목 API 사용 중 (/api/v1)");

      // KUBESCOPE_MOCK_DELAY=300 이면 그만큼 늦게 답한다 (비용은 다섯 배). 불러오는 모습을 볼 때 쓴다.
      const delay = Number(process.env.KUBESCOPE_MOCK_DELAY ?? 0);
      const wait = (url: URL) => {
        const full = url.pathname === "/api/v1/cost" && !url.searchParams.has("part");
        return new Promise((done) => setTimeout(done, full ? delay * 5 : delay * (0.5 + Math.random())));
      };
      const answer = (method: string | undefined, url: URL): { status: number; body: unknown } => {
        try {
          if (method !== "GET") throw new MockHttpError(405, "method_not_allowed", "읽기 전용 API 입니다");
          return { status: 200, body: handle(url.pathname, url.searchParams) };
        } catch (err) {
          if (err instanceof MockHttpError) return { status: err.status, body: { error: { code: err.code, message: err.message } } };
          return { status: 500, body: { error: { code: "internal", message: err instanceof Error ? err.message : "알 수 없는 오류" } } };
        }
      };

      server.middlewares.use((req, res, next) => {
        if (!req.url || !req.url.startsWith("/api/")) {
          next();
          return;
        }
        const url = new URL(req.url, "http://mock.local");
        res.setHeader("Cache-Control", "no-store");
        if (url.pathname === "/api/v1/batch") {
          res.setHeader("Content-Type", "text/event-stream");
          const parts = url.searchParams.getAll("q").map(async (q, i) => {
            const one = new URL(`/api/v1${q}`, "http://mock.local");
            await wait(one);
            res.write(`data: ${JSON.stringify({ i, ...answer("GET", one) })}\n\n`);
          });
          void Promise.all(parts).then(() => res.end());
          return;
        }
        void wait(url).then(() => {
          const { status, body } = answer(req.method, url);
          res.statusCode = status;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(body));
        });
      });
    },
  };
}
