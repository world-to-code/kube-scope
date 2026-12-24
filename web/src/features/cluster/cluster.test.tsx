import { afterEach, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ClusterInfo } from "../../api/types";
import { renderApp, stubFetch } from "../../test/utils";
import { ClusterComponents, ClusterOverview } from "./ClusterPage";

afterEach(() => vi.unstubAllGlobals());

const node = (name: string, kubelet: string) => ({ node: { uid: name, kind: "Node" as const, namespace: "", name }, kubelet, runtime: "containerd://2.2.2", os: "", kernel: "", arch: "" });
const INFO: ClusterInfo = {
  at: "2026-12-02T00:00:00Z",
  nodes: [{ ...node("a", "v1.35.5"), reserved: { cpu: 7, cpuMax: 8, memory: 2 * 2 ** 30, memoryMax: 8 * 2 ** 30, pods: 30, podsMax: 110, partial: true } }, node("b", "v1.35.2")],
  components: [{ role: "network", name: "Cilium (CNI)", versions: ["v1.19.4"], pods: 2 }],
  charts: [],
  installs: [],
};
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
  // 예약(요청 합): CPU · 메모리 · Pod 자리. 볼 수 없는 Pod 가 있으면 더 클 수 있다고
  const reserved = within(a).getByRole("group", { name: "a 예약" });
  expect(within(reserved).getByRole("img", { name: /^CPU 예약 7\.00코어 \/ 할당 가능 8\.00코어, 88%, 높음 \(볼 수 없는 Pod 가 있어 더 클 수 있음\)$/ })).toBeInTheDocument();
  expect(within(reserved).getByRole("img", { name: /^Pod 자리 예약 30개 \/ 할당 가능 110개, 27%/ })).toBeInTheDocument();
  expect(within(nodes).getByRole("region", { name: "노드 b" })).toHaveTextContent("값 없음"); // 측정값이 없는 노드
  expect(screen.queryByRole("group", { name: "사용률 보기" })).toBeNull(); // Prometheus 가 없으면 추이로 바꿀 수 없다
});

it("구성 요소: 이미지로 찾은 것과 버전을 보여 준다", async () => {
  stubFetch({ "/api/v1/cluster/info": () => INFO });
  renderApp(<ClusterComponents />, "/resources/cluster?view=installed");
  expect(within(await screen.findByRole("region", { name: "구성 요소" })).getByText("v1.19.4")).toBeInTheDocument();
});

it("볼 수 있는 노드가 없으면 없다고 한다", async () => {
  stubFetch({ "/api/v1/cluster/info": () => ({ ...INFO, nodes: [], components: [] }) });
  renderApp(<ClusterOverview />, "/resources/cluster");
  expect(await screen.findByText("볼 수 있는 노드가 없습니다.")).toBeInTheDocument();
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
