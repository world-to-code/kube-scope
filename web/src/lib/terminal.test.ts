import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectTerminal, endText, mustClear } from "./terminal";

class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket;
  readyState = 0;
  binaryType = "";
  sent: Array<string | Uint8Array> = [];
  closed = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  send(data: string | Uint8Array) {
    this.sent.push(data);
  }
  close() {
    this.closed++;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
}

beforeEach(() => vi.stubGlobal("WebSocket", FakeSocket));
afterEach(() => vi.unstubAllGlobals());

const target = { namespace: "shop", name: "web-1", uid: "p1", container: "app" };
const connect = () => {
  const on = { ready: vi.fn(), output: vi.fn(), end: vi.fn() };
  return { on, link: connectTerminal(target, { cols: 80, rows: 24 }, on), ws: FakeSocket.last };
};

it("대상은 주소가 아니라 첫 메시지로 보내고, 그 전에 바뀐 크기를 쓴다", () => {
  const { link, ws } = connect();
  expect(ws.url).toBe("ws://localhost:3000/api/v1/live/pods/exec");
  link.resize({ cols: 100, rows: 30 });
  expect(ws.sent).toEqual([]);
  ws.open();
  expect(ws.sent).toEqual([JSON.stringify({ ...target, cols: 100, rows: 30 })]);
});

it("준비되기 전의 입력은 보내지 않고, 긴 입력은 나눠 보낸다", () => {
  const { on, link, ws } = connect();
  ws.open();
  link.input(new Uint8Array([1]));
  expect(ws.sent).toHaveLength(1);
  ws.onmessage?.({ data: '{"ready":true}' });
  expect(on.ready).toHaveBeenCalledOnce();
  link.input(new Uint8Array(70_000));
  expect(ws.sent.slice(1).map((d) => d.length)).toEqual([32768, 32768, 4464]);
  ws.onmessage?.({ data: new Uint8Array([104, 105]).buffer });
  expect([...(on.output.mock.calls[0]?.[0] as Uint8Array)]).toEqual([104, 105]);
});

it("끝난 이유는 한 번만 알리고, 그 뒤의 출력과 입력은 버린다", () => {
  const { on, link, ws } = connect();
  ws.open();
  ws.onmessage?.({ data: '{"ready":true}' });
  ws.onmessage?.({ data: '{"end":"access_lost"}' });
  ws.onmessage?.({ data: new Uint8Array([1]).buffer });
  ws.onclose?.();
  link.input(new Uint8Array([1]));
  expect(on.end.mock.calls).toEqual([["access_lost"]]);
  expect(on.output).not.toHaveBeenCalled();
  expect(ws.sent).toHaveLength(1);
});

it("이유 없이 끊기거나 모르는 메시지가 오면 끊긴 것으로 보고, 직접 닫으면 알리지 않는다", () => {
  const a = connect();
  a.ws.onclose?.();
  expect(a.on.end).toHaveBeenCalledWith("lost");
  const b = connect();
  b.ws.onmessage?.({ data: "x" });
  expect(b.on.end).toHaveBeenCalledWith("lost");
  const c = connect();
  c.link.close();
  c.ws.onclose?.();
  expect(c.ws.closed).toBe(1);
  expect(c.on.end).not.toHaveBeenCalled();
});

it("권한이 없어졌으면 화면을 지운다", () => {
  expect(["access_lost", "kubernetes_forbidden", "policy_denied"].every(mustClear)).toBe(true);
  expect(["ended", "idle", "lost", "gone"].some(mustClear)).toBe(false);
  expect(endText("처음 보는 이유")).toBe("터미널이 닫혔습니다.");
});
