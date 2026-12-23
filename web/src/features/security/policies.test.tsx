import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHandlers } from "../../../mock/handlers";
import { buildWorld } from "../../../mock/world";
import { answer } from "../../demo/install";
import { impactKey, impactRows, isNetworkPolicyText, stateText } from "../../lib/reach";
import PolicyDetail from "./PolicyDetail";
import { PolicyPreview } from "./ReachImpact";

const wrap = (path: string, node: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => {
  const handle = createHandlers(buildWorld(Date.now()));
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => Promise.resolve(answer(handle, new URL(input, "http://localhost"), init?.method ?? "GET", init?.body)));
});
afterEach(() => vi.unstubAllGlobals());

describe("네트워크 정책", () => {
  it("변경을 펼치면 달라진 통신과 앞뒤 규칙이 보인다", async () => {
    wrap(
      `/network/policies/payments/pg-gateway-egress?kind=CiliumNetworkPolicy&tab=history`,
      <Routes>
        <Route path="/network/policies/:ns/:name" element={<PolicyDetail />} />
      </Routes>,
    );
    const row = await screen.findByText("바꿈");
    const item = row.closest("details") as HTMLDetailsElement;
    item.open = true;
    fireEvent(item, new Event("toggle"));
    expect(await within(item).findByRole("region", { name: "범위가 바뀜" })).toBeTruthy();
    expect(within(item).getAllByText(/toss\.im/).length).toBeGreaterThan(0);
    expect(within(item).getByText("바뀌기 전")).toBeTruthy();
  });

  it("정책 상세는 규칙과 적용된 파드, 지금 정책에서 시작하는 미리 보기를 보인다", async () => {
    const detail = (tab = "") =>
      wrap(
        `/network/policies/shop/shop-ingress${tab}`,
        <Routes>
          <Route path="/network/policies/:ns/:name" element={<PolicyDetail />} />
        </Routes>,
      );
    const view = detail();
    expect(await screen.findByRole("heading", { level: 1, name: "shop-ingress" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "위치" }).textContent).toContain("정책");
    expect(within(screen.getByRole("region", { name: "적용된 파드" })).getAllByRole("listitem").length).toBeGreaterThan(0);
    view.unmount();
    detail("?tab=preview");
    expect(await screen.findByText("지금 정책에서 시작합니다. 고친 뒤 통신 영향을 봅니다.")).toBeTruthy();
    expect(screen.queryByText("예시")).toBeNull();
    // 미리 본 변경을 수정안으로: 고치기 전에는 누를 수 없다
    const fix = screen.getByRole("region", { name: "수정안으로 만들기" });
    expect(within(fix).getByText(/고친 줄이 없습니다/)).toBeTruthy();
    expect((within(fix).getByRole("button", { name: "수정안으로 만들기" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("적용 전 정책이 막을 통신을 보여 준다", async () => {
    const yaml = "apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata: {name: deny, namespace: monitoring}\nspec: {podSelector: {}, policyTypes: [Ingress]}\n";
    const view = wrap("/security", <PolicyPreview text={yaml} />);
    fireEvent.click(screen.getByRole("button", { name: "통신 영향 보기" }));
    expect(await screen.findByRole("region", { name: "새로 막힘" })).toBeTruthy();
    // 글을 고치면 앞의 결과는 사라진다
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <PolicyPreview text="kind: Pod" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("region", { name: "새로 막힘" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "통신 영향 보기" }));
    expect((await screen.findByRole("alert")).textContent).toContain("NetworkPolicy");
  });

  it("이미 정책이 있는 곳에 허용을 더해도 새로 막히는 곳은 없다", async () => {
    const yaml = "apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata: {name: same, namespace: shop}\nspec: {podSelector: {}, policyTypes: [Ingress], ingress: [{from: [{podSelector: {}}]}]}\n";
    wrap("/security", <PolicyPreview text={yaml} />);
    fireEvent.click(screen.getByRole("button", { name: "통신 영향 보기" }));
    expect(await screen.findByText(/달라지는 통신은 없습니다/)).toBeTruthy();
  });

  it("판정이 달라진 방향을 나눈다", () => {
    const s = (verdict: "allow" | "limited" | "deny" | "unknown", ports: string[] = []) => ({ verdict, ports, except: [] });
    const c = (before: ReturnType<typeof s>, after: ReturnType<typeof s>) => impactKey({ from: null, to: null, before, after });
    expect([c(s("allow"), s("deny")), c(s("deny"), s("limited")), c(s("allow"), s("limited")), c(s("unknown"), s("allow"))]).toEqual(["blocked", "opened", "narrowed", "other"]);
    expect(stateText(s("limited", ["* 443/TCP"]), true)).toBe("모든 주소 443만");
    expect(stateText(s("limited", ["*.toss.im 443/TCP"]), true)).toBe("*.toss.im 443만");
    expect(isNetworkPolicyText("kind: NetworkPolicy # x")).toBe(true);
    expect(isNetworkPolicyText("kind: Deployment")).toBe(false);
  });

  it("똑같이 달라진 통신은 한 줄로 묶는다", () => {
    const ref = (uid: string) => ({ uid, kind: "Deployment" as const, namespace: "n", name: uid });
    const s = (verdict: "allow" | "deny") => ({ verdict, ports: [], except: [] });
    const c = (from: string | null, to: string) => ({ from: from ? ref(from) : null, to: ref(to), before: s("allow"), after: s("deny") });
    // a, b 는 밖과 x, y 와 서로에게서 막힌다
    const rows = impactRows([null, "x", "y", "b"].map((f) => c(f, "a")).concat([null, "x", "y", "a"].map((f) => c(f, "b"))));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.to.map((r) => r?.uid)).toEqual(["a", "b"]);
    expect(rows[0]?.from).toHaveLength(5);
  });
});
