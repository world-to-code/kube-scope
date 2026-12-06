import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { QuarantineResponse, StoryMember, StoryResponse, StoryStep } from "../../api/types";
import { renderApp, stubFetch } from "../../test/utils";
import { SecurityTheater } from "./SecurityTheater";
import { ReplayViewContext, type ReplayView } from "./view";

afterEach(() => vi.unstubAllGlobals());

const pod = { uid: "q", kind: "Pod" as const, namespace: "demo", name: "demo-app-958dm" };
const T = (s: number) => new Date(Date.parse("2026-12-04T08:37:00Z") + s * 1000).toISOString();
const steps: StoryStep[] = [
  { at: T(48), type: "security", source: "tetragon", object: pod, reason: "EXEC", message: '/usr/bin/sh -c "echo; TERM=xterm-256color; exec bash"', parent: "/usr/bin/containerd-shim-runc-v2", userId: 10001 },
  { at: T(49), type: "security", source: "tetragon", object: pod, reason: "EXEC", message: "/usr/bin/bash", parent: "/usr/bin/sh" },
  { at: T(119), type: "event", source: "n8n (격리 라벨)", object: pod, reason: "Quarantined", message: "보안 탐지로 격리됨 (DemoCompromiseBlocked). 원래 라벨을 떼어", severity: "WARN" },
];
const story = { members: [] as StoryMember[], steps } as unknown as StoryResponse;
// 격리 뒤(대응 단계)의 커서. 장면이 쓰는 값만 채운다.
const view = { story, cursor: Date.parse(T(121)), refTime: Date.parse(T(0)), reduced: true, seek: () => {} } as unknown as ReplayView;
const held = (extra: Partial<QuarantineResponse>): QuarantineResponse => ({
  items: [{ pod, workload: null, app: "demo-app", reason: "웹셸", quarantinedAt: T(119), state: "held", stateAt: T(119), phase: "Running", node: "n1" }] as QuarantineResponse["items"],
  from: T(0),
  to: T(200),
  ...extra,
});
const show = (res: QuarantineResponse, v: Partial<ReplayView> = {}) => {
  stubFetch({ "/api/v1/quarantine": () => res });
  renderApp(
    <ReplayViewContext.Provider value={{ ...view, ...v }}>
      <SecurityTheater />
    </ReplayViewContext.Provider>,
  );
};

describe("보안 장면의 격리 라벨", () => {
  it("backend 가 알려 준 라벨과 어노테이션 이름을 그대로 보여 준다", async () => {
    show(held({ label: "sec.example.io/isolated", annotations: { reason: "sec.example.io/reason", quarantinedAt: "sec.example.io/quarantined-at", originalLabels: "sec.example.io/original-labels" } }));
    const scene = await screen.findByRole("region", { name: "보안 장면" });
    expect(await screen.findByText(/sec\.example\.io\/isolated: "true"/)).toBeInTheDocument();
    expect(scene).toHaveTextContent("sec.example.io/original-labels: …");
    expect(scene).toHaveTextContent("sec.example.io/reason: DemoCompromiseBlocked");
    expect(scene).toHaveTextContent("app: demo-app");
    expect(scene).not.toHaveTextContent("kube-chatops");
  });

  it("예전 backend 처럼 이름을 주지 않으면 기본 라벨을 보여 준다", async () => {
    show(held({}));
    const scene = await screen.findByRole("region", { name: "보안 장면" });
    expect(await screen.findByText(/app: demo-app/)).toBeInTheDocument();
    expect(scene).toHaveTextContent('security.kube-chatops/quarantine: "true"');
  });

  it("따로 도는 영상이 아니라 재연 커서를 따른다: 멈추면 도는 것도 멈추고, 단계마다 기록의 시각", async () => {
    show(held({}), { playing: false });
    const scene = await screen.findByRole("region", { name: "보안 장면" });
    expect(scene.className).toContain("th-paused");
    expect(screen.queryByRole("button", { name: "다시 보기" })).toBeNull();
    // Tetragon 첫 경고(48초)와 격리(119초)의 시각이 단계에 붙는다
    const flow = screen.getByRole("region", { name: "탐지 흐름" });
    expect(flow).toHaveTextContent(/실행·차단 기록\d\d:37:48/);
    expect(flow).toHaveTextContent(/Pod 라벨 패치\d\d:38:59/);
  });

});

describe("보안 장면: 웹으로 들어온 사건", () => {
  it("누르면 파드의 접근 로그를 읽어 실제 요청을 길과 터미널에 보인다 (누르기 전에는 읽지 않는다)", async () => {
    const web = { uid: "w", kind: "Pod" as const, namespace: "demo", name: "attack-lab-php-1" };
    const wsteps: StoryStep[] = [
      { at: T(48), type: "security", source: "tetragon", object: web, reason: "EXEC", message: "/bin/sh -c id", parent: "/usr/sbin/apache2 -DFOREGROUND", userId: 33 },
      { at: T(119), type: "event", source: "n8n (격리 라벨)", object: web, reason: "Quarantined", message: "보안 탐지로 격리됨 (DemoWebshellRepeated).", severity: "WARN" },
    ];
    const resource = { ...web, status: "error", reason: "Quarantined", observedAt: T(119), firstSeenAt: T(0), resourceVersion: "1", deleted: false, truncated: false, detail: { spec: { containers: [{ name: "php", image: "php" }] }, status: {} } };
    const logs = [`${T(47)} 10.244.1.97 - - [x] "GET /shell.php?c=id HTTP/1.1" 200 9 "-" "Python-urllib/3.12"`, `${T(150)} 10.244.1.97 - - [x] "GET /later HTTP/1.1" 200 1 "-" "x"`].join("\n");
    const { calls } = stubFetch({
      "/api/v1/quarantine": () => ({ from: T(0), to: T(200), items: [{ pod: web, workload: null, app: "attack-lab-php", reason: "웹셸", quarantinedAt: T(119), state: "held", stateAt: T(119), phase: "Running", node: "n1" }] }),
      "/api/v1/integrations": () => ({ items: [], builtin: [] }),
      "/api/v1/auth/me": () => ({ enabled: true, method: "local", user: { name: "u", groups: [], expiresAt: "2099-01-01T00:00:00Z" } }),
      "/api/v1/access/me": () => ({ id: "u", name: "u", root: true, grants: [], catalog: [], live: true }),
      "/api/v1/resources/w": () => ({ at: T(119), resource, owners: [], children: [], related: [], history: [], events: [] }),
      "/api/v1/live/pods/logs": () => ({ text: logs, truncated: false, readAt: T(200) }),
    });
    renderApp(
      <ReplayViewContext.Provider value={{ ...view, story: { members: [] as StoryMember[], steps: wsteps } as unknown as StoryResponse, cursor: Date.parse(T(60)) }}>
        <SecurityTheater />
      </ReplayViewContext.Provider>,
    );
    const path = await screen.findByLabelText("웹 요청 경로");
    expect(calls.some((c) => c.startsWith("/api/v1/live/pods/logs"))).toBe(false);
    await userEvent.click(await within(path).findByRole("button", { name: "실제 요청 불러오기" }));
    expect(await within(path).findByText(/GET \/shell\.php\?c=id → 200/)).toBeInTheDocument();
    expect(path).toHaveTextContent("10.244.1.97");
    // 터미널에도 그 요청이 명령 앞에, 커서 뒤의 요청은 아직 없다
    const scene = screen.getByRole("region", { name: "보안 장면" });
    expect(scene).toHaveTextContent("← GET /shell.php?c=id 200");
    expect(scene).not.toHaveTextContent("/later");
  });
});

