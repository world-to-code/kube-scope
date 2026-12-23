import { afterEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/utils";
import { PodLogsView } from "./PodLogs";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const pod = { namespace: "shop", name: "web-1", uid: "p1" };
const view = () => renderApp(<PodLogsView pod={pod} containers={["app", "proxy"]} />);

describe("PodLogsView", () => {
  it("누르기 전에는 읽지 않고, 고른 조건으로 읽고, 조건을 바꾸면 지운다", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json({ text: "hello log", truncated: false, readAt: "2026-12-01T00:00:00Z" }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    view();
    await user.selectOptions(screen.getByLabelText("컨테이너"), "proxy");
    await user.click(screen.getByLabelText("재시작 전 로그"));
    expect(fetch).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "로그 보기" }));
    expect(await screen.findByText("hello log")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      "/api/v1/live/pods/logs",
      expect.objectContaining({ method: "POST", cache: "no-store", body: JSON.stringify({ ...pod, container: "proxy", previous: true, lines: 500 }) }),
    );

    await user.selectOptions(screen.getByLabelText("컨테이너"), "app");
    expect(screen.queryByText("hello log")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("스택 트레이스는 원인만 남기고 접고, 찾는 동안에는 펼치고, 원문에서는 묶지 않는다", async () => {
    const text = 'ERROR 실패\nTraceback (most recent call last):\n  File "main.py"\n    pay()\nKeyError: 3\nINFO ok\n';
    vi.stubGlobal("fetch", async () => json({ text, truncated: false, readAt: "2026-12-01T00:00:00Z" }));
    const user = userEvent.setup();
    view();
    await user.click(screen.getByRole("button", { name: "로그 보기" }));
    const more = await screen.findByRole("button", { name: "이어지는 4줄 보기" });
    expect(screen.getByText("KeyError: 3")).toBeInTheDocument();
    expect(screen.queryByText(/main\.py/)).toBeNull();
    expect(screen.getByText("6줄")).toBeInTheDocument();
    await user.click(more);
    expect(screen.getByText(/main\.py/).textContent).toBe('Traceback (most recent call last):\n  File "main.py"\n    pay()\nKeyError: 3');
    await user.click(screen.getByRole("button", { name: "접기" }));
    expect(screen.queryByText(/main\.py/)).toBeNull();

    await user.type(screen.getByRole("searchbox", { name: "로그에서 찾기" }), "pay");
    expect(screen.getByText(/main\.py/)).toBeInTheDocument();
    expect(screen.getByText("6줄 중 5줄")).toBeInTheDocument();
    await user.clear(screen.getByRole("searchbox", { name: "로그에서 찾기" }));
    await user.click(screen.getByRole("button", { name: /^ERROR/ }));
    expect(screen.queryByText("KeyError: 3")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^ERROR/ }));
    await user.click(screen.getByLabelText("원문"));
    expect(screen.getByText(/main\.py/).textContent).toBe('  File "main.py"');
  });

  it("JSON 은 펼쳐서 필드를 보고, 찾기와 레벨로 줄이고, 원문으로 바꾼다", async () => {
    const json1 = '{"level":"ERROR","msg":"주문 조회 실패","order_id":8159,"stack":"Traceback:\\n  File main.py"}';
    vi.stubGlobal("fetch", async () => json({ text: `2026-12-01T00:00:00Z ${json1}\n2026-12-01T00:00:01Z INFO  plain  text\n`, truncated: false, readAt: "2026-12-01T00:00:02Z" }));
    const user = userEvent.setup();
    view();
    await user.click(screen.getByRole("button", { name: "로그 보기" }));
    const row = await screen.findByRole("button", { name: /주문 조회 실패/ });
    expect(row).toHaveTextContent("order_id=8159");
    expect(screen.queryByText(/Traceback/)).toBeNull();
    await user.click(row);
    expect(screen.getByText(/Traceback/).textContent).toBe("Traceback:\n  File main.py");
    expect(screen.getByText(/plain text/).textContent).toBe("INFO  plain  text"); // 공백을 그대로 둔다

    await user.type(screen.getByRole("searchbox", { name: "로그에서 찾기" }), "8159");
    expect(screen.getByText("2줄 중 1줄")).toBeInTheDocument();
    expect(screen.queryByText(/plain text/)).toBeNull();
    await user.clear(screen.getByRole("searchbox", { name: "로그에서 찾기" }));
    await user.click(screen.getByRole("button", { name: /^ERROR/ }));
    expect(screen.queryByText("주문 조회 실패")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^ERROR/ }));
    await user.click(screen.getByLabelText("원문"));
    expect(screen.getByText(/"order_id":8159/).textContent).toBe(json1);
  });

  it("잘린 로그와 빈 로그를 알린다", async () => {
    vi.stubGlobal("fetch", async () => json({ text: "", truncated: true, readAt: "2026-12-01T00:00:00Z" }));
    view();
    await userEvent.setup().click(screen.getByRole("button", { name: "로그 보기" }));
    expect(await screen.findByText("(로그가 없습니다)")).toBeInTheDocument();
    expect(screen.getByText(/1MiB를 넘어/)).toBeInTheDocument();
  });

  it("거부한 이유를 보여 준다", async () => {
    vi.stubGlobal("fetch", async () => json({ error: { code: "kubernetes_forbidden", message: "RBAC 이 막았습니다" } }, 403));
    view();
    await userEvent.setup().click(screen.getByRole("button", { name: "로그 보기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("RBAC 이 막았습니다");
  });

  /** 이어보기 응답. send 로 보낼 것을 넣는다. */
  const stubFollow = () => {
    let out: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) });
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(body));
    vi.stubGlobal("fetch", fetch);
    const raw = (b: Uint8Array) => out?.enqueue(b);
    return { fetch, raw, send: (e: object) => raw(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)), drop: () => out?.close() };
  };

  it("이어보기는 새 줄을 더하고, 나뉘어 와도 잇고, 멈추면 남겨 둔다", async () => {
    const { fetch, raw, send } = stubFollow();
    const user = userEvent.setup();
    view();
    await user.click(screen.getByRole("button", { name: "이어보기" }));
    expect(screen.getByText("새 로그를 기다리는 중입니다.")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/v1/live/pods/logs/follow", expect.objectContaining({ body: JSON.stringify({ ...pod, container: "app", lines: 500 }) }));
    send({});
    send({ text: "first\nsec" });
    expect(await screen.findByText("first")).toBeInTheDocument();
    expect(screen.queryByText("sec")).toBeNull(); // 끝나지 않은 줄
    const bytes = new TextEncoder().encode(`data: ${JSON.stringify({ text: "ond 가\n" })}\n\n`);
    raw(bytes.slice(0, 19)); // 글자 가운데에서 나뉜다
    raw(bytes.slice(19));
    expect(await screen.findByText("second 가")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "멈추기" }));
    expect(screen.getByText("이어보기를 멈췄습니다.")).toBeInTheDocument();
    expect(screen.getByText("first")).toBeInTheDocument();
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("권한이 없어지면 받은 로그를 지우고, 말없이 끊기면 알리고, 저절로 다시 시작하지 않는다", async () => {
    const user = userEvent.setup();
    const denied = stubFollow();
    view();
    await user.click(screen.getByRole("button", { name: "이어보기" }));
    denied.send({ text: "first\n" });
    await screen.findByText("first");
    denied.send({ end: "denied" });
    expect(await screen.findByRole("alert")).toHaveTextContent("권한이 바뀌어");
    expect(screen.queryByText("first")).toBeNull();

    const lost = stubFollow();
    await user.click(screen.getByRole("button", { name: "이어보기" }));
    lost.send({ text: "half" });
    lost.drop();
    expect(await screen.findByText(/연결이 끊겼습니다/)).toBeInTheDocument();
    expect(screen.getByText("half")).toBeInTheDocument(); // 마지막 줄은 끝나지 않았어도 보여 준다
    expect(lost.fetch).toHaveBeenCalledTimes(1);
  });

  it("재시작한 컨테이너는 경계 줄을 두고, 누르면 재시작 전 로그를 바로 읽는다", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json({ text: "after", truncated: false, readAt: "2026-12-01T00:00:00Z" }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    renderApp(<PodLogsView pod={pod} containers={["app"]} restarts={3} />);
    await user.click(screen.getByRole("button", { name: "로그 보기" }));
    const note = await screen.findByRole("note", { name: "재시작 경계" });
    expect(note).toHaveTextContent("마지막 재시작 뒤의 로그입니다 · 재시작 3번");
    await user.click(screen.getByRole("button", { name: "재시작 전 로그 보기" }));
    expect(await screen.findByText("재시작 전 컨테이너의 마지막 로그입니다")).toBeInTheDocument();
    expect(screen.getByLabelText("재시작 전 로그")).toBeChecked();
    expect(fetch).toHaveBeenLastCalledWith("/api/v1/live/pods/logs", expect.objectContaining({ body: JSON.stringify({ ...pod, container: "app", previous: true, lines: 500 }) }));
  });

  it("재시작하지 않았으면 경계 줄이 없다", async () => {
    vi.stubGlobal("fetch", async () => json({ text: "only", truncated: false, readAt: "2026-12-01T00:00:00Z" }));
    view();
    await userEvent.setup().click(screen.getByRole("button", { name: "로그 보기" }));
    await screen.findByText("only");
    expect(screen.queryByRole("note", { name: "재시작 경계" })).toBeNull();
  });

  it("재시작 전 로그는 이어볼 수 없다", async () => {
    view();
    await userEvent.setup().click(screen.getByLabelText("재시작 전 로그"));
    expect(screen.queryByRole("button", { name: "이어보기" })).toBeNull();
  });

  it("취소한 뒤에 온 로그는 보여 주지 않는다", async () => {
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (answer = resolve)));
    const user = userEvent.setup();
    view();
    await user.click(screen.getByRole("button", { name: "로그 보기" }));
    await user.click(screen.getByRole("button", { name: "읽는 중, 취소" }));
    answer(json({ text: "late", truncated: false, readAt: "2026-12-01T00:00:00Z" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("late")).toBeNull();
  });
});
