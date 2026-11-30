import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CatalogKind, CatalogObject } from "../../api/types";
import { browseCell, categoryOf, detailedKind, groupKinds } from "../../lib/browse";
import { renderApp, stubFetch } from "../../test/utils";
import BrowsePage from "./BrowsePage";

afterEach(() => vi.unstubAllGlobals());

const kind = (group: string, resource: string, name: string, patch: Partial<CatalogKind> = {}): CatalogKind => ({
  group, resource, kind: name, version: "v1", namespaced: true, access: "allowed", columns: [], count: 1, truncated: false, listedAt: "2026-12-01T00:00:00Z", ...patch,
});
const KINDS = [
  kind("", "pods", "Pod", { count: 2 }),
  kind("", "secrets", "Secret", { access: "excluded", count: null, listedAt: null }),
  kind("longhorn.io", "volumes", "Volume", { columns: ["State", "Robustness", "Scheduled"], count: 3 }),
  kind("apiextensions.k8s.io", "customresourcedefinitions", "CustomResourceDefinition", { namespaced: false, count: 170 }),
  kind("kafka.strimzi.io", "kafkas", "Kafka", { count: 0 }),
];
const obj = (group: string, resource: string, name: string, cells: Record<string, string> = {}): CatalogObject => ({ group, resource, namespace: "demo", name, uid: `uid-${name}`, createdAt: null, cells });

describe("분류", () => {
  it("리소스, API 그룹, 하위 도메인 순서로 찾고 모르는 것은 '그 밖'에 둔다", () => {
    const cases: Array<[string, string, string]> = [
      ["", "pods", "workload"], ["", "nodes", "cluster"], ["", "secrets", "config"],
      ["cilium.io", "ciliumnodes", "network"], ["cilium.io", "tracingpolicies", "security"],
      ["policies.kyverno.io", "validatingpolicies", "security"], ["policy", "poddisruptionbudgets", "workload"],
      ["kibana.k8s.elastic.co", "kibanas", "data"], ["gateway.networking.k8s.io", "gateways", "network"],
      ["notkyverno.io", "x", "etc"], ["example.com", "x", "etc"],
    ];
    for (const [group, resource, want] of cases) expect(categoryOf({ group, resource }), `${group}/${resource}`).toBe(want);
  });
  it("비어 있는 종류는 숨기되, 이름으로 찾거나 켜면 나온다", () => {
    const names = (q: string, showEmpty: boolean) => groupKinds(KINDS, { q, showEmpty }).flatMap((g) => g.kinds.map((k) => k.kind));
    expect(names("", false)).not.toContain("Kafka");
    expect(names("", false)).toContain("Secret");
    expect(names("", true)).toContain("Kafka");
    expect(names("strimzi", false)).toEqual(["Kafka"]);
  });
  it("이름이 같아도 다른 API 그룹이면 상세 화면으로 잇지 않는다", () => {
    expect(detailedKind({ group: "postgresql.cnpg.io", kind: "Cluster" })).toEqual({ kind: "Cluster", section: "operators" });
    expect(detailedKind({ group: "management.example.com", kind: "Cluster" })).toBeNull();
    expect(detailedKind({ group: "longhorn.io", kind: "VolumeAttachment" })).toBeNull();
  });
  it("False 가 나쁜 열만 강조한다", () => {
    expect(browseCell("Ready", "False").tone).toBe("warn");
    expect(browseCell("Suspended", "False").tone).toBeUndefined();
    expect(browseCell("Robustness", "healthy").tone).toBe("good");
    expect(browseCell("Ready", undefined).text).toBe("—");
    expect(browseCell("Size", "10737418240").text).toBe("10.0Gi");
    expect(browseCell("Size", "8Gi").text).toBe("8Gi");
  });
});

describe("BrowsePage", () => {
  const setup = (path: string) => {
    const asked: URLSearchParams[] = [];
    stubFetch({
      "/api/v1/catalog/kinds": () => ({ items: KINDS }),
      "/api/v1/catalog/objects": (url) => {
        asked.push(url.searchParams);
        if (url.searchParams.get("resource") !== "volumes") return { items: [obj("", "pods", "web-1")], nextCursor: null };
        return url.searchParams.get("cursor") === "next"
          ? { items: [obj("longhorn.io", "volumes", "vol-2")], nextCursor: null }
          : { items: [obj("longhorn.io", "volumes", "vol-1", { State: "attached", Robustness: "degraded" })], nextCursor: "next" };
      },
    });
    renderApp(<BrowsePage />, path);
    return asked;
  };

  it("종류를 고르면 표의 열과 함께 보여 주고, 커서로 이어서 불러온다", async () => {
    const asked = setup("/browse");
    await userEvent.click(within(await screen.findByRole("navigation", { name: "리소스 종류" })).getByRole("button", { name: /^Volume/ }));
    const table = await screen.findByRole("table", { name: "Volume 목록" });
    expect(within(table).getByText("degraded")).toBeInTheDocument();
    expect(within(table).queryByRole("columnheader", { name: "Scheduled" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "더 보기" }));
    expect(await screen.findByText("vol-2")).toBeInTheDocument();
    expect(screen.getByText("vol-1")).toBeInTheDocument();
    expect(screen.getByText("2개 모두 불러왔습니다.")).toBeInTheDocument();
    expect(asked.map((p) => `${p.get("group")}/${p.get("resource")}/${p.get("cursor")}`)).toEqual(["longhorn.io/volumes/null", "longhorn.io/volumes/next"]);
  });

  it("모든 종류에서 찾은 것 중 자세히 수집하는 것은 상세 화면으로 잇는다", async () => {
    const asked = setup("/browse?q=web");
    expect(await screen.findByRole("link", { name: "web-1" })).toHaveAttribute("href", "/resources/workloads?uid=uid-web-1&kind=Pod");
    expect(asked[0]?.get("resource")).toBeNull();
    expect(asked[0]?.get("q")).toBe("web");
  });

  it("읽지 않는 종류는 이유를 보여 주고 목록을 묻지 않는다", async () => {
    const asked = setup("/browse?type=%2Fsecrets");
    expect(await screen.findByText(/일부러 읽지 않습니다/)).toBeInTheDocument();
    expect(asked).toEqual([]);
  });
});
