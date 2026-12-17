import { describe, expect, it } from "vitest";
import { colorDiff, colorLines, langOf, loadParser } from "./codeColor";
import { diffRows } from "../features/fixes/fixFlow";

describe("문법 색", () => {
  it("파일 이름으로 언어를 고르고, 모르는 것은 칠하지 않는다", () => {
    expect(langOf("apps/loki/values.yaml")).toBe("yaml");
    expect(langOf("ci.YML")).toBe("yaml");
    expect(langOf("demo-app/app/main.py")).toBe("python");
    expect(langOf("cmd/main.go")).toBe("go");
    expect(langOf("package.json")).toBe("json");
    expect(langOf("Dockerfile")).toBeNull();
  });

  it("줄마다 조각으로 나누고, 글자는 그대로 둔다", async () => {
    const py = await loadParser("python");
    const lines = colorLines('def f():\n    return "x"', py);
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => l.map((s) => s.text).join(""))).toEqual(["def f():", '    return "x"']);
    expect(lines[0]?.find((s) => s.text === "def")?.cls).toContain("text-st-degraded");
    expect(lines[1]?.find((s) => s.text === '"x"')?.cls).toContain("text-st-healthy");
  });

  it("diff 는 새 쪽과 옛 쪽을 각각 읽어 줄에 맞춘다. 머리 줄은 칠하지 않는다", async () => {
    const yaml = await loadParser("yaml");
    const rows = diffRows("@@ -1,2 +1,2 @@\n resources:\n-  memory: 1Gi\n+  memory: 2Gi");
    const colors = colorDiff(rows, yaml);
    expect(colors[0]).toBeNull();
    expect(colors[1]?.map((s) => s.text).join("")).toBe("resources:");
    expect(colors[2]?.map((s) => s.text).join("")).toBe("  memory: 1Gi");
    expect(colors[3]?.map((s) => s.text).join("")).toBe("  memory: 2Gi");
    expect(colors[3]?.find((s) => s.text === "memory")?.cls).toContain("text-accent");
    expect(colors[2]?.find((s) => s.text === "memory")?.cls).toContain("text-accent");
  });
});
