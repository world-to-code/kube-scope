import { describe, expect, it } from "vitest";
import { filterLogs, LogTail, parseLogs, shortFields, type LogLine } from "./logs";

const one = (s: string): LogLine => {
  const line = parseLogs(s)[0];
  if (!line) throw new Error("줄이 없다");
  return line;
};

describe("parseLogs", () => {
  it("JSON 은 메시지, 레벨, 필드로 나누고 줄바꿈을 살린다", () => {
    const l = one('2026-11-28T03:29:47.314104971+09:00 {"ts": "x", "level": "ERROR", "msg": "주문 조회 실패", "order_id": 8159, "stack": "Traceback:\\n  File \\"main.py\\""}\n');
    expect(l).toMatchObject({ json: true, level: "error", message: "주문 조회 실패", time: Date.parse("2026-11-27T18:29:47.314Z") });
    expect(l.fields.find((f) => f.key === "stack")?.value).toBe('Traceback:\n  File "main.py"');
    expect(shortFields(l)).toEqual([{ key: "order_id", value: "8159" }]);
    expect(l.raw.startsWith('{"ts"')).toBe(true);
  });

  it("평문은 그대로 두고, 분명한 레벨만 읽는다", () => {
    expect(one("2026-12-01T05:00:00Z   들여쓴 줄")).toMatchObject({ json: false, message: "  들여쓴 줄", level: "unknown", fields: [] });
    for (const [s, level] of [
      ['level=warn msg="느림"', "warn"],
      ["E1201 05:00:00.000000 1 main.go:1] failed", "error"],
      ["2026-12-01 05:00:00,000 INFO started", "info"],
      ["10.0.0.1 GET /error 200", "unknown"],
      ["no error found", "unknown"],
      [`${"x".repeat(80)} ERROR`, "unknown"],
    ] as const) {
      expect(one(s).level, s).toBe(level);
    }
  });

  it("숫자 레벨을 읽고, 메시지가 없거나 깨진 JSON 은 원문을 보여 준다", () => {
    expect(one('{"level":50,"msg":"x"}').level).toBe("error");
    expect(one('{"a":1}')).toMatchObject({ json: true, message: '{"a":1}' });
    expect(one('{"msg":"잘린')).toMatchObject({ json: false, message: '{"msg":"잘린' });
    expect(one("[1,2]").json).toBe(false);
  });

  it("줄의 수와 빈 줄을 지키고 터미널 색을 뺀다", () => {
    expect(parseLogs("")).toEqual([]);
    expect(parseLogs("a\n\nb\n").map((l) => l.raw)).toEqual(["a", "", "b"]);
    expect(one("\u001b[31mERROR\u001b[0m x")).toMatchObject({ raw: "ERROR x", level: "error" });
  });
});

describe("filterLogs", () => {
  const lines = parseLogs('{"level":"error","msg":"주문 실패","stack":"File \\"main.py\\""}\nINFO started\nplain');
  it("모든 말이 들어 있고 숨기지 않은 레벨인 줄만 남긴다", () => {
    expect(filterLogs(lines, "", new Set()).length).toBe(3);
    expect(filterLogs(lines, "주문 ERROR", new Set()).map((l) => l.id)).toEqual([0]);
    expect(filterLogs(lines, 'file "main.py"', new Set()).map((l) => l.id)).toEqual([0]);
    expect(filterLogs(lines, "", new Set(["error", "unknown"])).map((l) => l.id)).toEqual([1]);
  });
});

describe("LogTail", () => {
  it("나뉜 줄을 잇고, 최근 줄만 남기고, 남은 줄의 id 를 바꾸지 않는다", () => {
    const tail = new LogTail(2);
    const seen = () => tail.current().map((l) => `${l.id}:${l.raw}`);
    tail.add("a\r\nb");
    expect(seen()).toEqual(["0:a"]);
    const before = tail.current();
    tail.add("c");
    expect(tail.current()).toBe(before); // 바뀐 것이 없으면 다시 그리지 않는다
    tail.add("\nd\n");
    expect(seen()).toEqual(["1:bc", "2:d"]);
    tail.add("e\nf\ng\nh");
    expect(seen()).toEqual(["4:f", "5:g"]);
    tail.end();
    tail.end();
    expect(seen()).toEqual(["5:g", "6:h"]);
  });
});
