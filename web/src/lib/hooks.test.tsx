import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useChangeCount } from "./hooks";

it("처음에는 0 이고, 값이 실제로 바뀔 때만 늘어난다", () => {
  const { result, rerender } = renderHook(({ v }) => useChangeCount(v), { initialProps: { v: "healthy" } });
  expect(result.current).toBe(0);
  rerender({ v: "healthy" });
  expect(result.current).toBe(0);
  rerender({ v: "error" });
  expect(result.current).toBe(1);
  rerender({ v: "error" });
  expect(result.current).toBe(1);
});
