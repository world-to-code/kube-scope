import { describe, expect, it } from "vitest";
import { causeOf, filterLogs, groupLogs, LogTail, parseLogs, shortFields, type LogLine } from "./logs";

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
  const lines = groupLogs(parseLogs('{"level":"error","msg":"주문 실패","stack":"File \\"main.py\\""}\nINFO started\nplain'));
  it("모든 말이 들어 있고 숨기지 않은 레벨인 줄만 남긴다", () => {
    expect(filterLogs(lines, "", new Set()).length).toBe(3);
    expect(filterLogs(lines, "주문 ERROR", new Set()).map((e) => e.head.id)).toEqual([0]);
    expect(filterLogs(lines, 'file "main.py"', new Set()).map((e) => e.head.id)).toEqual([0]);
    expect(filterLogs(lines, "", new Set(["error", "unknown"])).map((e) => e.head.id)).toEqual([1]);
  });
});

describe("groupLogs", () => {
  /** 한 건마다 첫 줄과 이어진 줄의 수 */
  const groups = (text: string) => groupLogs(parseLogs(text)).map((e) => `${e.head.raw} +${e.rest.length}`);

  it("Java: 로그 줄, 예외, 호출 위치, 원인을 한 건으로 묶는다", () => {
    const text = [
      "2026-12-01 ERROR 주문 실패",
      "java.lang.IllegalStateException: 잘못된 상태",
      "\tat com.shop.Order.pay(Order.java:10)",
      "Caused by: java.sql.SQLException: 연결 끊김",
      "\tat com.shop.Db.open(Db.java:3)",
      "\t... 12 more",
      "2026-12-01 INFO 다음 요청",
    ].join("\n");
    expect(groups(text)).toEqual(["2026-12-01 ERROR 주문 실패 +5", "2026-12-01 INFO 다음 요청 +0"]);
    const [entry] = groupLogs(parseLogs(text));
    expect(entry && causeOf(entry)).toBe("Caused by: java.sql.SQLException: 연결 끊김");
  });

  it("Python: 마지막 예외 줄과, 이어서 난 예외까지 묶는다", () => {
    const trace = (name: string) => `Traceback (most recent call last):\n  File "main.py", line 1, in <module>\n    run()\n${name}`;
    const text = `ERROR:root:실패\n${trace("KeyError: 'a'")}\n\nDuring handling of the above exception, another exception occurred:\n\n${trace("app.OrderFailed: 주문 3")}\nstarted`;
    expect(groups(text)).toEqual(["ERROR:root:실패 +11", "started +0"]);
    const [entry] = groupLogs(parseLogs(text));
    expect(entry && causeOf(entry)).toBe("app.OrderFailed: 주문 3");
  });

  it("Go 의 panic 과 Node 의 오류를 묶는다", () => {
    expect(groups("panic: boom\n\ngoroutine 1 [running]:\nmain.(*S).run(0x1, {0x2, 0x3})\n\t/app/main.go:10 +0x1d\ncreated by main.main in goroutine 1\n\t/app/main.go:5\nexit status 2\nstarted")).toEqual(["panic: boom +7", "started +0"]);
    expect(groups("Error: boom\n    at run (/app/a.js:1:2) {\n  code: 'E'\n}\n}")).toEqual(["Error: boom +3", "} +0"]);
  });

  it("관계가 분명하지 않으면 묶지 않는다", () => {
    const info = "2026-12-01 INFO 요청";
    for (const [name, text] of [
      ["다른 레벨의 줄 뒤에 난 새 오류", `${info}\nTraceback (most recent call last):`],
      ["다른 레벨의 줄 뒤에 난 예외", `${info}\njava.lang.RuntimeException: x`],
      ["호출 위치가 없는 Caused by", `${info}\nCaused by: x`],
      ["레벨이 적힌 들여쓴 줄", `${info}\n  WARN 느림`],
      ["빈 줄", `${info}\n\n`],
      ["괄호로 끝나는 보통 줄", `${info}\nmain.run(1)`],
      ["JSON 뒤의 들여쓴 줄", '{"level":"error","msg":"a"}\n  at x'],
      ["1초 넘게 떨어진 줄", "2026-12-01T00:00:00Z ERROR a\n2026-12-01T00:00:01.5Z   at x"],
    ]) {
      expect(groupLogs(parseLogs(text ?? "")).every((e) => e.rest.length === 0), name).toBe(true);
    }
    expect(groups("2026-12-01T00:00:00Z ERROR a\n2026-12-01T00:00:00.5Z   at x")).toEqual(["ERROR a +1"]);
    // Python 오류가 끝나기 전에 다른 로그가 끼면 거기서 끝낸다.
    expect(groups(`Traceback (most recent call last):\n  File "a"\n${info}\nValueError: x`)).toHaveLength(3);
  });

  it("줄을 빠뜨리거나 순서를 바꾸지 않고, 아주 긴 줄도 바로 처리한다", () => {
    const text = `a\n  b\n\npanic: x\n\n${"(".repeat(300_000)}\n${"a.".repeat(150_000)}\n${" ".repeat(300_000)}\n  c`;
    const lines = parseLogs(text);
    const start = performance.now();
    expect(groupLogs(lines).flatMap((e) => [e.head, ...e.rest])).toEqual(lines);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("찾거나 숨길 때 한 건을 통째로 다룬다", () => {
    const entries = groupLogs(parseLogs("ERROR 실패\n  at pay.js\nINFO ok"));
    expect(filterLogs(entries, "실패 PAY.js", new Set()).map((e) => e.rest.length)).toEqual([1]);
    expect(filterLogs(entries, "", new Set(["error"])).map((e) => e.head.raw)).toEqual(["INFO ok"]);
    expect(filterLogs(entries, "", new Set(["unknown"]))).toHaveLength(2);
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
