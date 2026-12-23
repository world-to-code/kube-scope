import { buildTimeline } from "./quarantineTimeline";
import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PodSecurity, Quarantine, QuarantineResponse, QuarantineStory, ResourceRef, RuntimeResponse, SecurityResponse } from "../../api/types";
import { describePolicy } from "../../lib/security";
import { renderApp, stubFetch } from "../../test/utils";
import SecurityPage from "./SecurityPage";
import { PodSecuritySection } from "./PodSecuritySection";

afterEach(() => vi.unstubAllGlobals());

const ref = (kind: ResourceRef["kind"], name: string): ResourceRef => ({ uid: `uid-${name}`, kind, namespace: "demo", name });
const pod = (name: string, patch: Partial<PodSecurity> = {}): PodSecurity => ({
  pod: ref("Pod", name),
  owner: null,
  ingress: "covered",
  egress: "covered",
  policies: [],
  findings: [],
  settings: true,
  partial: false,
  ...patch,
});
const DATA: SecurityResponse = {
  at: "2026-12-01T00:00:00Z",
  collected: { networkPolicies: true, podSettings: true, reports: true },
  pods: [
    pod("safe"),
    pod("web-1", { owner: ref("Deployment", "web"), ingress: "none" }),
    pod("web-2", { owner: ref("Deployment", "web"), ingress: "none" }),
    pod("agent", { ingress: "exempt", egress: "exempt", findings: [{ code: "privileged", severity: "high", containers: ["main"] }] }),
  ],
  policies: [],
  admission: [{ uid: "a", kind: "ValidatingPolicy", namespace: "", name: "digest", actions: ["Audit"], resources: ["pods"] }],
  results: [{ policy: "digest", counts: { pass: 3, fail: 2 } }],
  resultsOmitted: 0,
  violations: ["job", "job-pod"].map((name) => ({ policy: "digest", rule: "", result: "fail", severity: "", resource: ref("Job", name), exists: true, owner: ref("CronJob", "backup") })),
};

describe("정책 설명", () => {
  it("NetworkPolicy: 빈 규칙과 빈 목록을 구별한다", () => {
    const [rule] = describePolicy({
      kind: "NetworkPolicy",
      detail: {
        spec: {
          podSelector: {},
          policyTypes: ["Ingress", "Egress"],
          ingress: [{}],
          egress: [],
        },
      },
    });
    expect(rule?.select).toBe("모든 파드");
    expect(rule?.sections[0]?.lines).toEqual([{ peer: "모든 곳", ports: "모든 포트" }]);
    expect(rule?.sections[1]?.lines).toEqual([]);
    expect(rule?.sections[1]?.empty).toContain("허용하는 통신은 없습니다");
  });

  it("NetworkPolicy: 상대와 포트", () => {
    const [rule] = describePolicy({
      kind: "NetworkPolicy",
      detail: {
        spec: {
          policyTypes: ["Egress"],
          ingress: [{}],
          egress: [
            {
              to: [{ podSelector: { matchLabels: { app: "db" } } }, { namespaceSelector: {}, podSelector: { matchLabels: { app: "dns" } } }, { ipBlock: { cidr: "0.0.0.0/0", except: ["10.0.0.0/8"] } }],
              ports: [{ port: 5000, endPort: 5010, protocol: "TCP" }],
            },
          ],
        },
      },
    });
    expect(rule?.sections).toHaveLength(1); // policyTypes 에 없는 방향은 쓰이지 않는다
    expect(rule?.sections[0]?.lines).toEqual([{ peer: "같은 네임스페이스의 Pod(app=db) 또는 모든 네임스페이스의 Pod(app=dns) 또는 0.0.0.0/0 (10.0.0.0/8 제외)", ports: "5000-5010/TCP" }]);
  });

  it("Cilium: 차단, L7, 빈 목록, 해석하지 않는 조건", () => {
    const [rule] = describePolicy({
      kind: "CiliumNetworkPolicy",
      detail: {
        rules: [
          {
            endpointSelector: { matchLabels: { app: "a" } },
            ingressDeny: [{ fromEntities: ["world"] }],
            egress: [{ toFQDNs: [{ matchName: "example.com" }], toPorts: [{ ports: [{ port: "443", protocol: "TCP" }], l7: ["http"] }] }, { toEndpoints: [] }, { other: ["toGroups"] }, { toEndpoints: [{}] }],
          },
        ],
      },
    });
    expect(rule?.sections.map((s) => [s.title, s.deny])).toEqual([
      ["들어오는 통신 차단", true],
      ["나가는 통신 허용", false],
    ]);
    expect(rule?.sections[1]?.lines).toEqual([
      { peer: "example.com", ports: "443/TCP (http 규칙으로 더 제한)" },
      { peer: "해당 없음 (빈 목록)", ports: "모든 포트" },
      { peer: "해석하지 않는 조건: toGroups", ports: "모든 포트" },
      { peer: "같은 네임스페이스의 모든 파드", ports: "모든 포트" },
    ]);
  });
});

describe("PodSecuritySection", () => {
  it("적용되는 정책의 상대와 포트까지 보여 준다", async () => {
    const np = { uid: "np1", kind: "NetworkPolicy", namespace: "demo", name: "web-in" };
    const policy = { ...np, pods: ["uid-web-1"], readable: true,
      detail: { spec: { podSelector: { matchLabels: { app: "web" } }, policyTypes: ["Ingress"], ingress: [{ from: [{ podSelector: { matchLabels: { app: "gw" } } }], ports: [{ protocol: "TCP", port: 8080 }] }] } } };
    stubFetch({ "/api/v1/security": () => ({ ...DATA, pods: [pod("web-1", { policies: [np] })], policies: [policy] }) });
    renderApp(<PodSecuritySection pod={ref("Pod", "web-1")} />);
    const box = await screen.findByRole("region", { name: "적용되는 정책" });
    await userEvent.click(within(box).getByText("web-in"));
    expect(box).toHaveTextContent("들어오는 통신 허용");
    expect(box).toHaveTextContent("app=gw");
    expect(box).toHaveTextContent("8080");
  });
});

describe("SecurityPage", () => {
  it("현황: 확인할 일과 네임스페이스마다의 상태", async () => {
    stubFetch({
      "/api/v1/security": () => DATA,
      "/api/v1/quarantine": () => ({ items: [], from: "", to: "" }),
      "/api/v1/security/runtime": () => ({ state: "not_configured", items: [], hidden: 0, truncated: false, more: false }),
    });
    renderApp(<SecurityPage />, "/security");
    const todo = await screen.findByRole("region", { name: "확인할 일" });
    expect(await within(todo).findByRole("link", { name: /통과하지 못한 워크로드 1개/ })).toHaveAttribute("href", expect.stringContaining("view=kyverno"));
    expect(await within(todo).findByText(/볼 권한이 없는 것: 정책 제안/)).toBeInTheDocument(); // 응답이 없는 것을 없다고 하지 않는다
    const row = within(screen.getByRole("table", { name: "네임스페이스별 상태" })).getAllByRole("row")[1] as HTMLElement;
    expect(row).toHaveTextContent("demo");
    expect(row).toHaveTextContent("고칠 것 1개");
    expect(row).toHaveTextContent("1개 위반");
  });

  it("Pod 권한과 Kyverno 위반 (같은 소유자는 한 줄)", async () => {
    stubFetch({ "/api/v1/security": () => DATA });
    renderApp(<SecurityPage />, "/security?view=pods");
    const row = within(await screen.findByRole("list", { name: "네임스페이스별 결과" })).getAllByRole("listitem")[0] as HTMLElement;
    expect(row).toHaveTextContent("고칠 것 1개"); // safe, web, agent 가운데 agent
    expect(row).toHaveTextContent("privileged: false");
    await userEvent.click(screen.getByRole("button", { name: "Kyverno 검사" }));
    expect(await screen.findByText("기록만 함 (Audit)")).toBeInTheDocument();
    const rows = within(screen.getByRole("list", { name: "통과하지 못한 리소스" })).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("backup");
    expect(rows[0]).toHaveTextContent("2건");
  });

  it("노드 권한이 원래 필요한 것은 고칠 것이 아니다: 고칠 값을 보이지 않는다", async () => {
    const hp = { code: "hostPath", severity: "high" as const, containers: [] };
    const sys = (ns: string, name: string, role: PodSecurity["role"]) => pod(name, { pod: { ...ref("Pod", name), namespace: ns }, owner: { ...ref("DaemonSet", name), namespace: ns }, findings: [hp], role });
    stubFetch({
      "/api/v1/security": () => ({
        ...DATA, violations: [],
        pods: [sys("storage", "csi-plugin", "storage"), sys("storage", "manager", "node"), sys("kube-system", "kube-proxy", "node")],
        namespaces: [{ name: "storage", enforce: "", warn: "", audit: "" }, { name: "kube-system", enforce: "privileged", warn: "", audit: "" }],
      }),
    });
    renderApp(<SecurityPage />, "/security?view=pods");
    const rows = within(await screen.findByRole("list", { name: "네임스페이스별 결과" })).getAllByRole("listitem");
    const storage = rows.find((r) => r.textContent?.startsWith("storage")) as HTMLElement;
    expect(storage).toHaveTextContent("고칠 것 없음");
    expect(storage).toHaveTextContent("그대로 두면 됩니다");
    expect(storage).not.toHaveTextContent("hostPath 볼륨 빼기");
    const kube = rows.find((r) => r.textContent?.startsWith("kube-system")) as HTMLElement;
    expect(kube).toHaveTextContent("고칠 것 없음");
    expect(within(kube as HTMLElement).getByTitle("지금 enforce")).toHaveTextContent("privileged");
  });

  it("restricted 는 낮은 항목까지 보고, 설정을 모르면 통과라고 하지 않는다", async () => {
    const root = { code: "mayRunAsRoot", severity: "low" as const, containers: ["web"] };
    stubFetch({ "/api/v1/security": () => ({ ...DATA, pods: [pod("a", { findings: [root] }), pod("b", { settings: false })] }) });
    renderApp(<SecurityPage />, "/security?view=pods");
    const list = await screen.findByRole("list", { name: "네임스페이스별 결과" });
    expect(list).toHaveTextContent("일부 확인 못 함");
    expect(list).not.toHaveTextContent("모두 통과");
    await userEvent.click(screen.getByRole("button", { name: "restricted" }));
    expect(list).toHaveTextContent("고칠 것 1개");
    expect(list).toHaveTextContent("runAsNonRoot: true");
  });

  it("수집하지 않은 것을 없다고 하지 않는다", async () => {
    stubFetch({ "/api/v1/security": () => ({ ...DATA, collected: { networkPolicies: false, podSettings: false, reports: false }, pods: [pod("old", { ingress: "unknown", egress: "unknown", settings: false })] }) });
    renderApp(<SecurityPage />, "/security?view=kyverno");
    expect(await screen.findByText(/위반이 없다는 뜻은 아닙니다/)).toBeInTheDocument();
  });

  it("격리된 파드: 근거·시각·지금 상태, 사건 경과와 파드 이벤트로 잇고 보안 화면 권한 없이도 연다", async () => {
    const at = new Date(Date.now() - 20 * 60_000).toISOString();
    const Q: QuarantineResponse = {
      from: at,
      to: new Date().toISOString(),
      items: [
        { pod: ref("Pod", "demo-app-7c9-x2"), workload: ref("Deployment", "demo-app"), app: "demo-app", reason: "웹셸 의심 요청 (DemoWebshell)", quarantinedAt: at, state: "held", stateAt: new Date().toISOString(), phase: "Running", node: "n1" },
        { pod: ref("Pod", "demo-app-7c9-a1"), workload: null, app: "demo-app", reason: "", quarantinedAt: at, state: "gone", stateAt: at, phase: "Running", node: "" },
      ],
    };
    const t = (min: number) => new Date(Date.parse(at) + min * 60_000).toISOString();
    const ev = (min: number) => ({ at: t(min), policies: ["privesc-block"], action: "SIGKILL", hook: "security_bprm_check", process: "/usr/bin/bash", parent: "/usr/bin/bash", target: "/usr/bin/su", container: "php", uid: 33 });
    const STORY: QuarantineStory = {
      quarantine: Q.items[0] as Quarantine,
      life: [{ at, kind: "quarantined" }, { at: t(0.1), kind: "replaced", ref: ref("Pod", "demo-app-7c9-new") }],
      security: {
        state: "ok",
        events: [{ ...ev(-11), action: "EXEC", policies: null, process: "/usr/bin/bash", parent: "/usr/bin/containerd-shim-runc-v2 -id x", target: "" }, ev(-10), ev(-9), ev(-8)],
        truncated: false,
        from: t(-120),
        to: t(30),
      },
    };
    const ALERT = { id: 5, source: "alertmanager", kind: "alert", title: "차단", body: "bash 를 막고 격리합니다", labels: { alertname: "DemoCompromiseBlocked" }, links: [], status: "firing", startsAt: t(-1), createdAt: t(-1), updatedAt: t(-1), channel: "c9", channelName: "보안" };
    const BOT = { id: 6, source: "chatops", kind: "bot", title: "조사 결과 · 주의", body: "웹 진입 흔적 없음", labels: {}, links: [], createdAt: t(1), updatedAt: t(1), channel: "c9", channelName: "보안" };
    const { calls } = stubFetch({
      "/api/v1/quarantine": () => Q, // /security 는 없음 (권한 없음과 같다)
      "/api/v1/quarantine/uid-demo-app-7c9-x2": () => STORY,
      "/api/v1/quarantine/uid-demo-app-7c9-a1": () => ({ ...STORY, quarantine: Q.items[1], security: { ...STORY.security, state: "forbidden", events: [] } }),
      "/api/v1/channel-messages": () => ({ items: [ALERT, BOT] }),
    });
    renderApp(<SecurityPage />, "/security?view=quarantine&namespace=demo");
    const list = await screen.findByRole("list", { name: "격리된 파드" });
    const rows = within(list).getAllByRole("listitem");
    const held = rows[0] as HTMLElement;
    const gone = rows[1] as HTMLElement;
    expect(held).toHaveTextContent("격리 중");
    expect(held).toHaveTextContent("웹셸 의심 요청 (DemoWebshell)");
    expect(held).toHaveTextContent("Running · 노드 n1");
    // 재연(파드 교체만 보임)이 아니라 이 파드의 이벤트로 잇는다
    expect(within(held).queryByRole("link", { name: /재연/ })).toBeNull();
    expect(within(held).getByRole("link", { name: "이 파드의 이벤트" }).getAttribute("href")).toMatch(/^\/explore\?.*tab=events/);
    // 카드는 짧게: 경과는 "자세히" 로 펼친다. 막은 명령(같은 것은 한 줄로), 알림, 격리, 새 파드, 챗봇 조사가 시각 순
    expect(within(held).queryByRole("region", { name: "사건 경과" })).toBeNull();
    await userEvent.click(within(held).getByRole("button", { name: "자세히" }));
    const story = await within(held).findByRole("region", { name: "사건 경과" });
    expect(await within(story).findByText(/알림 · DemoCompromiseBlocked/)).toBeInTheDocument();
    // 공격·대응 단계로 나눠 시각 순: 셸 접속, 같은 차단은 한 줄로 · 알림, 격리, 새 파드, 챗봇
    const steps = within(story).getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(steps).toHaveLength(6);
    expect(steps[0]).toContain("명령 실행");
    expect(steps[0]).toContain("컨테이너 밖에서 들어옴 (kubectl exec 등)");
    expect(steps[1]).toContain("차단 (프로세스 종료) · su 실행 3번");
    expect(steps[1]).toContain("/usr/bin/bash → /usr/bin/su");
    expect(steps[1]).toContain("권한 상승 도구(su·sudo 등) 실행이나 setuid 설정");
    expect(steps[1]).toContain("+1분");
    expect(steps[2]).toContain("알림 · DemoCompromiseBlocked");
    expect(steps[3]).toContain("파드 격리");
    expect(steps[4]).toContain("demo-app-7c9-new");
    expect(steps[5]).toContain("챗봇 · 조사 결과 · 주의");
    // 한눈에 보기: 들어온 길, 막은 것, 대응 시간, 결과
    const glance = within(held).getByRole("region", { name: "한눈에 보기" });
    expect(glance).toHaveTextContent("컨테이너 밖에서 셸 접속 (kubectl exec 등)");
    expect(glance).toHaveTextContent("su 3번");
    expect(glance).toHaveTextContent("첫 실행부터 알림 10분 뒤, 격리 11분 뒤");
    expect(glance).toHaveTextContent("격리된 채 남아 있음");
    expect(calls.find((c) => c.startsWith("/api/v1/channel-messages?"))).toContain("pod=demo-app-7c9-x2");
    const next = within(held).getByRole("region", { name: "다음 할 일" });
    expect(within(next).getByRole("link", { name: "터미널 감사 기록" }).getAttribute("href")).toBe("/audit?kind=terminal&q=demo-app-7c9-x2");
    expect(within(next).getByRole("link", { name: /^채널 글/ }).getAttribute("href")).toMatch(/^\/channels\/.+\?message=\d+$/);
    expect(gone).toHaveTextContent("지워짐");
    expect(gone).toHaveTextContent("기록 없음");
    await userEvent.click(within(gone).getByRole("button", { name: "자세히" }));
    expect(await within(gone).findByText(/‘로그 보기’ 권한이 있어야 보입니다/)).toBeInTheDocument();
    expect(within(gone).queryByRole("link", { name: /재연/ })).toBeNull();
    expect(within(gone).getByRole("link", { name: "격리 직후의 파드" }).getAttribute("href")).toContain("at=");
    expect(screen.getByRole("button", { name: /격리된 파드\s*1/ })).toBeInTheDocument();
    expect(calls.some((c) => c.startsWith("/api/v1/security?"))).toBe(false);
  });

  it("런타임 판단: 세션마다 단계·점수, 이유와 실행한 명령, 파드로 잇고 pod 로 좁힌다", async () => {
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    const first = new Date(Date.now() - 6 * 60_000).toISOString();
    const R: RuntimeResponse = {
      state: "ok",
      from: first,
      to: new Date().toISOString(),
      hidden: 2,
      truncated: false,
      more: false,
      items: [
        {
          session: "s1", namespace: "demo", pod: "attack-lab-python-1", workload: "attack-lab-python", entry: "rce", level: "critical", score: 1, firstAt: first, flaggedAt: first, at,
          started: first, last: at, securityTest: true, ref: ref("Pod", "attack-lab-python-1"),
          reasons: [{ code: "rce", score: 0.6, text: "웹 서버가 셸을 띄움 (원격 실행)", match: "" }, { code: "signal", score: 0.5, text: "다른 프로세스에 시그널을 보냄 (kill)", match: "kill -KILL 9272" }],
          commands: ["id; uname -a", "sleep 300 & p=$!; kill -9 $p"],
        },
        { session: "s2", namespace: "demo", pod: "web-2", workload: "web", entry: "exec", level: "anomalous", score: 0.55, firstAt: at, flaggedAt: at, at, started: at, last: at, securityTest: false, reasons: [], commands: [] },
      ],
    };
    stubFetch({ "/api/v1/security/runtime": () => R, "/api/v1/quarantine": () => ({ from: at, to: at, items: [] }) });
    renderApp(<SecurityPage />, "/security?view=runtime&namespace=demo");
    const list = await screen.findByRole("list", { name: "런타임 판단" });
    const cards = within(list).getAllByRole("listitem").filter((li) => li.parentElement === list);
    const crit = cards[0] as HTMLElement;
    const anom = cards[1] as HTMLElement;
    expect(crit).toHaveTextContent("심각 1.00");
    expect(crit).toHaveTextContent("웹 서버가 띄운 셸");
    expect(crit).toHaveTextContent("시험 공격 대상");
    expect(crit).toHaveTextContent(/마지막 갱신 \d+분 전/);
    expect(within(crit).getByRole("region", { name: "판단 이유" })).toHaveTextContent("kill -KILL 9272");
    expect(within(crit).getByRole("region", { name: "실행한 명령" })).toHaveTextContent("sleep 300 & p=$!; kill -9 $p");
    expect(within(crit).getByRole("link", { name: "attack-lab-python-1" }).getAttribute("href")).toContain("uid=uid-attack-lab-python-1");
    expect(anom).toHaveTextContent("이상 0.55");
    expect(anom).toHaveTextContent("기록된 명령이 없습니다");
    // 0.8 이상 칩: 심각만 남는다
    await userEvent.click(screen.getByRole("radio", { name: "0.8 이상 1" }));
    expect(within(screen.getByRole("list", { name: "런타임 판단" })).queryByText(/이상 0.55/)).toBeNull();
    expect(screen.getByTestId("location")).toHaveTextContent("score=0.8");
    expect(within(anom).getByText("web-2").tagName).toBe("SPAN"); // 지금 없는 파드는 링크가 아니다
    expect(screen.getByText(/로그 권한이 없는 파드의 판단 2건/)).toBeInTheDocument();
    expect(screen.getByText(/심각 1건/)).toBeInTheDocument();
  });

  it("런타임 판단: pod 로 좁힌다", async () => {
    const at = new Date().toISOString();
    const item = (pod: string) => ({ session: pod, namespace: "demo", pod, workload: "w", entry: "exec", level: "anomalous", score: 0.5, firstAt: at, flaggedAt: at, at, started: at, last: at, securityTest: false, reasons: [], commands: [] });
    stubFetch({ "/api/v1/security/runtime": () => ({ state: "ok", from: at, to: at, hidden: 0, truncated: false, more: false, items: [item("a-1"), item("b-1")] }), "/api/v1/quarantine": () => ({ from: at, to: at, items: [] }) });
    renderApp(<SecurityPage />, "/security?view=runtime&pod=b-1");
    const list = await screen.findByRole("list", { name: "런타임 판단" });
    expect(within(list).getAllByRole("listitem").filter((li) => li.parentElement === list)).toHaveLength(1);
    expect(screen.getByRole("link", { name: "모두 보기" }).getAttribute("href")).toContain("view=runtime");
  });

  it("격리 경과: 파드 로그의 웹 서버 접근 로그에서 요청을 찾아 경과에 넣는다 (네트워크 플러그인 없이)", async () => {
    const at = new Date(Date.now() - 20 * 60_000).toISOString();
    const t = (min: number) => new Date(Date.parse(at) + min * 60_000).toISOString();
    const q: Quarantine = { pod: ref("Pod", "web-x"), workload: null, app: "web", reason: "DemoCompromiseBlocked", quarantinedAt: at, state: "held", stateAt: new Date().toISOString(), phase: "Running", node: "n1" };
    const ev = { at: t(-2), policies: ["dropper-block"], action: "SIGKILL", hook: "security_bprm_check", process: "/tmp/x", parent: "/usr/sbin/apache2", target: "/tmp/x", container: "php", uid: 33 };
    const resource = { ...ref("Pod", "web-x"), status: "error", reason: "Quarantined", observedAt: at, firstSeenAt: at, resourceVersion: "1", deleted: false, truncated: false, detail: { spec: { containers: [{ name: "php", image: "php" }] }, status: {} } };
    const logs = [
      `${t(-60)} 10.0.0.1 - - [x] "GET /old HTTP/1.1" 200 1 "-" "probe"`, // 공격보다 한참 전: 넣지 않는다
      `${t(-3)} 10.0.1.5 - - [x] "POST /upload.php?p=/tmp/x HTTP/1.1" 200 12 "-" "Python-urllib/3.12"`,
      `${t(-2.5)} 10.0.1.5 - - [x] "GET /run.php?b=/tmp/x HTTP/1.1" 500 0 "-" "Python-urllib/3.12"`,
      `${t(-2.4)} 10.0.1.5 - - [x] "GET /run.php?b=/tmp/x HTTP/1.1" 500 0 "-" "Python-urllib/3.12"`,
      `${t(-1)} [notice] something`,
    ].join("\n");
    const { calls } = stubFetch({
      "/api/v1/quarantine": () => ({ from: at, to: at, items: [q] }),
      "/api/v1/quarantine/uid-web-x": () => ({ quarantine: q, life: [{ at, kind: "quarantined" }], security: { state: "ok", events: [ev], truncated: false, from: t(-120), to: t(30) } }),
      "/api/v1/channel-messages": () => ({ items: [] }),
      "/api/v1/auth/me": () => ({ enabled: true, method: "local", user: { name: "u", groups: [], expiresAt: "2099-01-01T00:00:00Z" } }),
      "/api/v1/access/me": () => ({ id: "u", name: "u", root: true, grants: [], catalog: [], live: true }),
      "/api/v1/resources/uid-web-x": () => ({ at, resource, owners: [], children: [], related: [], history: [], events: [] }),
      "/api/v1/live/pods/logs": () => ({ text: logs, truncated: false, readAt: new Date().toISOString() }),
    });
    renderApp(<SecurityPage />, "/security?view=quarantine&namespace=demo");
    const card = (await screen.findByRole("list", { name: "격리된 파드" })).querySelector("li") as HTMLElement;
    await userEvent.click(within(card).getByRole("button", { name: "자세히" }));
    const web = await within(card).findByRole("region", { name: "웹 요청" });
    expect(calls.some((c) => c.startsWith("/api/v1/live/pods/logs"))).toBe(false); // 누르기 전에는 읽지 않는다
    await userEvent.click(await within(web).findByRole("button", { name: "파드 로그에서 웹 요청 찾기" }));
    expect(await within(web).findByText(/php 컨테이너의 접근 로그에서 공격 시각 앞뒤 요청 3건/)).toBeInTheDocument();
    const steps = within(within(card).getByRole("region", { name: "사건 경과" })).getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(steps[0]).toContain("웹 요청 POST → 200");
    expect(steps[0]).toContain("/upload.php?p=/tmp/x");
    expect(steps[0]).toContain("출발 10.0.1.5");
    expect(steps[1]).toContain("웹 요청 GET → 500"); // 같은 요청 둘은 한 줄
    expect(steps.some((x) => x.includes("/old"))).toBe(false);
  });

  it("격리 경과: Tetragon 없이 터미널 명령, Hubble 이 켜져 있으면 막힌 연결·바깥 연결", async () => {
    const at = new Date(Date.now() - 20 * 60_000).toISOString();
    const t = (min: number) => new Date(Date.parse(at) + min * 60_000).toISOString();
    const q: Quarantine = { pod: ref("Pod", "web-y"), workload: null, app: "web", reason: "KubeScopeTerminalCritical", quarantinedAt: at, state: "gone", stateAt: t(10), phase: "Running", node: "n1" };
    const cmd = { at: t(-3), policies: null, action: "EXEC", hook: "", process: "cat /etc/shadow", parent: "kubescope-terminal", target: "", container: "app", uid: null, source: "kubescope", user: "kim" };
    const flow = (min: number, extra: object) => ({ first: t(min), last: t(min), count: 1, verdict: "forwarded", direction: "out", protocol: "TCP", peer: {}, ...extra });
    stubFetch({
      "/api/v1/quarantine": () => ({ from: at, to: at, items: [q] }),
      "/api/v1/quarantine/uid-web-y": () => ({ quarantine: q, life: [{ at, kind: "quarantined" }], security: { state: "not_configured", sources: ["kubescope"], events: [cmd], truncated: false, from: t(-120), to: t(30) } }),
      "/api/v1/channel-messages": () => ({ items: [] }),
      "/api/v1/integrations": () => ({ builtin: [], items: [{ id: "hubble", name: "Hubble", state: "on", detected: true, adds: "", setup: "" }] }),
      "/api/v1/network/flows": () => ({
        state: "ok", from: t(-30), to: t(30), truncated: false, source: "relay",
        items: [
          flow(-2, { peer: { ip: "203.0.113.7", names: ["evil.example"] }, port: 443 }),
          flow(-1, { peer: { namespace: "demo", pod: "db-0", workload: "db" }, port: 5432 }), // 클러스터 안 평범한 연결: 넣지 않는다
          flow(1, { verdict: "dropped", reason: "POLICY_DENIED", deniedBy: ["demo/quarantine"], count: 4, last: t(2), peer: { ip: "203.0.113.7" }, port: 443 }),
        ],
      }),
    });
    renderApp(<SecurityPage />, "/security?view=quarantine&namespace=demo");
    const card = (await screen.findByRole("list", { name: "격리된 파드" })).querySelector("li") as HTMLElement;
    await userEvent.click(within(card).getByRole("button", { name: "자세히" }));
    const story = await within(card).findByRole("region", { name: "사건 경과" });
    await within(card).findByText(/Hubble Relay: 격리 앞뒤 30분 흐름 3묶음, 막힌 연결 4번/);
    const steps = within(story).getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(steps[0]).toContain("터미널에서 친 명령");
    expect(steps[0]).toContain("cat /etc/shadow");
    expect(steps[0]).toContain("KubeScope 터미널 · kim");
    expect(steps.some((x) => x.includes("바깥으로 연결 → evil.example (203.0.113.7):443"))).toBe(true);
    expect(steps.some((x) => x.includes("db-0") || x.includes("db (demo)"))).toBe(false);
    const drop = steps.find((x) => x.includes("연결 막힘")) ?? "";
    expect(drop).toContain("4번");
    expect(drop).toContain("정책 demo/quarantine");
    expect(within(card).getByText(/KubeScope 터미널에서 친 명령만 보입니다/)).toBeInTheDocument();
    expect(within(card).getByRole("region", { name: "한눈에 보기" })).toHaveTextContent("KubeScope 터미널 (kim)");
  });

  it("경과: Falco 경보는 규칙 이름과 명령·파일로 보인다", () => {
    const at = "2026-12-05T13:00:00Z";
    const ev = { at, policies: ["Read sensitive file untrusted"], action: "FALCO", hook: "openat", process: "cat /etc/shadow", parent: "sh", target: "/etc/shadow", container: "php", uid: 33, source: "falco", user: "Warning" };
    const q: Quarantine = { pod: ref("Pod", "w"), workload: null, app: "w", reason: "", quarantinedAt: at, state: "held", stateAt: at, phase: "Running", node: "n" };
    const [e] = buildTimeline({ quarantine: q, life: [], security: { state: "ok", sources: ["falco"], events: [ev], truncated: false, from: at, to: at } }, []);
    expect(e?.title).toBe("Falco 경보 · Read sensitive file untrusted (Warning)");
    expect(e?.code).toBe("cat /etc/shadow → /etc/shadow");
    expect(e?.meta).toContain("부모 sh");
  });

  it("흐름 상대: 노드·사설 IP 는 바깥이 아니다", async () => {
    const { isWorld, peerText } = await import("./quarantineTimeline");
    expect(isWorld({ ip: "10.244.1.59" })).toBe(false);
    expect(isWorld({ ip: "10.244.1.59", identity: 1 })).toBe(false);
    expect(isWorld({ ip: "203.0.113.7" })).toBe(true);
    expect(isWorld({ ip: "203.0.113.7", identity: 2 })).toBe(true);
    expect(isWorld({ namespace: "demo", pod: "db-0" })).toBe(false);
    expect(peerText({ ip: "10.244.1.59", identity: 1 })).toBe("노드 (10.244.1.59)");
  });

  it("감사 로그의 kubectl exec: 들어온 길과 경과", async () => {
    const { buildTimeline, facts } = await import("./quarantineTimeline");
    const ev = { at: "2026-12-06T01:00:01Z", policies: [], action: "EXEC", hook: "", process: "sh -c id", parent: "k8s-exec", target: "kubectl exec · 10.0.0.7", container: "web", uid: null, source: "audit", user: "lee" };
    const story = { security: { state: "ok", events: [ev], truncated: false }, life: [], quarantine: { at: "2026-12-06T01:05:00Z" } } as never;
    const f = facts(story, [], () => "");
    expect(f.find((x) => x.label === "들어온 길")?.value).toBe("kubectl exec · 10.0.0.7 (lee)");
    const t = buildTimeline(story, []);
    const e = t.find((x) => x.code === "sh -c id");
    expect(e?.title).toBe("파드에 exec · kubectl exec · 10.0.0.7");
    expect(e?.meta).toContain("쿠버네티스 API exec · lee (감사 로그)");
  });

  it("들어온 길: 웹 앱이 셸을 띄우면 원격 명령 실행, 막은 파일은 경로로", async () => {
    const { facts } = await import("./quarantineTimeline");
    const base = { policies: [], hook: "", container: "python", uid: 10001, source: undefined, user: undefined };
    const events = [
      { ...base, at: "2026-12-06T01:00:01Z", action: "EXEC", process: "/bin/sh -c id", parent: "/usr/local/bin/python3 /code/app.py", target: "" },
      { ...base, at: "2026-12-06T01:00:02Z", action: "OVERRIDE", process: "/usr/bin/chmod 4755 /tmp/y", parent: "/bin/sh", target: "/tmp/y", policies: ["privesc-block"] },
    ];
    const f = facts({ security: { state: "ok", events, truncated: false }, life: [], quarantine: {} } as never, [], () => "");
    expect(f.find((x) => x.label === "들어온 길")?.value).toBe("웹 앱(python3 /code/app.py)이 셸을 띄움 · 원격 명령 실행으로 보임");
    expect(f.find((x) => x.label === "Tetragon 이 막음")?.value).toMatch(/^\/tmp\/y 1번/);
  });
});


describe("통신 탭의 옛 주소", () => {
  it("보안 화면의 통신 주소는 /network 로 넘긴다", () => {
    stubFetch({});
    renderApp(<SecurityPage />, "/security?view=policies&part=changes&namespace=shop");
    expect(screen.getByTestId("location").textContent).toBe("/network?view=policies&part=changes&namespace=shop");
  });
  it("view 없이 워크로드만 고른 예전 주소도 넘긴다", () => {
    stubFetch({});
    renderApp(<SecurityPage />, "/security?w=uid-web");
    expect(screen.getByTestId("location").textContent).toBe("/network?w=uid-web");
  });
});
