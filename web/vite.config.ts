/// <reference types="vitest/config" />
import { defineConfig, type Plugin, type PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { kubescopeMock } from "./mock/plugin.ts";

const useMock = process.env.KUBESCOPE_MOCK === "1";
const apiTarget = process.env.KUBESCOPE_API ?? "http://127.0.0.1:18080";

/**
 * 데모(정적 호스팅)의 깊은 주소 되살리기. 정적 호스팅은 /demo/incidents 같은 주소를 모르므로
 * 사이트의 404 쪽이 /demo/?p=/incidents 로 돌려보내고, 이 스크립트가 라우터보다 먼저 원래 주소로 바꿔 놓는다.
 * 처음 연 사람에게는 소개 사이트처럼 어두운 테마로 시작한다. 그 뒤로는 고른 테마를 따른다.
 */
function demoDeepLinks(base: string): Plugin {
  return {
    name: "kubescope-demo-deep-links",
    transformIndexHtml: () => [
      {
        tag: "script",
        injectTo: "head-prepend",
        children: `(function(){var q=new URLSearchParams(location.search),p=q.get("p");if(p!==null){history.replaceState(null,"",${JSON.stringify(base.replace(/\/$/, ""))}+p+location.hash);}try{if(!localStorage.getItem("kubescope.demo.seen")){localStorage.setItem("kubescope.demo.seen","1");if(!localStorage.getItem("kubescope.theme"))localStorage.setItem("kubescope.theme","dark");}}catch(e){}})();`,
      },
    ],
  };
}

export default defineConfig(({ mode }) => {
  const demo = mode === "demo";
  // 데모는 GitHub Pages 의 /kube-scope/demo/ 에 올린다. 다른 경로면 KUBESCOPE_DEMO_BASE 로 바꾼다.
  const base = demo ? (process.env.KUBESCOPE_DEMO_BASE ?? "/kube-scope/demo/") : "/";
  const plugins: PluginOption[] = [react(), tailwindcss()];
  // 개발 서버 전용 목 API. 빌드 산출물에는 들어가지 않는다 (apply: "serve").
  if (useMock) plugins.push(kubescopeMock());
  if (demo) plugins.push(demoDeepLinks(base));

  return {
    base,
    plugins,
    server: {
      host: "127.0.0.1",
      port: 5173,
      proxy: useMock ? undefined : { "/api": { target: apiTarget, changeOrigin: true, ws: true } },
    },
    build: {
      outDir: demo ? "dist-demo" : "dist",
      target: "es2022",
      sourcemap: false,
      chunkSizeWarningLimit: 1600,
    },
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: ["./src/test/setup.ts"],
      pool: "forks",
      maxWorkers: 2,
      css: false,
    },
  };
});
