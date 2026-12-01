/// <reference types="vitest/config" />
import { defineConfig, type PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { kubescopeMock } from "./mock/plugin.ts";

const useMock = process.env.KUBESCOPE_MOCK === "1";
const apiTarget = process.env.KUBESCOPE_API ?? "http://127.0.0.1:18080";

const plugins: PluginOption[] = [react(), tailwindcss()];
// 개발 서버 전용 목 API. 빌드 산출물에는 들어가지 않는다 (apply: "serve").
if (useMock) plugins.push(kubescopeMock());

export default defineConfig({
  plugins,
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: useMock ? undefined : { "/api": { target: apiTarget, changeOrigin: true, ws: true } },
  },
  build: {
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
});
