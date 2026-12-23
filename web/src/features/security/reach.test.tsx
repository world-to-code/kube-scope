import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { parse as parseYaml } from "yaml";
import userEvent from "@testing-library/user-event";
import type { ReachCell, ReachCheck, ReachMap, ReachMatrix, ReachPeer, ReachStep, ReachTest, ReachWorkload } from "../../api/types";
import { allowOnlyPolicy, cellKey, groupPeers, parseTarget, portText, selectorOf, stepText, targetText } from "../../lib/reach";
import { renderApp, stubFetch } from "../../test/utils";
import NetworkPage from "./NetworkPage";

afterEach(() => vi.unstubAllGlobals());

const ref = (namespace: string, name: string) => ({ uid: `uid-${name}`, kind: "Deployment" as const, namespace, name });
const work = (namespace: string, name: string, patch: Partial<ReachWorkload> = {}): ReachWorkload => ({ target: ref(namespace, name), pods: 2, ingress: "none", egress: "none", labels: { app: name }, ...patch });
const peer = (namespace: string, name: string, verdict: ReachPeer["verdict"], patch: Partial<ReachPeer> = {}): ReachPeer => ({ target: ref(namespace, name), pods: 1, verdict, ports: [], except: [], blocked: "", ...patch });
const web = work("shop", "web", { egress: "covered" });
const LIST = [web, work("shop", "api"), work("pay", "ledger", { ingress: "covered" })];
const map = (uid: string | null): ReachMap => ({
  at: "2026-12-21T00:00:00Z", collected: true, cilium: true, enforcement: { state: "unknown", enforcers: [], networkOnly: [], looked: [] }, workloads: LIST,
  subject: uid === "ns:shop" ? { ...web, target: { uid, kind: "Namespace", namespace: "shop", name: "shop" }, pods: 4 } : (LIST.find((w) => w.target.uid === uid) ?? null),
  out: uid ? [peer("pay", "ledger", "deny", { blocked: "ingress" }), peer("shop", "api", "limited", { ports: ["8080/TCP"] })] : [],
  in: uid ? [peer("pay", "ledger", "allow"), peer("shop", "api", "allow")] : [],
  outsideIn: uid ? { verdict: "allow", items: [] } : null,
  outsideOut: uid ? { verdict: "limited", items: [{ address: "github.com", ports: ["443/TCP"] }] } : null,
});
const step = (kind: ReachStep["kind"], verdict: ReachStep["verdict"], reason: string, patch: Partial<ReachStep> = {}): ReachStep => ({ kind, verdict, reason, policies: [], ports: [], except: [], l7: [], ...patch });
const CHECK: ReachCheck = {
  at: "", from: web.target, to: { kind: "name", target: null, host: "example.com", pods: 0 }, port: 443, targetPort: "", protocol: "TCP", verdict: "deny",
  steps: [step("dns", "allow", "no_policy"), step("egress", "deny", "not_listed", { policies: [{ uid: "np", kind: "NetworkPolicy", namespace: "shop", name: "only-github" }] })],
};

describe("통신 가능 여부의 글", () => {
  it("포트와 까닭", () => {
    expect(portText(["8080/TCP", "53/UDP", "9000-9010"])).toBe("8080, 53 UDP, 9000-9010 포트");
    expect(portText([], ["22/TCP"])).toBe("모든 포트 (22 제외)");
    expect(stepText(step("ingress", "limited", "allowed", { ports: ["80/TCP"] }))).toBe("80 포트");
    expect(stepText(step("service", "deny", "no_backend"))).toBe("받을 파드 없음");
  });
  it("같은 네임스페이스를 맨 위에, 통하는 곳을 먼저", () => {
    const g = groupPeers([peer("a", "x", "deny"), peer("b", "y", "allow"), peer("shop", "z", "deny"), peer("b", "n", "deny")], "shop");
    expect(g.map((x) => [x.namespace, x.open, x.verdict])).toEqual([["shop", 0, "deny"], ["b", 1, null], ["a", 0, "deny"]]);
    expect(g[1]?.peers.map((p) => p.target.name)).toEqual(["y", "n"]);
  });
});

it("주소 읽기", () => {
  const read = (t: string) => {
    const p = parseTarget(t);
    return p && [p.host, p.port, p.protocol].join(" ");
  };
  expect(["ns:pay:80", "github.com:443", "8.8.8.8:53/udp", "https://a.com/x?y=1", "http://a.com:8080", "1.1.1.1", "[2606:4700::1]:443", "2606:4700::1", "payments/postgres:5432", "payments/postgres"].map(read)).toEqual([
    "ns:pay 80 TCP", "github.com 443 TCP", "8.8.8.8 53 UDP", "a.com 443 TCP", "a.com 8080 TCP", "1.1.1.1 0 TCP", "2606:4700::1 443 TCP", "2606:4700::1 0 TCP", "payments/postgres 5432 TCP", "payments/postgres 0 TCP",
  ]);
  expect(["a.com:99999", "a.com:0", "a b", "", "a.com:x"].map(read)).toEqual([null, null, null, null, null]);
  for (const t of ["8.8.8.8:53/udp", "[2606:4700::1]:443", "a.com", "ns:pay"]) expect(targetText(parseTarget(t) ?? { host: "", port: 0, protocol: "" })).toBe(t);
});

it("이 주소만 허용하는 정책", () => {
  const targets = ["github.com:443", "1.1.1.1", "2606:4700::1"].flatMap((t) => parseTarget(t) ?? []);
  const c = allowOnlyPolicy({ namespace: "shop", selector: { app: "web" }, targets, inside: "namespace", cilium: true });
  expect(parseYaml(c)).toMatchObject({
    kind: "CiliumNetworkPolicy", metadata: { name: "allow-listed-egress-web", namespace: "shop" },
    spec: { endpointSelector: { matchLabels: { app: "web" } }, egress: [{ toPorts: [{ rules: { dns: [{ matchPattern: "*" }] } }] }, { toEndpoints: [{}] }, { toFQDNs: [{ matchName: "github.com" }], toPorts: [{ ports: [{ port: "443", protocol: "TCP" }] }] }, { toCIDR: ["1.1.1.1/32"] }, { toCIDR: ["2606:4700::1/128"] }] },
  });
  const n = parseYaml(allowOnlyPolicy({ namespace: "shop", selector: null, targets, inside: "none", cilium: false })) as { spec: { podSelector: object; egress: { to: object[] }[] } };
  expect(n.spec.podSelector).toEqual({});
  expect(n.spec.egress.slice(1).map((e) => e.to[0])).toEqual([{ ipBlock: { cidr: "1.1.1.1/32" } }, { ipBlock: { cidr: "2606:4700::1/128" } }]);
  expect(selectorOf({ app: "a", tier: "b" })).toEqual({ app: "a" });
  expect(selectorOf({ tier: "b" })).toEqual({ tier: "b" });
});

const cell = (pairs: number, open: number, limited = 0, unknown = 0): ReachCell => ({ pairs, open, limited, unknown });
it("표의 칸", () => {
  expect([cell(0, 0), cell(2, 2), cell(2, 1), cell(2, 0, 1), cell(2, 0), cell(2, 0, 0, 1)].map(cellKey)).toEqual(["none", "open", "some", "some", "deny", "unknown"]);
});

const MATRIX: ReachMatrix = {
  at: "", collected: true, namespaces: ["pay", "shop"],
  rows: ["pay", "shop"].map((ns) => ({ target: { uid: `ns:${ns}`, kind: "Namespace", namespace: ns, name: ns }, workloads: 1, out: [cell(1, 1), cell(2, 0)], in: [cell(1, 1), cell(2, 2)], outsideOut: { verdict: "limited", items: [{ address: "github.com", ports: ["443/TCP"] }] }, outsideIn: { verdict: "deny", items: [] } })),
};
const policy = (uid: string, name: string, pods: string[]) => ({ uid, kind: "NetworkPolicy", namespace: "shop", name, pods, readable: true, detail: { spec: { podSelector: {}, policyTypes: ["Egress"], egress: [{ to: [{ namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "pay" } } }], ports: [{ port: 443, protocol: "TCP" }] }] } } });
const SECURITY = {
  at: "", collected: { networkPolicies: true, podSettings: true, reports: true }, admission: [], results: [], resultsOmitted: 0, violations: [],
  pods: [{ pod: { uid: "p1", kind: "Pod", namespace: "shop", name: "web-1" }, owner: web.target, ingress: "none", egress: "covered", policies: [], findings: [], settings: true, partial: false }],
  policies: [policy("np", "only-github", ["p1"]), policy("np2", "other", ["elsewhere"])],
};
const deny = { verdict: "deny" as const, stop: step("egress", "deny", "not_listed") };
const allow = { verdict: "allow" as const, stop: null };

const setup = (path = "/network?view=reach&namespace=shop") => {
  const sent: { from: string[]; targets: { host: string }[]; yaml: string }[] = [];
  const stub = stubFetch({
    "/api/v1/security/reach": (u) => map(u.searchParams.get("uid")),
    "/api/v1/security": () => SECURITY,
    "/api/v1/security/reach/check": () => CHECK,
    "/api/v1/security/reach/matrix": () => MATRIX,
    "/api/v1/security/reach/test": (_u, init) => {
      const body = JSON.parse(String(init?.body)) as (typeof sent)[number];
      sent.push(body);
      const only = body.yaml !== "";
      const row = (target: ReachWorkload["target"]) => ({ from: target, pods: 1, before: body.targets.map(() => allow), after: only ? body.targets.map((t) => (body.yaml.includes(t.host) ? allow : deny)) : null });
      return { at: "", omitted: 0, targets: body.targets.map((t) => ({ kind: "name", target: null, host: t.host, pods: 0 })), rows: [row(web.target)], policies: null, impact: only ? { workloads: 1, changes: [], omitted: 0 } : null } satisfies ReachTest;
    },
  });
  renderApp(<NetworkPage />, path);
  return { ...stub, sent };
};

it("클러스터 전체에서는 칸 표를 펼친 채 맨 위에, 그 아래 제한하는 네임스페이스와 묶음", async () => {
  setup("/network?view=reach");
  const shop = await screen.findByRole("article", { name: "shop" });
  expect(shop).toHaveTextContent("web");
  expect(within(shop).getByRole("list", { name: "나갈 수 있는 곳" })).toHaveTextContent("pay443");
  expect(screen.getByRole("button", { name: "모든 네임스페이스 표" })).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(await screen.findByRole("button", { name: "shop → shop: 막힘" }));
  expect(await screen.findByRole("region", { name: "정책에 적힌 규칙" })).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "두 곳 사이의 통신" })).toBeInTheDocument();
});

it("네임스페이스는 걸린 정책이 같은 파드끼리 나누어 그린다", async () => {
  const { calls } = setup();
  const web = await screen.findByRole("article", { name: "web" });
  const out = within(web).getByRole("list", { name: "나가는 통신" });
  expect(out).toHaveTextContent("그 밖은 모두 막힘");
  expect(within(web).getByRole("list", { name: "들어오는 통신" })).toHaveTextContent("제한 없음");
  await userEvent.click(within(out).getByRole("button", { name: /pay/ }));
  await waitFor(() => expect(calls.some((c) => c.includes("/reach/check?from=uid-web&protocol=TCP&to=ns%3Apay"))).toBe(true));
});

it("워크로드를 고르면 통하는 곳만 늘어놓고, 막힌 곳도 볼 수 있다", async () => {
  setup("/network?view=reach&namespace=shop&w=uid-web");
  const out = await screen.findByRole("list", { name: "보낼 수 있는 곳" });
  expect(within(out).queryByText("pay")).toBeNull();
  await userEvent.click(within(out).getByRole("button", { name: /클러스터 밖/ }));
  expect(within(out).getByText("github.com")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("checkbox", { name: "막힌 곳도 보기" }));
  expect(within(screen.getByRole("list", { name: "보낼 수 있는 곳" })).getByText("pay")).toBeInTheDocument();
});

it("걸린 정책의 이름에서 그 정책으로 간다", async () => {
  setup();
  const web = await screen.findByRole("article", { name: "web" });
  const names = within(web).getByRole("list", { name: "걸린 정책" });
  expect(within(names).queryByText("other")).toBeNull();
  await userEvent.click(within(names).getByRole("link", { name: "only-github" }));
  // 정책 상세 주소로 간다
  expect(screen.getByTestId("location").textContent).toMatch(/^\/network\/policies\/shop\/only-github/);
});

it("그림에서 상대를 누르면 까닭과 그 정책을 보여 주고, 요청 시험으로 이어진다", async () => {
  const { calls, sent } = setup("/network?namespace=shop&w=uid-web");
  const list = await screen.findByRole("list", { name: "보내올 수 있는 곳" });
  await userEvent.click(within(list).getByRole("button", { name: /shop/ }));
  await userEvent.click(within(list).getByRole("button", { name: /api/ }));
  await waitFor(() => expect(calls.some((c) => c.includes("/reach/check?from=uid-api&protocol=TCP&to=uid-web"))).toBe(true));
  const why = await screen.findByRole("list", { name: "까닭" });
  expect(why).toHaveTextContent("only-github의 허용 목록에 example.com 쪽 규칙이 없습니다.");
  expect(await within(why).findByRole("article", { name: "only-github" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "포트를 정해 시험" }));
  await waitFor(() => expect(sent.at(-1)).toMatchObject({ from: ["uid-api"], targets: [{ host: "uid-web" }] }));
});

it("출발지와 도착지를 여러 개 골라 시험하고, 고른 주소만 허용했을 때를 본다", async () => {
  const { sent } = setup("/network?namespace=shop&part=test");
  // 보던 네임스페이스가 출발지로 들어가 있고, 더 고를 수 있다
  await userEvent.click(await screen.findByRole("combobox", { name: "출발지" }));
  const list = screen.getByRole("listbox", { name: "출발지 목록" });
  expect(within(list).getByRole("option", { name: /shop.*네임스페이스 전체/ })).toHaveAttribute("aria-selected", "true");
  await userEvent.click(within(list).getByRole("option", { name: /ledger/ }));

  const to = screen.getByRole("combobox", { name: "도착지" });
  await userEvent.type(to, "a.com:99999{Enter}");
  expect(screen.getByRole("alert")).toHaveTextContent("a.com:99999");
  await userEvent.clear(to);
  await userEvent.type(to, "github.com:443, evil.com:443{Enter}");
  expect(await screen.findByRole("button", { name: "web → evil.com:443: 허용" })).toBeInTheDocument();
  expect(sent.at(-1)).toMatchObject({ from: ["ns:shop", "uid-ledger"], yaml: "" });
  expect(await screen.findByLabelText("시험 결론")).toHaveTextContent("모두 보낼 수 있음");

  await userEvent.click(screen.getByRole("checkbox", { name: "이 주소만 허용해 보기" }));
  expect(await screen.findByRole("button", { name: "web → 그 밖의 도메인: 허용에서 막힘" })).toBeInTheDocument();
  expect(sent.at(-1)?.yaml.split("---")).toHaveLength(2);
  await userEvent.click(screen.getByRole("checkbox", { name: "evil.com:443 허용" }));
  expect(await screen.findByRole("button", { name: "web → evil.com:443: 허용에서 막힘" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "web → github.com:443: 허용" })).toBeInTheDocument();
  expect(screen.getByLabelText("시험 결론")).toHaveTextContent("2가지 중 1가지만 보낼 수 있음");
  expect(screen.getByRole("region", { name: "이 주소만 허용했을 때" })).toHaveTextContent("그 정책도 고쳐야 합니다");
});

it("도착지로 워크로드와 네임스페이스를 고르고, 뺀다", async () => {
  const { sent } = setup("/network?part=test&s=shop%2Fweb");
  await userEvent.click(await screen.findByRole("combobox", { name: "도착지" }));
  const list = screen.getByRole("listbox", { name: "도착지 목록" });
  await userEvent.click(within(list).getByRole("option", { name: /pay.*네임스페이스 전체/ }));
  await userEvent.click(within(list).getByRole("option", { name: /api/ }));
  await waitFor(() => expect(sent.at(-1)).toMatchObject({ from: ["uid-web"], targets: [{ host: "ns:pay" }, { host: "uid-api" }] }));
  await userEvent.click(screen.getByRole("button", { name: "출발지에서 shop/web 빼기" }));
  expect(screen.getByText("출발지를 고르면 결과가 나옵니다.")).toBeInTheDocument();
});

it("출발지가 하나면 도착지마다 한 줄로 결과와 까닭을 보인다", async () => {
  setup("/network?part=test&s=shop%2Fweb");
  const to = await screen.findByRole("combobox", { name: "도착지" });
  await userEvent.type(to, "github.com:443{Enter}");
  const table = await screen.findByRole("table", { name: "시험 결과" });
  const row = within(table).getByRole("row", { name: /github\.com/ });
  expect(within(row).getByRole("button", { name: "web → github.com:443: 허용" })).toBeInTheDocument();
  expect(row).toHaveTextContent("정책이 허용");
});

it("왼쪽 목록을 접으면 기억하고, 다시 펼친다", async () => {
  setup();
  await userEvent.click(await screen.findByRole("button", { name: "워크로드 접기" }));
  expect(localStorage.getItem("kubescope.side.reach")).toBe("0");
  await userEvent.click(screen.getByRole("button", { name: "워크로드 펼치기" }));
  expect(localStorage.getItem("kubescope.side.reach")).toBe("1");
});
