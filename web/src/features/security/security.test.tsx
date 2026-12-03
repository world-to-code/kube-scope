import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PodSecurity, QuarantineResponse, ResourceRef, SecurityResponse } from "../../api/types";
import { coverageGroups, describePolicy, policyNames } from "../../lib/security";
import { renderApp, stubFetch } from "../../test/utils";
import SecurityPage from "./SecurityPage";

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
    expect(rule?.select).toBe("모든 Pod");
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
      { peer: "같은 네임스페이스의 모든 Pod", ports: "모든 포트" },
    ]);
  });

  it("같은 워크로드라도 판단이 다르면 따로 묶는다", () => {
    const owner = ref("Deployment", "web");
    const groups = coverageGroups([pod("a", { owner }), pod("b", { owner, ingress: "unknown" }), pod("c", { owner })]);
    expect(groups.map((g) => [g.sample.ingress, g.count])).toEqual([
      ["unknown", 1],
      ["covered", 2],
    ]);
  });
});

describe("적용되는 정책", () => {
  it("모르는 것과 대상이 아닌 것을 '없음' 과 구별한다", () => {
    const np = { uid: "np", kind: "NetworkPolicy", namespace: "demo", name: "np" };
    expect(policyNames(pod("a", { ingress: "none", egress: "none" }))).toBe("없음");
    expect(policyNames(pod("a", { ingress: "unknown", egress: "none" }))).toBe("알 수 없음");
    expect(policyNames(pod("a", { egress: "unknown", policies: [np] }))).toBe("np (더 있을 수 있음)");
    expect(policyNames(pod("a", { ingress: "exempt", egress: "exempt" }))).toBe("해당 없음");
  });
});

describe("SecurityPage", () => {
  it("정책 없는 워크로드를 먼저 보여 주고, 전체 보기로 넓힌다", async () => {
    const { calls } = stubFetch({ "/api/v1/security": () => DATA });
    renderApp(<SecurityPage />, "/security?namespace=demo");
    const list = await screen.findByRole("list", { name: "정책 적용 범위" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(list).toHaveTextContent("webPod 2개");
    expect(calls.find((c) => c.startsWith("/api/v1/security?"))).toContain("namespace=demo");
    await userEvent.click(screen.getByRole("checkbox", { name: "전체 보기" }));
    expect(within(screen.getByRole("list", { name: "정책 적용 범위" })).getAllByText("대상 아님")).toHaveLength(2);
  });

  it("Pod 권한과 Kyverno 위반 (같은 소유자는 한 줄)", async () => {
    stubFetch({ "/api/v1/security": () => DATA });
    renderApp(<SecurityPage />, "/security?view=pods");
    expect(await screen.findByText("특권 컨테이너")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Kyverno 검사" }));
    expect(screen.getByText("기록만 함 (Audit)")).toBeInTheDocument();
    const rows = within(screen.getByRole("list", { name: "통과하지 못한 리소스" })).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("backup");
    expect(rows[0]).toHaveTextContent("2건");
  });

  it("수집하지 않은 것을 없다고 하지 않는다", async () => {
    stubFetch({ "/api/v1/security": () => ({ ...DATA, collected: { networkPolicies: false, podSettings: false, reports: false }, pods: [pod("old", { ingress: "unknown", egress: "unknown", settings: false })] }) });
    renderApp(<SecurityPage />, "/security");
    expect(await screen.findAllByText("판단 불가")).toHaveLength(2);
    expect(screen.queryByText("정책 없음")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Kyverno 검사" }));
    expect(screen.getByText(/위반이 없다는 뜻은 아닙니다/)).toBeInTheDocument();
  });

  it("격리된 파드: 근거·시각·지금 상태, 워크로드 재연으로 잇고 보안 화면 권한 없이도 연다", async () => {
    const at = new Date(Date.now() - 20 * 60_000).toISOString();
    const Q: QuarantineResponse = {
      from: at,
      to: new Date().toISOString(),
      items: [
        { pod: ref("Pod", "demo-app-7c9-x2"), workload: ref("Deployment", "demo-app"), app: "demo-app", reason: "웹셸 의심 요청 (DemoWebshell)", quarantinedAt: at, state: "held", stateAt: new Date().toISOString(), phase: "Running", node: "n1" },
        { pod: ref("Pod", "demo-app-7c9-a1"), workload: null, app: "demo-app", reason: "", quarantinedAt: at, state: "gone", stateAt: at, phase: "Running", node: "" },
      ],
    };
    const { calls } = stubFetch({ "/api/v1/quarantine": () => Q }); // /security 는 없음 (권한 없음과 같다)
    renderApp(<SecurityPage />, "/security?view=quarantine&namespace=demo");
    const list = await screen.findByRole("list", { name: "격리된 파드" });
    const rows = within(list).getAllByRole("listitem");
    const held = rows[0] as HTMLElement;
    const gone = rows[1] as HTMLElement;
    expect(held).toHaveTextContent("격리 중");
    expect(held).toHaveTextContent("웹셸 의심 요청 (DemoWebshell)");
    expect(held).toHaveTextContent("Running · 노드 n1");
    expect(within(held).getByRole("link", { name: "격리 앞뒤 재연 (앞뒤 15분)" }).getAttribute("href")).toMatch(/^\/replay\/uid-demo-app\?.*t=/);
    expect(gone).toHaveTextContent("지워짐");
    expect(gone).toHaveTextContent("기록 없음");
    expect(within(gone).queryByRole("link", { name: /재연/ })).toBeNull();
    expect(within(gone).getByRole("link", { name: "격리 직후의 파드" }).getAttribute("href")).toContain("at=");
    expect(screen.getByRole("button", { name: /격리된 파드\s*1/ })).toBeInTheDocument();
    expect(calls.some((c) => c.startsWith("/api/v1/security?"))).toBe(false);
  });
});
