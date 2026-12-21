import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CatalogKind, CatalogObject, ClusterChart, ClusterInfo } from "../../api/types";
import { buildAddons, filterAddons, groupFamily, wantedVersion } from "../../lib/addons";
import { renderApp, stubFetch } from "../../test/utils";
import { AddonsView } from "./AddonsView";

afterEach(() => vi.unstubAllGlobals());

const app = (name: string, chart: string, version: string) => ({ uid: `app-${name}`, kind: "Application" as const, namespace: "cicd", name, chart, version, sync: "Synced", health: "Healthy", syncedAt: null });
const chart = (name: string, version: string, install: string, by: ClusterChart["app"] = null): ClusterChart => ({ chart: name, version, appVersion: "", namespace: "x", release: name, workloads: 1, oldest: null, app: by, install });
const work = (name: string, status: "healthy" | "degraded" = "healthy") => ({ uid: name, kind: "Deployment" as const, namespace: "x", name, status, reason: status === "healthy" ? "" : "InsufficientReplicas" });
const INFO: ClusterInfo = {
  at: "2026-12-21T00:00:00Z",
  nodes: [],
  components: [],
  charts: [chart("cilium", "1.19.4", "helm:kube-system/cilium"), chart("grafana", "7.0.0", "argo:kps", app("kps", "kube-prometheus-stack", "86.0.1")), chart("kube-prometheus-stack", "", "argo:kps", app("kps", "kube-prometheus-stack", "86.0.1"))],
  installs: [
    { id: "helm:kube-system/cilium", app: null, workloads: [work("cilium-operator")] },
    { id: "argo:kps", app: { ...app("kps", "", ""), health: "Healthy" }, workloads: [work("grafana", "degraded")] },
    { id: "argo:shop", app: { ...app("shop", "", "") }, workloads: [work("cart")] },
  ],
};
const crd = (name: string, installer?: string): CatalogObject => ({ group: "apiextensions.k8s.io", resource: "customresourcedefinitions", namespace: "", name, uid: name, createdAt: null, cells: {}, ...(installer ? { installer } : {}) });
const kind = (group: string, resource: string, name: string, count: number): CatalogKind => ({ group, resource, kind: name, version: "v1", namespaced: true, access: "allowed", columns: ["Ready"], count, truncated: false, listedAt: INFO.at });
const CRDS = [crd("servicemonitors.monitoring.coreos.com", "argo:kps"), crd("probes.monitoring.coreos.com", "argo:kps"), crd("ciliumnodes.cilium.io"), crd("clusters.postgresql.cnpg.io"), crd("gateways.gateway.networking.k8s.io")];
const KINDS = [kind("monitoring.coreos.com", "servicemonitors", "ServiceMonitor", 3), kind("monitoring.coreos.com", "probes", "Probe", 0), kind("cilium.io", "ciliumnodes", "CiliumNode", 2), kind("postgresql.cnpg.io", "clusters", "Cluster", 1)];

describe("설치된 프로그램과 CRD 잇기", () => {
  const all = buildAddons(INFO, CRDS, KINDS);
  const by = (id: string) => all.find((a) => a.id === id);

  it("설치한 표시로 잇고, 하위 차트는 대표 차트 아래에 둔다", () => {
    expect(by("argo:kps")).toMatchObject({ name: "kube-prometheus-stack", via: "argo", objects: 3, guessed: false });
    expect(by("argo:kps")?.subcharts.map((c) => c.chart)).toEqual(["grafana"]);
    expect(by("argo:kps")?.kinds.map((k) => k.kind?.kind)).toEqual(["ServiceMonitor", "Probe"]);
  });

  it("표시가 없으면 이름이 똑같은 차트에만 잇고, 나머지는 API 그룹으로 묶는다", () => {
    expect(by("helm:kube-system/cilium")).toMatchObject({ guessed: true, objects: 2 });
    expect(by("group:cnpg.io")).toMatchObject({ via: "unknown", name: "cnpg.io", objects: 1 });
    expect(by("group:gateway.networking.k8s.io")).toBeDefined();
  });

  it("차트도 CRD 도 없는 앱은 빼고, 문제 있는 것을 먼저 놓는다", () => {
    expect(by("argo:shop")).toBeUndefined();
    expect(all[0]?.id).toBe("argo:kps");
  });

  it("CRD 이름으로도 찾는다", () => {
    expect(filterAddons(all, "servicemon").map((a) => a.id)).toEqual(["argo:kps"]);
    expect(groupFamily("acme.cert-manager.io")).toBe("cert-manager.io");
  });

  it("앱 설정과 다른 버전만 알린다", () => {
    expect(wantedVersion(chart("a", "v1.21.2", "", app("a", "a", "1.21.3")))).toBe("1.21.3");
    expect(wantedVersion(chart("a", "1.0.0_b1", "", app("a", "a", "v1.0.0+b1")))).toBeNull();
    expect(wantedVersion(chart("a", "1.2.3", "", app("a", "a", "1.*")))).toBeNull();
    expect(wantedVersion(chart("a", "1.2.3", "", app("a", "b", "9.0.0")))).toBeNull();
  });
});

it("프로그램을 고르면 워크로드와 CRD 가 나오고, CRD 를 펼치면 만든 리소스가 나온다", async () => {
  stubFetch({
    "/api/v1/cluster/info": () => INFO,
    "/api/v1/catalog/kinds": () => ({ items: KINDS }),
    "/api/v1/catalog/objects": (u) =>
      u.searchParams.get("resource") === "customresourcedefinitions"
        ? { items: CRDS, nextCursor: null }
        : { items: [{ ...crd("web"), group: "monitoring.coreos.com", resource: "servicemonitors", namespace: "shop", name: "web-monitor", cells: { Ready: "True" } }], nextCursor: null },
  });
  const user = userEvent.setup();
  renderApp(<AddonsView />, "/resources/operators");
  const detail = await screen.findByRole("region", { name: "kube-prometheus-stack" });
  expect(within(detail).getByRole("link", { name: "grafana" })).toHaveAttribute("href", "/inspect/grafana");
  expect(within(detail).getByRole("link", { name: "kps" })).toHaveAttribute("href", "/inspect/app-kps");
  expect(within(detail).queryByText("Probe")).toBeNull();
  await user.click(within(detail).getByRole("button", { name: "빈 종류 1개 보기" }));
  expect(within(detail).getByText("Probe")).toBeInTheDocument();
  await user.click(within(detail).getByRole("button", { name: "ServiceMonitor 3개 보기" }));
  expect(await within(detail).findByText("web-monitor")).toBeInTheDocument();
  await user.click(within(screen.getByRole("list", { name: "설치한 곳을 모르는 CRD" })).getByRole("button", { name: /cnpg.io/ }));
  expect(within(await screen.findByRole("region", { name: "cnpg.io" })).getByRole("button", { name: "Cluster 1개 보기" })).toBeInTheDocument();
});
