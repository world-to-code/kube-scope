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

      server.middlewares.use((req, res, next) => {
        if (!req.url || !req.url.startsWith("/api/")) {
          next();
          return;
        }
        const url = new URL(req.url, "http://mock.local");
        let status = 200;
        let body: unknown;
        try {
          if (req.method !== "GET") throw new MockHttpError(405, "method_not_allowed", "읽기 전용 API 입니다");
          body = handle(url.pathname, url.searchParams);
        } catch (err) {
          if (err instanceof MockHttpError) {
            status = err.status;
            body = { error: { code: err.code, message: err.message } };
          } else {
            status = 500;
            body = { error: { code: "internal", message: err instanceof Error ? err.message : "알 수 없는 오류" } };
          }
        }
        res.statusCode = status;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify(body));
      });
    },
  };
}
