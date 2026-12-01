import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";

afterEach(() => cleanup());

// 화면 시험은 편집기를 받지 못했을 때의 글상자로 한다. 편집기는 yamlEditor.test.tsx 에서 따로 본다.
vi.mock("../components/CodeEditor", () => {
  throw new Error("시험에서는 편집기를 쓰지 않는다");
});

// jsdom 에는 레이아웃이 없다. 가상 목록이 행을 그리도록 크기를 준다.
Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 600 });
Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 400 });
Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 400 });
HTMLElement.prototype.getBoundingClientRect = function () {
  return { x: 0, y: 0, top: 0, left: 0, bottom: 600, right: 400, width: 400, height: 600, toJSON: () => ({}) };
};
HTMLElement.prototype.scrollTo = function () {};

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = globalThis.ResizeObserver ?? (RO as unknown as typeof ResizeObserver);
