import { afterEach, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ClusterChart, ClusterInfo } from "../../api/types";
import { renderApp, stubFetch } from "../../test/utils";
import ClusterPage from "./ClusterPage";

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

it("버전이 섞인 것과 설정이 다른 차트를 알리고, 비교할 수 없는 것은 알리지 않는다", async () => {
  stub();
  renderApp(<ClusterPage />, "/cluster?namespace=x");
  const nodes = await screen.findByRole("region", { name: "노드" });
  expect(within(nodes).getByText("v1.35.2, v1.35.5")).toBeInTheDocument();
  expect(within(nodes).getAllByText("버전이 섞여 있음")).toHaveLength(1);
  expect(within(screen.getByRole("region", { name: "구성 요소" })).getByText("v1.19.4")).toBeInTheDocument();

  const row = (name: RegExp) => within(screen.getByRole("region", { name: "Helm 차트" })).getByRole("row", { name });
  expect(row(/^cert-manager/)).toHaveTextContent("설정은 1.21.3");
  for (const name of [/^same/, /^ranged/, /^sub/, /^argo-cd/]) expect(row(name)).not.toHaveTextContent("설정은");
  expect(row(/^sub/)).toHaveTextContent("kps 앱이 배포");
  expect(row(/^kps/)).toHaveTextContent("86.0.1Argo CD 설정 기준");
  expect(row(/^argo-cd/)).toHaveTextContent("연결된 앱 없음");
  expect(within(row(/^cert-manager/)).getByRole("link", { name: "cm" })).toHaveAttribute("href", "/inspect/app-cm?namespace=x");
});

it("CRD 를 끝까지 받아 그룹으로 묶고, 찾으면 펼친다", async () => {
  stub();
  renderApp(<ClusterPage />, "/cluster");
  expect(await screen.findByText(/모두 2개/)).toBeInTheDocument();
  const group = (text: string) => screen.getByText(text).closest("details");
  expect(group("cilium.io")?.open).toBe(false);
  expect(screen.getByText("CiliumNode")).toHaveAttribute("href", "/browse?type=cilium.io%2Fciliumnodes");
  expect(screen.getByText("certificates")).toBeInTheDocument(); // 종류를 모르면 이름만
  await userEvent.setup().type(screen.getByRole("searchbox", { name: "CRD 찾기" }), "ciliumnode");
  expect(group("cilium.io")?.open).toBe(true);
  expect(screen.queryByText("cert-manager.io")).toBeNull();
});

it("볼 수 있는 것이 없으면 없다고 한다", async () => {
  stub({ at: INFO.at, nodes: [], components: [], charts: [] });
  renderApp(<ClusterPage />, "/cluster");
  expect(await screen.findByText("볼 수 있는 노드가 없습니다.")).toBeInTheDocument();
  expect(screen.getByText("찾은 차트가 없습니다")).toBeInTheDocument();
});
