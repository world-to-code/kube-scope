import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import type { Channel, ChannelMessage } from "../../api/types";
import { actionTarget } from "../../lib/chat";
import { renderApp } from "../../test/utils";
import ChannelsPage from "./ChannelsPage";

/** 타임라인의 알림 카드 (위의 "발생 중" 요약 줄에도 같은 제목이 있으므로 카드 안의 것을 찾는다) */
async function card(title: string): Promise<HTMLElement> {
  const els = await screen.findAllByText(title);
  for (const el of els) {
    const a = el.closest<HTMLElement>("article");
    if (a) return a;
  }
  throw new Error(`${title} 카드 없음`);
}

const box = (el: HTMLElement, sel: string): HTMLElement => {
  const found = el.closest<HTMLElement>(sel);
  if (!found) throw new Error(`${sel} 없음`);
  return found;
};

const DEMO: Channel = {
  id: "c1", unit: "team", name: "demo 알림", description: "demo 네임스페이스", unread: 2, firing: 1, canManage: true, canAsk: false,
  routes: [{ source: "alertmanager", matchers: [{ label: "namespace", op: "=", value: "demo" }] }],
};
const VIEW: Channel = { ...DEMO, id: "c2", name: "보안", description: "", routes: null, canManage: false, unread: 0, firing: 0 };
const msg = (id: number, patch: Partial<ChannelMessage>): ChannelMessage => ({
  id, source: "alertmanager", kind: "alert", title: "", labels: {}, links: [], createdAt: "2026-12-03T00:00:00Z", updatedAt: "2026-12-03T00:00:00Z", ...patch,
});
const FIRING = msg(2, { status: "firing", severity: "critical", title: "DemoWebshell", labels: { namespace: "demo", alertname: "DemoWebshell", pod: "demo-app-x2" }, body: "웹셸 의심", links: [{ label: "런북", url: "https://rb/x" }] });
const RESOLVED = msg(1, { status: "resolved", severity: "warning", title: "DemoHighErrorRate", endsAt: "2026-12-03T00:10:00Z" });

// 대화: 질문 10 → 답 11, 이어서 묻기 12 (아직 답 없음, 챗봇이 가져감). 질문 20 은 챗봇이 오래 가져가지 않음.
const old = new Date(Date.now() - 30 * 60_000).toISOString();
const CONVERSATION: ChannelMessage[] = [
  msg(20, { source: "kubescope", kind: "question", thread: "20", status: "asked", title: "오래된 질문", body: "오래된 질문", authorName: "dev", createdAt: old, updatedAt: old }),
  msg(12, { source: "kubescope", kind: "question", thread: "10", status: "taken", title: "메모리는?", body: "메모리는?", authorName: "dev", createdAt: new Date().toISOString(),
    labels: { about_uid: "u-web", about_kind: "Deployment", about_namespace: "demo", about_name: "demo-app", about_at: "2026-12-03T15:50:00Z" } }),
  msg(11, { source: "chatops", kind: "answer", thread: "10", title: "답", body: "원인: 메모리 누수", labels: { tools: "get_events,list_pods" } }),
  msg(10, { source: "kubescope", kind: "question", thread: "10", status: "taken", title: "왜 느려?", body: "demo-app 왜 느려?", authorName: "dev" }),
  msg(3, { source: "chatops", kind: "bot", title: "조사 결과 · 주의" }),
];

// 버튼이 있는 챗봇 글: 31 은 아직 아무도 안 누름, 32 는 누른 뒤 챗봇이 처리하는 중
const CARDS: ChannelMessage[] = [
  msg(32, { source: "chatops", kind: "bot", title: "격리 알림", body: "demo-app-x 를 격리했습니다", acting: { action: "sec_delete_pod", by: "boss", status: "taken", at: new Date().toISOString() },
    actions: [{ id: "sec_delete_pod", value: "demo/x", label: "격리 파드 삭제 (조사 끝)", style: "danger", confirm: { title: "격리 파드 삭제", text: "`x` 를 지웁니다.", ok: "삭제" } }] }),
  msg(31, { source: "chatops", kind: "bot", title: "조사 결과 · 주의", body: "원인: OOM",
    actions: [{ id: "act_restart", value: "p-1", label: "재시작 승인", confirm: { title: "restart demo/demo-app", text: "`demo/demo-app` 파드를 하나씩 다시 시작합니다.", ok: "실행" } }] }),
];

interface Sent { method: string; path: string; body: unknown }
let sent: Sent[] = [];
let channels: Channel[] = [];
let extra: Record<string, unknown> = {};

function setup(path: string, units = [{ id: "team", parent: "", name: "팀", can: ["channel.manage"] }]) {
  sent = [];
  const routes: Record<string, unknown> = {
    "/channels": { items: channels },
    "/channels/c1/messages": { items: [FIRING, RESOLVED], next: 0 },
    "/channels/c1/hooks": { items: [{ id: "h1", channel: "c1", name: "n8n", createdAt: "2026-12-01T00:00:00Z", createdBy: "boss", expiresAt: "2027-12-01T00:00:00Z" }] },
    "/channels/c2/messages": { items: [], next: 0 },
    "/channels/c3/messages": { items: CONVERSATION, next: 0 },
    "/channels/c4/messages": { items: CARDS, next: 0 },
    "/channels/unsorted/messages": { items: [msg(9, { status: "firing", severity: "info", title: "시험 알림", labels: { alertname: "KubeTest", severity: "info" } })], next: 0 },
    "/access/directory": { units, users: [], groups: [], members: [], grants: [] },
    ...extra,
    "/quarantine": { from: "", to: "", items: [{ pod: { uid: "p", kind: "Pod", namespace: "demo", name: "demo-app-x2" }, workload: null, app: "demo-app", reason: "웹셸", quarantinedAt: null, state: "held", stateAt: "2026-12-03T00:00:00Z", phase: "Running", node: "" }] },
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input), "http://x");
    const p = u.pathname.replace("/api/v1", "");
    if (init?.method) {
      sent.push({ method: init.method, path: p, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (p === "/channels" && init.method === "POST") return new Response(JSON.stringify({ id: "c9" }));
      if (p.endsWith("/ask")) return new Response(JSON.stringify({ id: 50 }));
      if (p.endsWith("/routes/preview")) return new Response(JSON.stringify({ days: 7, total: 120, match: 14, unsorted: 3 }));
      if (p.endsWith("/hooks") && init.method === "POST") return new Response(JSON.stringify({ token: "ksh_secret", info: { id: "h2", channel: "c1", name: "am", createdAt: "", createdBy: "boss", expiresAt: "2027-06-01T00:00:00Z" } }));
      return new Response(null, { status: 204 });
    }
    // 발생 중만 달라고 하면 발생 중인 것만
    if (p === "/channels/c1/messages" && u.searchParams.get("firing") === "true") return new Response(JSON.stringify({ items: [FIRING], next: 0 }));
    return new Response(JSON.stringify(routes[p] ?? {}), { status: p in routes ? 200 : 404 });
  }));
  renderApp(
    <Routes>
      <Route path="/channels/:id?" element={<ChannelsPage />} />
    </Routes>,
    path,
  );
  return userEvent.setup();
}

beforeEach(() => {
  channels = [DEMO, VIEW];
  extra = {};
  vi.stubGlobal("scrollTo", vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

describe("채널", () => {
  it("목록에 발생 중인 수와 새 글 수를 보이고, 관리 영역이 있으면 만들 수 있다", async () => {
    const user = setup("/channels");
    const row = box(await screen.findByText("demo 알림"), "a");
    expect(within(row).getByText("발생 중 1")).toBeTruthy();
    expect(within(row).getByText("새 글 2")).toBeTruthy();
    expect(within(box(screen.getByText("보안"), "a")).getByText("새 글 없음")).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "채널 만들기" }));
    await user.type(within(screen.getByRole("dialog", { name: "채널 만들기" })).getByLabelText("이름"), "운영");
    await user.click(screen.getByRole("button", { name: "만들기" }));
    await waitFor(() => expect(sent).toContainEqual({ method: "POST", path: "/channels", body: { unit: "team", name: "운영", description: "" } }));
    // 첫 조건이 없으면 연결 조건은 저장하지 않는다
    expect(sent.some((x) => x.method === "PUT")).toBe(false);
  });

  it("채널 만들기: 받을 것과 첫 조건까지 한 번에 저장한다", async () => {
    const user = setup("/channels");
    await user.click(await screen.findByRole("button", { name: "채널 만들기" }));
    const dialog = within(screen.getByRole("dialog", { name: "채널 만들기" }));
    await user.type(dialog.getByLabelText("이름"), "shop 알림");
    await user.click(dialog.getByRole("radio", { name: "Alertmanager 만" }));
    await user.type(dialog.getByLabelText("값"), "shop");
    await user.click(dialog.getByRole("button", { name: "만들기" }));
    await waitFor(() =>
      expect(sent).toContainEqual({ method: "PUT", path: "/channels/c9", body: { name: "shop 알림", description: "", routes: [{ source: "alertmanager", matchers: [{ label: "namespace", op: "=", value: "shop" }] }] } }),
    );
  });

  it("질문방: 목록에서 따로 보이고, 방에는 챗봇이 보는 범위와 리소스 링크, 지우기가 있다 (설정 없음)", async () => {
    const room = { ...VIEW, id: "r1", name: "Deployment web", description: "", canAsk: true, room: { uid: "d-1", kind: "Deployment", namespace: "demo", name: "web" } };
    channels = [DEMO, room];
    setup("/channels");
    const section = await screen.findByRole("region", { name: "내 질문방" });
    expect(within(section).getByRole("link", { name: /Deployment web/ }).getAttribute("href")).toBe("/channels/r1");
    channels = [DEMO, room];
    vi.unstubAllGlobals();
    vi.stubGlobal("scrollTo", vi.fn());
    setup("/channels/r1");
    expect(await screen.findByText(/챗봇은 내 권한으로 demo 네임스페이스 안에서만 조회합니다/)).toBeTruthy();
    expect(screen.getByText("나만 봅니다")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Deployment demo/web 보기" })[0]?.getAttribute("href")).toBe("/explore?namespace=demo&uid=d-1");
    expect(screen.getAllByRole("button", { name: "질문방 지우기" }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "설정" })).toBeNull();
  });

  it("관리 영역이 없으면 만들기가 없다", async () => {
    setup("/channels", []);
    await screen.findByText("demo 알림");
    expect(screen.queryByRole("button", { name: "만들기" })).toBeNull();
  });

  it("기록: 시간순 타임라인, 위에 발생 중 요약, 카드를 펼치면 본문·라벨·링크, 본 것까지 읽음으로 적는다", async () => {
    const user = setup("/channels/c1");
    const firingCard = await card("DemoWebshell");
    expect(within(firingCard).getByText("심각")).toBeTruthy();
    // 가리키는 파드가 격리됐으면 카드에 표시하고 격리 보기로 잇는다
    expect((await within(firingCard).findByRole("link", { name: "격리 중" })).getAttribute("href")).toBe("/security?view=quarantine&namespace=demo");
    expect(within(await card("DemoHighErrorRate")).getByText("해소됨")).toBeTruthy();
    // 오래된 것이 위: 해소된 알림(1)이 발생 중인 알림(2)보다 앞
    expect(screen.getByText("DemoHighErrorRate").compareDocumentPosition(screen.getAllByText("DemoWebshell").at(-1) as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 위의 요약 줄: 발생 중 수와 제목, 누르면 펼친다
    const bar = screen.getByRole("region", { name: "발생 중인 알림" });
    await user.click(within(bar).getByRole("button", { name: /발생 중 1/ }));
    expect(within(bar).getByRole("article")).toBeTruthy();
    await user.click(within(firingCard).getByRole("button", { name: /DemoWebshell/ }));
    expect(within(firingCard).getByText("웹셸 의심")).toBeTruthy();
    expect(within(firingCard).getByRole("link", { name: "런북" }).getAttribute("href")).toBe("https://rb/x");
    expect(within(firingCard).getByRole("link", { name: "demo-app-x2 보기" })).toHaveAttribute("href", "/find?kind=Pod&namespace=demo&name=demo-app-x2");
    expect(within(firingCard).getByRole("link", { name: "장애 기록" })).toBeInTheDocument();
    expect(within(firingCard).getByText(/아직 해소되지 않음/)).toBeTruthy();
    // 일반 채널에는 채널로 보내기가 없다
    expect(within(firingCard).queryByRole("button", { name: "채널로 보내기" })).toBeNull();
    await waitFor(() => expect(sent).toContainEqual({ method: "POST", path: "/channels/c1/read", body: { lastId: 2 } }));
  });

  it("알림이 멈췄어도 그 파드가 아직 격리 중이면 '해소됨' 이 아니라 '알림 멈춤'", async () => {
    const stopped = msg(5, { status: "resolved", severity: "critical", title: "DemoWebshellRepeated", endsAt: "2026-12-03T00:10:00Z", labels: { namespace: "demo", alertname: "DemoWebshellRepeated", pod: "demo-app-x2" } });
    extra = { "/channels/c1/messages": { items: [stopped, RESOLVED], next: 0 } };
    setup("/channels/c1");
    const c = await card("DemoWebshellRepeated");
    expect(await within(c).findByText("알림 멈춤")).toBeTruthy();
    expect(within(c).queryByText("해소됨")).toBeNull();
    expect(within(await card("DemoHighErrorRate")).getByText("해소됨")).toBeTruthy();
  });

  it("런타임 이상 판단 알림과 그 조사 결과에서 보안 화면의 판단 근거로 잇는다", async () => {
    const labels = { namespace: "demo", alertname: "RuntimeSessionCritical", pod: "attack-lab-python-1", category: "security" };
    extra = {
      "/channels/c2/messages": {
        items: [
          msg(30, { status: "firing", severity: "critical", title: "RuntimeSessionCritical", labels }),
          msg(31, { source: "chatops", kind: "bot", title: "조사 결과 · 주의 · attack-lab-python 앱이 셸(dash) 실행", body: "RCE 세션 탐지", labels }),
        ],
        next: 0,
      },
    };
    setup("/channels/c2");
    const alert = await card("RuntimeSessionCritical");
    const href = "/security?view=runtime&namespace=demo&pod=attack-lab-python-1";
    expect(within(alert).getByRole("link", { name: "판단 근거 보기" }).getAttribute("href")).toBe(href);
    const links = await screen.findAllByRole("link", { name: "판단 근거 보기" });
    expect(links).toHaveLength(2);
    expect(links.every((l) => l.getAttribute("href") === href)).toBe(true);
    // 격리되지 않은 파드라 격리 표시는 없다
    expect(within(alert).queryByRole("link", { name: /격리/ })).toBeNull();
  });

  it("보기만 하는 사람에게는 설정이 없다", async () => {
    setup("/channels/c2?tab=settings");
    await screen.findByText("아직 들어온 글이 없습니다");
    expect(screen.queryByRole("button", { name: "설정" })).toBeNull();
    expect(screen.queryByRole("heading", { name: /받는 토큰/ })).toBeNull();
  });

  it("관리자가 보는 빈 채널: 연결 조건도 받는 토큰도 없으면 글이 들어올 길이 없다고 알린다", async () => {
    channels = [DEMO, { ...VIEW, canManage: true, routes: [] }];
    extra = { "/channels/c2/hooks": { items: [] } };
    setup("/channels/c2");
    expect(await screen.findByText(/글이 들어올 길이 없습니다/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "설정 열기" }).getAttribute("href")).toBe("/channels/c2?tab=settings");
  });

  it("설정: 연결 조건을 고쳐 저장하고, 받는 토큰은 한 번만 보인다", async () => {
    const user = setup("/channels/c1?tab=settings");
    const value = await screen.findByLabelText("조건 1 라벨 1 값");
    await user.clear(value);
    await user.type(value, "demo|shop");
    await user.selectOptions(screen.getByLabelText("조건 1 라벨 1 비교"), "=~");
    // 저장 전에 지난 7일의 글로 미리 본다 (입력이 멈춘 뒤 한 번)
    expect(await screen.findByRole("status", { name: "지난 7일이면" }, { timeout: 2000 })).toHaveTextContent("알림 120건 가운데 14건이 이 채널로 옵니다 · 그중 3건은 지금 기타 알림에 있습니다");
    await waitFor(() => expect(sent.filter((x) => x.path === "/channels/c1/routes/preview").at(-1)).toEqual({ method: "POST", path: "/channels/c1/routes/preview", body: { routes: [{ source: "alertmanager", matchers: [{ label: "namespace", op: "=~", value: "demo|shop" }] }] } }));
    await user.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(sent).toContainEqual({
        method: "PUT", path: "/channels/c1",
        body: { name: "demo 알림", description: "demo 네임스페이스", routes: [{ source: "alertmanager", matchers: [{ label: "namespace", op: "=~", value: "demo|shop" }] }] },
      }),
    );
    expect(await screen.findByText(/저장했습니다/)).toBeTruthy();

    // 설정은 탭 셋: 이름과 연결 조건 · 받는 토큰 · 지우기
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(expect.arrayContaining(["이름과 연결 조건", "받는 토큰", "지우기"]));
    expect(screen.queryByRole("button", { name: "토큰 만들기" })).toBeNull();
    await user.click(screen.getByRole("tab", { name: "받는 토큰" }));
    expect(screen.getByTestId("location")).toHaveTextContent("view=hooks");
    expect(await screen.findByText("n8n")).toBeTruthy();
    await user.type(screen.getByLabelText("이름 (어디서 쓰는지)"), "am");
    await user.click(screen.getByRole("button", { name: "토큰 만들기" }));
    expect(await screen.findByText("ksh_secret")).toBeTruthy();
    expect(sent).toContainEqual({ method: "POST", path: "/channels/c1/hooks", body: { name: "am", days: 180 } });
  });

  it("기타 알림: 심각도를 한글로, 알림 이름을 골라 채널의 연결 조건에 더한다", async () => {
    channels = [DEMO, VIEW, { ...DEMO, id: "unsorted", name: "기타 알림", description: "", routes: null, unread: 1, firing: 1 }];
    const user = setup("/channels/unsorted");
    const c = await card("시험 알림");
    await user.click(within(c).getByRole("button", { name: /시험 알림/ }));
    expect(within(c).getByText("정보")).toBeTruthy();
    // 보기만 하는 채널(보안)은 고를 수 없다
    expect(within(c).queryByRole("option", { name: "보안" })).toBeNull();
    await user.click(within(c).getByRole("button", { name: "채널로 보내기" }));
    await waitFor(() =>
      expect(sent).toContainEqual({
        method: "PUT", path: "/channels/c1",
        body: { name: "demo 알림", description: "demo 네임스페이스", routes: [...(DEMO.routes ?? []), { source: "any", matchers: [{ label: "alertname", op: "=", value: "KubeTest" }] }] },
      }),
    );
    expect(await screen.findByText(/연결 조건에 더했습니다/)).toBeTruthy();
    await waitFor(() => expect(sent).toContainEqual({ method: "POST", path: "/channels/unsorted/read", body: { lastId: 9 } }));
  });

  it("묻기: 질문·답이 대화처럼, 아래 입력창에서 Enter 로 묻고 답에서 이어서 묻는다", async () => {
    channels = [{ ...DEMO, id: "c3", name: "운영", canAsk: true, unread: 0, firing: 0 }];
    const user = setup("/channels/c3");
    const q = await screen.findByText("demo-app 왜 느려?");
    expect(screen.getByText("메모리 누수", { exact: false })).toBeTruthy();
    // 답 아래 챗봇이 조회한 도구
    expect(screen.getByText("get_events · list_pods")).toBeTruthy();
    // 시간순: 질문 10 → 답 11 → 질문 12 → 기다림
    expect(q.compareDocumentPosition(screen.getByText("메모리 누수", { exact: false })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(/답을 준비하고 있습니다/)).toBeTruthy();
    expect(screen.getByText(/받지 못했습니다/)).toBeTruthy();
    // 챗봇 알림 글도 타임라인에
    // 머리 줄은 "챗봇 · 조사 결과" 처럼 쓴 쪽과 단계
    expect(screen.getAllByText("· 조사 결과", { exact: false }).length).toBeGreaterThan(0);
    expect(screen.getAllByText("주의").length).toBeGreaterThan(0);
    // 리소스를 보며 물은 질문에는 그 리소스(와 시점)로 돌아가는 링크
    expect(screen.getByRole("link", { name: /Deployment.*demo\/demo-app.*시점/ }).getAttribute("href")).toBe("/explore?uid=u-web&namespace=demo&at=2026-12-03T15%3A50%3A00Z");
    // 새 질문: Enter 로 보낸다 (Shift+Enter 는 줄바꿈)
    const input = screen.getByLabelText("챗봇에게 물어보기");
    await user.type(input, "  노드{Shift>}{Enter}{/Shift}상태는?  {Enter}");
    await waitFor(() => expect(sent).toContainEqual({ method: "POST", path: "/channels/c3/ask", body: { text: "노드\n상태는?", thread: "" } }));
    // 답에서 이어서 묻기
    await user.click(screen.getByRole("button", { name: "이어서 묻기" }));
    expect(screen.getByText(/이어서 묻기: 왜 느려\?/)).toBeTruthy();
    await user.type(input, "CPU 는?");
    await user.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() => expect(sent).toContainEqual({ method: "POST", path: "/channels/c3/ask", body: { text: "CPU 는?", thread: "10" } }));
  });

  it("묻기: 챗봇의 자리표시 글 대신 움직이는 기다림 표시, 한 줄짜리 답도 본문이 보인다", async () => {
    const now = new Date().toISOString();
    const later = new Date(Date.now() + 5000).toISOString();
    channels = [{ ...DEMO, id: "c5", name: "운영", canAsk: true, unread: 0, firing: 0 }];
    const items = [
      msg(73, { source: "chatops", kind: "answer", thread: "72", title: "확인하고 있습니다.", body: "확인하고 있습니다.", createdAt: now, updatedAt: now }),
      msg(72, { source: "kubescope", kind: "question", thread: "72", status: "taken", title: "CPU 는?", body: "CPU 는?", authorName: "dev", createdAt: now }),
      msg(71, { source: "chatops", kind: "answer", thread: "70", title: "모두 정상입니다.", body: "모두 정상입니다.", createdAt: now, updatedAt: later }),
      msg(70, { source: "kubescope", kind: "question", thread: "70", status: "taken", title: "괜찮아?", body: "괜찮아?", authorName: "dev", createdAt: now }),
    ];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const p = new URL(String(input), "http://x").pathname.replace("/api/v1", "");
      const body = p === "/channels" ? { items: channels } : p === "/channels/c5/messages" ? { items, next: 0 } : {};
      return new Response(JSON.stringify(body));
    }));
    renderApp(
      <Routes>
        <Route path="/channels/:id?" element={<ChannelsPage />} />
      </Routes>,
      "/channels/c5",
    );
    expect(await screen.findByText("모두 정상입니다.")).toBeTruthy();
    expect(screen.queryByText("확인하고 있습니다.")).toBeNull();
    expect(screen.getAllByRole("status").some((e) => /답을 준비하고 있습니다\d+초/.test(e.textContent ?? ""))).toBe(true);
  });

  it("보는 동안 온 글만 떠오르고, 열 때 있던 글은 움직이지 않는다", async () => {
    const now = new Date().toISOString();
    channels = [{ ...DEMO, id: "c7", name: "운영", canAsk: true, unread: 0, firing: 0 }];
    const items = [msg(90, { source: "kubescope", kind: "question", thread: "90", status: "taken", title: "먼저 글", body: "먼저 글", authorName: "dev", createdAt: now })];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), "http://x").pathname.replace("/api/v1", "");
      if (init?.method === "POST" && p !== "/channels/c7/read") {
        items.unshift(msg(91, { source: "kubescope", kind: "question", thread: "91", status: "taken", title: "나중 글", body: "나중 글", authorName: "dev", createdAt: now }));
        return new Response(JSON.stringify({ id: 91 }));
      }
      const body = p === "/channels" ? { items: channels } : p === "/channels/c7/messages" ? { items, next: 0 } : {};
      return new Response(JSON.stringify(body));
    }));
    renderApp(
      <Routes>
        <Route path="/channels/:id?" element={<ChannelsPage />} />
      </Routes>,
      "/channels/c7",
    );
    const user = userEvent.setup();
    expect((await screen.findByText("먼저 글")).closest(".rise-in")).toBeNull();
    await user.type(screen.getByRole("textbox"), "나중 글{Enter}");
    await waitFor(() => expect(items.length).toBe(2));
    await waitFor(() => expect(screen.getAllByText("나중 글").some((e) => e.closest(".rise-in"))).toBe(true));
    expect(screen.getByText("먼저 글").closest(".rise-in")).toBeNull();
  });

  it("새 답은 앞에서부터 드러나고, 창이 가려져 requestAnimationFrame 이 멈춰도 곧 전체가 보인다", async () => {
    const now = new Date().toISOString();
    const text = "최근 3시간 동안 이벤트가 없습니다.\nkube-system 로그는 볼 권한이 없어 조회하지 않았습니다.";
    channels = [{ ...DEMO, id: "c6", name: "운영", canAsk: true, unread: 0, firing: 0 }];
    const items = [
      msg(81, { source: "chatops", kind: "answer", thread: "80", title: "최근 3시간 동안", body: text, createdAt: now, updatedAt: now }),
      msg(80, { source: "kubescope", kind: "question", thread: "80", status: "taken", title: "이벤트?", body: "이벤트?", authorName: "dev", createdAt: now }),
    ];
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const p = new URL(String(input), "http://x").pathname.replace("/api/v1", "");
      const body = p === "/channels" ? { items: channels } : p === "/channels/c6/messages" ? { items, next: 0 } : {};
      return new Response(JSON.stringify(body));
    }));
    renderApp(
      <Routes>
        <Route path="/channels/:id?" element={<ChannelsPage />} />
      </Routes>,
      "/channels/c6",
    );
    await screen.findByText("이벤트?");
    // 처음에는 일부만
    expect(screen.queryByText(/조회하지 않았습니다\.$/)).toBeNull();
    expect(await screen.findByText(/볼 권한이 없어 조회하지 않았습니다\.$/, {}, { timeout: 3000 })).toBeTruthy();
  });

  it("버튼: 확인 창을 거쳐 누르고, 처리 중인 글은 누른 사람과 상태를 보이며 잠근다", async () => {
    channels = [{ ...DEMO, id: "c4", name: "운영", canAct: true, unread: 0, firing: 0 }];
    const user = setup("/channels/c4");
    await user.click(await screen.findByRole("button", { name: "재시작 승인" }));
    const dialog = screen.getByRole("dialog", { name: "restart demo/demo-app" });
    expect(within(dialog).getByText("demo/demo-app 파드를 하나씩 다시 시작합니다.")).toBeTruthy();
    expect(within(dialog).getByText("이 채널의 ‘챗봇 조치 승인’ 권한 있음")).toBeTruthy();
    expect(within(dialog).getByText(/승인으로 실행합니다/)).toBeTruthy();
    // 취소하면 보내지 않는다
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "재시작 승인" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "실행" }));
    await waitFor(() => expect(sent).toContainEqual({ method: "POST", path: "/channels/c4/messages/31/act", body: { action: "act_restart" } }));
    // 처리 중인 글
    expect((screen.getByRole("button", { name: "격리 파드 삭제 (조사 끝)" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/boss 님이 ‘격리 파드 삭제 \(조사 끝\)’ 을 승인했습니다 · 챗봇이 처리하고 있습니다/)).toBeTruthy();
  });

  it("챗봇 글의 스레드 답글은 카드 하나로 묶이고, 카드를 누르면 옆에 열려 수정안 버튼을 누를 수 있다", async () => {
    channels = [{ ...DEMO, id: "c5", name: "운영", canAct: true, unread: 0, firing: 0 }];
    extra = {
      "/channels/c5/messages": {
        items: [
          msg(53, { source: "chatops", kind: "bot", parent: "999.1", fingerprint: "999.2", title: "-", body: "위 글이 지난 답글" }),
          msg(52, { source: "chatops", kind: "bot", parent: "171.2", fingerprint: "171.5", title: "-", body: "수정안 · PR 을 올릴 수 있음",
            actions: [{ id: "act_fix_pr", value: "f3a9c1aa00bb", label: "PR 올리기", style: "primary" }] }),
          msg(51, { source: "chatops", kind: "bot", parent: "171.2", fingerprint: "171.3", title: "-", body: "상세 조사: 메모리 한도 1Gi 에서 OOMKilled" }),
          msg(49, { source: "chatops", kind: "bot", fingerprint: "160.1", title: "수정안 · 병합됨", body: "수정안 · 병합됨\n사건 #700 · 수정안 `aaaabbbbcccc` · 시도 1번" }),
          msg(50, { source: "chatops", kind: "bot", fingerprint: "171.2", title: "조사 결과 · loki", body: "원인: 메모리 한도",
            actions: [{ id: "fix_make", value: "812", label: "수정안 만들기" }] }),
        ],
        next: 0,
      },
    };
    const user = setup("/channels/c5");
    // 채널에는 카드만: 마지막 진행과 답글 수
    const card = await screen.findByRole("article", { name: "loki" });
    expect(within(card).getByText("답글 2개")).toBeTruthy();
    expect(within(card).getByText("승인 기다림")).toBeTruthy();
    expect(within(card).getByText("PR 을 올릴 수 있음")).toBeTruthy();
    expect(screen.queryByText("상세 조사: 메모리 한도 1Gi 에서 OOMKilled")).toBeNull();
    await user.click(within(card).getByRole("button", { name: "loki 스레드 열기" }));
    const thread = screen.getByRole("region", { name: "스레드" });
    expect(within(thread).getByText("상세 조사: 메모리 한도 1Gi 에서 OOMKilled")).toBeTruthy();
    expect(within(thread).getByText("PR 을 올릴 수 있음")).toBeTruthy();
    // 수정안 진행 글에서 수정안 화면으로 (버튼 값의 id). 버튼이 빠진 뒤에는 꼬리의 "수정안 `id`" 로
    expect(within(thread).getByRole("link", { name: /수정안 화면에서 보기/ })).toHaveAttribute("href", "/fixes/f3a9c1aa00bb");
    expect(within(thread).getAllByRole("link", { name: /수정안 화면에서 보기/ })).toHaveLength(1);
    // 위 글이 불러온 범위에 없으면 채널에 따로 남는다
    expect(within(thread).queryByText("위 글이 지난 답글")).toBeNull();
    expect(screen.getByText("위 글이 지난 답글")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "수정안 만들기" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "승인하고 실행" }));
    await waitFor(() => expect(sent).toContainEqual({ method: "POST", path: "/channels/c5/messages/50/act", body: { action: "fix_make" } }));
    await user.click(within(thread).getByRole("button", { name: "PR 올리기" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "승인하고 실행" }));
    await waitFor(() => expect(sent).toContainEqual({ method: "POST", path: "/channels/c5/messages/52/act", body: { action: "act_fix_pr" } }));
    expect(screen.getAllByRole("link", { name: /수정안 화면에서 보기/ }).map((l) => l.getAttribute("href"))).toContain("/fixes/aaaabbbbcccc");
    await user.click(screen.getByRole("button", { name: "스레드 닫기" }));
    expect(screen.queryByRole("region", { name: "스레드" })).toBeNull();
  });

  it("버튼: 조치 승인 권한이 없으면 잠그고 안내한다", async () => {
    channels = [{ ...DEMO, id: "c4", name: "운영", canAct: false, unread: 0, firing: 0 }];
    setup("/channels/c4");
    expect((await screen.findByRole("button", { name: "재시작 승인" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/‘챗봇 조치 승인’ 권한이 있어야 누를 수 있습니다\. Slack/)).toBeTruthy();
  });

  it("묻기 권한이 없으면 입력창 대신 안내가 있다", async () => {
    setup("/channels/c1");
    await card("DemoWebshell");
    expect(screen.queryByLabelText("챗봇에게 물어보기")).toBeNull();
    expect(screen.getByText(/권한이 있어야 합니다/)).toBeTruthy();
  });

  it("없는 채널은 찾을 수 없다고 한다", async () => {
    setup("/channels/zz");
    expect(await screen.findByText("찾을 수 없는 채널입니다")).toBeTruthy();
  });
  it("채널 밖 네임스페이스가 나온 질문은 묻는 사람이 고를 때까지 넘기지 않고, 내 권한으로 넓히기를 고른다", async () => {
    const now = new Date().toISOString();
    channels = [{ ...DEMO, canAsk: true }];
    extra = {
      "/channels/c1/messages": {
        items: [
          msg(60, { source: "kubescope", kind: "question", thread: "60", status: "confirm", title: "aiops 파드", body: "aiops ns 에 있는 파드들 뭐뭐있나", author: "u-me", authorName: "나", labels: { outside: "aiops" }, createdAt: now, updatedAt: now }),
          msg(61, { source: "kubescope", kind: "question", thread: "61", status: "confirm", title: "남의 질문", body: "kube-system 은?", author: "u-other", authorName: "남", labels: { outside: "kube-system" }, createdAt: now, updatedAt: now }),
        ],
        next: 0,
      },
      "/access/me": { id: "u-me", name: "나", root: false, grants: [], catalog: [] },
    };
    const user = setup("/channels/c1");
    const [mine, other] = await screen.findAllByRole("group", { name: "조회 범위 확인" });
    const widen = await within(mine as HTMLElement).findByRole("button", { name: "내 권한으로 묻기" });
    expect(within(mine as HTMLElement).getByText(/이 채널은/).textContent).toContain("demo");
    expect(within(mine as HTMLElement).getByText("aiops")).toBeTruthy();
    expect(within(other as HTMLElement).queryByRole("button")).toBeNull();
    expect(within(other as HTMLElement).getByText(/묻는 사람이 고르기를 기다리고/)).toBeTruthy();
    await user.click(widen);
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: "POST", path: "/channels/c1/questions/60/scope", body: { wide: true } }));
  });
});

describe("조치 대상", () => {
  it("라벨에서 네임스페이스/이름을 읽는다", () => {
    expect(actionTarget({ namespace: "shop", deployment: "web", alertname: "X" })).toBe("shop/web");
    expect(actionTarget({ pod: "web-1" })).toBe("web-1");
    expect(actionTarget(null)).toBe("");
  });
});
