import { expect, it } from "vitest";
import { createFixBlock, FIX_MANIFEST_MAX } from "./createFix";

it("수정안으로 보낼 수 없는 까닭", () => {
  expect(createFixBlock("Service", "kind: Service\\n")).toBeNull();
  expect(createFixBlock("Secret", "x")).toMatch(/수정안으로 만들 수 없습니다/);
  expect(createFixBlock("Role", "x")).toMatch(/지표가 없습니다/);
  expect(createFixBlock("Service", "가".repeat(FIX_MANIFEST_MAX / 3 + 1))).toMatch(/바이트를 넘어/);
});
