import { afterEach, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ClusterChart, ClusterInfo } from "../../api/types";
import { renderApp, stubFetch } from "../../test/utils";
import { ClusterInstalled, ClusterOverview } from "./ClusterPage";

afterEach(() => vi.unstubAllGlobals());

const app = (name: string, chart: string, version: string) => ({ uid: `app-${name}`, kind: "Application" as const, namespace: "cicd", name, chart, version, sync: "Synced", health: "Healthy", syncedAt: null });
const chart = (name: string, version: string, by: ClusterChart["app"]): ClusterChart => ({ chart: name, version, appVersion: "", namespace: "x", release: name, workloads: 1, oldest: null, app: by });
const node = (name: string, kubelet: string) => ({ node: { uid: name, kind: "Node" as const, namespace: "", name }, kubelet, runtime: "containerd://2.2.2", os: "", kernel: "", arch: "" });
const INFO: ClusterInfo = {
  at: "2026-12-02T00:00:00Z",
  nodes: [node("a", "v1.35.5"), node("b", "v1.35.2")],
  components: [{ role: "network", name: "Cilium (CNI)", versions: ["v1.19.4"], pods: 2 }],
  charts: [
    chart("argo-cd", "9.5.16", null),
    chart("cert-manager", "v1.21.2", app("cm", "cert-manager", "1.21.3")),
    chart("same", "1.0.0_b1", app("same", "same", "v1.0.0+b1")),
    chart("ranged", "1.2.3", app("ranged", "ranged", "1.*")),
    chart("sub", "7.0.0", app("kps", "kps", "86.0.1")),
    chart("kps", "", app("kps", "kps", "86.0.1")),
  ],
};
const crd = (name: string) => ({ group: "apiextensions.k8s.io", resource: "customresourcedefinitions", namespace: "", name, uid: name, createdAt: null, cells: {} });
const stub = (info: ClusterInfo = INFO) =>
  stubFetch({
    "/api/v1/cluster/info": () => info,
    "/api/v1/catalog/kinds": () => ({ items: [{ group: "cilium.io", resource: "ciliumnodes", kind: "CiliumNode", version: "v2", namespaced: false, access: "allowed", columns: [], count: 2, truncated: false, listedAt: null }] }),
    "/api/v1/catalog/objects": (u) => (u.searchParams.get("cursor") ? { items: [crd("certificates.cert-manager.io")], nextCursor: null } : { items: [crd("ciliumnodes.cilium.io")], nextCursor: "n" }),
  });

const nodeRes = (name: string, cpu: string, memory: string) => ({ uid: name, kind: "Node", namespace: "", name, status: "healthy", reason: "Ready", observedAt: INFO.at, firstSeenAt: INFO.at, owner: null, summary: { cpu, memory } });

it("개요: 노드 버전이 섞인 것을 알리고, 지금 사용률을 원형으로 보여 준다", async () => {
  stubFetch({
    "/api/v1/cluster/info": () => INFO,
    "/api/v1/resources": () => ({ at: INFO.at, items: [nodeRes("a", "8", "8Gi"), nodeRes("b", "4", "4Gi")], total: 2, nextCursor: null }),
    "/api/v1/usage/nodes": () => ({ items: [{ node: "a", cpuMilli: 2000, memoryBytes: 7 * 2 ** 30, at: INFO.at }] }),
  });
  renderApp(<ClusterOverview />, "/resources/cluster");
  const nodes = await screen.findByRole("region", { name: "노드" });
  expect(within(nodes).getByText("v1.35.2, v1.35.5")).toBeInTheDocument();
  expect(within(nodes).getAllByText("버전이 섞여 있음")).toHaveLength(1);
  const a = within(nodes).getByRole("region", { name: "노드 a" });
  expect(await within(a).findByRole("img", { name: /^CPU 사용 2\.00코어 \/ 할당 가능 8\.00코어, 25%$/ })).toBeInTheDocument();
  expect(within(a).getByRole("img", { name: /^메모리 사용 7\.0Gi \/ 할당 가능 8\.0Gi, 88%, 높음$/ })).toBeInTheDocument();
  expect(within(nodes).getByRole("region", { name: "노드 b" })).toHaveTextContent("값 없음"); // 측정값이 없는 노드
  expect(screen.queryByRole("group", { name: "사용률 보기" })).toBeNull(); // Prometheus 가 없으면 추이로 바꿀 수 없다
  expect(screen.queryByRole("region", { name: "Helm 차트" })).toBeNull(); // 차트·CRD 는 설치된 것 탭에
});

it("설치된 것: 구성 요소, 설정이 다른 차트를 알리고 비교할 수 없는 것은 알리지 않는다", async () => {
  stub();
  const user = userEvent.setup();
  renderApp(<ClusterInstalled />, "/resources/cluster?namespace=x&view=installed");
  expect(within(await screen.findByRole("region", { name: "구성 요소" })).getByText("v1.19.4")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Helm 차트 6" }));
  const row = (name: RegExp) => within(screen.getByRole("region", { name: "Helm 차트" })).getByRole("row", { name });
  expect(row(/^cert-manager/)).toHaveTextContent("설정은 1.21.3");
  for (const name of [/^same/, /^ranged/, /^sub/, /^argo-cd/]) expect(row(name)).not.toHaveTextContent("설정은");
  expect(row(/^sub/)).toHaveTextContent("kps 앱이 배포");
  expect(row(/^kps/)).toHaveTextContent("86.0.1Argo CD 설정 기준");
  expect(row(/^argo-cd/)).toHaveTextContent("연결된 앱 없음");
  expect(within(row(/^cert-manager/)).getByRole("link", { name: "cm" })).toHaveAttribute("href", "/inspect/app-cm?namespace=x");
});

it("설치된 것: CRD 를 끝까지 받아 그룹으로 묶고, 찾으면 펼친다", async () => {
  stub();
  const user = userEvent.setup();
  renderApp(<ClusterInstalled />, "/resources/cluster?view=installed");
  await user.click(await screen.findByRole("button", { name: "CRD 2" }));
  expect(await screen.findByText(/모두 2개/)).toBeInTheDocument();
  const group = (text: string) => screen.getByText(text).closest("details");
  expect(group("cilium.io")?.open).toBe(false);
  expect(screen.getByText("CiliumNode")).toHaveAttribute("href", "/browse?type=cilium.io%2Fciliumnodes");
  expect(screen.getByText("certificates")).toBeInTheDocument(); // 종류를 모르면 이름만
  await user.type(screen.getByRole("searchbox", { name: "CRD 찾기" }), "ciliumnode");
  expect(group("cilium.io")?.open).toBe(true);
  expect(screen.queryByText("cert-manager.io")).toBeNull();
});

it("볼 수 있는 것이 없으면 없다고 한다", async () => {
  stub({ at: INFO.at, nodes: [], components: [], charts: [] });
  const user = userEvent.setup();
  renderApp(<ClusterOverview />, "/resources/cluster");
  expect(await screen.findByText("볼 수 있는 노드가 없습니다.")).toBeInTheDocument();
  renderApp(<ClusterInstalled />, "/resources/cluster?view=installed");
  await user.click(await screen.findByRole("button", { name: "Helm 차트 0" }));
  expect(screen.getByText("찾은 차트가 없습니다")).toBeInTheDocument();
});

it("Prometheus 가 연결돼 있으면 추이(선)로 바꿔 7일까지 고를 수 있다", async () => {
  const { calls } = stubFetch({
    "/api/v1/cluster/info": () => INFO,
    "/api/v1/catalog/kinds": () => ({ items: [] }),
    "/api/v1/catalog/objects": () => ({ items: [], nextCursor: null }),
    "/api/v1/meta": () => ({ clusterId: "c", oldest: null, newest: null, retentionDays: 7, kinds: [], namespaces: [], usageMaxMinutes: 10080, nodeHistory: true }),
    "/api/v1/usage/nodes/history": () => ({ from: "2026-12-01T18:00:00Z", to: "2026-12-02T00:00:00Z", stepSeconds: 120, items: [{ node: "a", points: [[1796169600, 1_500_000, 2 ** 30]] }] }),
  });
  const user = userEvent.setup();
  renderApp(<ClusterOverview />, "/resources/cluster");
  const view = await screen.findByRole("group", { name: "사용률 보기" });
  expect(calls.some((c) => c.startsWith("/api/v1/usage/nodes/history"))).toBe(false); // 원형이 먼저, 추이는 고를 때 읽는다
  await user.click(within(view).getByRole("button", { name: "추이" }));
  expect(await screen.findByRole("region", { name: "a 사용 추이" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "7일" }));
  expect(calls).toContain("/api/v1/usage/nodes/history?minutes=10080");
  await user.click(within(view).getByRole("button", { name: "지금" }));
  expect(screen.queryByRole("region", { name: "a 사용 추이" })).toBeNull();
});
