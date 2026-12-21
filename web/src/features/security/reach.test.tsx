import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReachCheck, ReachMap, ReachPeer, ReachStep, ReachWorkload } from "../../api/types";
import { groupPeers, portText, stepText } from "../../lib/reach";
import { renderApp, stubFetch } from "../../test/utils";
import SecurityPage from "./SecurityPage";

afterEach(() => vi.unstubAllGlobals());

const ref = (namespace: string, name: string) => ({ uid: `uid-${name}`, kind: "Deployment" as const, namespace, name });
const work = (namespace: string, name: string, patch: Partial<ReachWorkload> = {}): ReachWorkload => ({ target: ref(namespace, name), pods: 2, ingress: "none", egress: "none", ...patch });
const peer = (namespace: string, name: string, verdict: ReachPeer["verdict"], patch: Partial<ReachPeer> = {}): ReachPeer => ({ target: ref(namespace, name), pods: 1, verdict, ports: [], except: [], blocked: "", ...patch });
const web = work("shop", "web", { egress: "covered" });
const LIST = [web, work("shop", "api"), work("pay", "ledger", { ingress: "covered" })];
const map = (uid: string | null): ReachMap => ({
  at: "2026-12-21T00:00:00Z", collected: true, workloads: LIST, subject: uid ? (LIST.find((w) => w.target.uid === uid) ?? null) : null,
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

const setup = (path = "/security?namespace=shop") => {
  const stub = stubFetch({
    "/api/v1/security/reach": (u) => map(u.searchParams.get("uid")),
    "/api/v1/security/reach/check": () => CHECK,
  });
  renderApp(<SecurityPage />, path);
  return stub;
};

it("정책이 걸린 워크로드를 골라 두고, 보낼 수 있는 곳을 그린다", async () => {
  setup();
  const out = await screen.findByRole("list", { name: "보낼 수 있는 곳" });
  expect(within(out).getByRole("button", { name: /api.*8080 포트/ })).toBeInTheDocument();
  expect(within(out).getByRole("button", { name: /pay.*막힘 1/ })).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(within(out).getByRole("button", { name: /클러스터 밖/ }));
  expect(within(out).getByText("github.com")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("checkbox", { name: "막힌 곳도 보기" }));
  expect(within(screen.getByRole("list", { name: "보낼 수 있는 곳" })).queryByText("pay")).toBeNull();
});

it("주소를 넣으면 어느 정책에서 막히는지 보여 준다. URL 을 붙여 넣어도 된다", async () => {
  const { calls } = setup();
  await userEvent.type(await screen.findByLabelText("받는 곳"), "https://example.com/a?b=c");
  await userEvent.click(screen.getByRole("button", { name: "확인" }));
  expect(await screen.findByText("보낼 수 없음")).toBeInTheDocument();
  const path = screen.getByRole("list", { name: "요청이 지나는 길" });
  expect(path).toHaveTextContent("허용 목록에 없음");
  expect(within(path).getByRole("link", { name: "only-github" }).getAttribute("href")).toContain("view=policies&policy=np");
  const asked = new URL(calls.find((c) => c.includes("/reach/check")) ?? "", "http://x").searchParams;
  expect([asked.get("from"), asked.get("to"), asked.get("port")]).toEqual(["uid-web", "example.com", "443"]);
});

it("그림에서 상대를 누르면 그 둘 사이를 확인한다", async () => {
  const { calls } = setup();
  await userEvent.click(within(await screen.findByRole("list", { name: "보내올 수 있는 곳" })).getByRole("button", { name: /api/ }));
  await waitFor(() => expect(calls.some((c) => c.includes("/reach/check?from=uid-api&protocol=TCP&to=uid-web"))).toBe(true));
});

it("보내는 곳이 목록에 없으면 알린다", async () => {
  setup();
  const from = await screen.findByLabelText("보내는 곳");
  await userEvent.clear(from);
  await userEvent.type(from, "nope");
  await userEvent.click(screen.getByRole("button", { name: "확인" }));
  expect(screen.getByRole("alert")).toHaveTextContent("목록에 있는 워크로드");
});
