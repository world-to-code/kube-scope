import { describe, expect, it } from "vitest";
import text from "../api/types.ts?raw";
import { detailBlocks } from "./detail";
import { detailedKind } from "./browse";
import { kindLabel, KIND_SHORT } from "./kinds";
import { LENSES, LENS_KINDS, lensKind, lensOf } from "./lens";
import { columnsFor, groupOfKind, isClusterScoped } from "./resourceTable";

describe("렌즈 표", () => {
  it("types.ts 의 LensKind 가 표의 저장 이름과 같다", () => {
    const block = text.slice(text.indexOf("export type LensKind ="), text.indexOf(";", text.indexOf("export type LensKind =")));
    const union = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(union)).toEqual(new Set(LENSES.map(lensKind)));
  });

  it("역할의 메뉴 묶음에 들어가고, 이름이 겹치는 것은 프로젝트를 붙인다", () => {
    expect(groupOfKind("VirtualService")?.key).toBe("network");
    expect(groupOfKind("ScaledObject")?.key).toBe("config");
    expect(groupOfKind("Backup")?.key).toBe("storage");
    expect(kindLabel("Gateway.networking.istio.io")).toBe("Gateway (Istio)");
    expect(kindLabel("VirtualService")).toBe("VirtualService");
    expect(KIND_SHORT.VirtualService).toBe("VS");
    expect(KIND_SHORT["Gateway.networking.istio.io"]).toBe("IGW");
    // 그래프 배지의 약칭은 모든 종류에서 서로 다르다
    const shorts = Object.values(KIND_SHORT);
    expect(new Set(shorts).size).toBe(shorts.length);
    expect(isClusterScoped("NodePool")).toBe(true);
    expect(LENS_KINDS).toHaveLength(LENSES.length);
  });

  it("전체 종류의 CRD 를 렌즈 종류로 잇는다 (그룹까지 본다)", () => {
    expect(detailedKind({ group: "networking.istio.io", kind: "Gateway" })).toEqual({ kind: "Gateway.networking.istio.io", section: "network" });
    expect(detailedKind({ group: "gateway.networking.k8s.io", kind: "Gateway" })?.kind).toBe("Gateway");
  });

  it("목록 칸과 상세는 표의 칸으로", () => {
    expect(columnsFor("VirtualService").map((c) => c.label)).toEqual(expect.arrayContaining(["호스트", "입구", "나눔"]));
    const blocks = detailBlocks("VirtualService", { lens: { fields: { "spec.hosts[]": ["reviews"], "spec.http[].route[].weight": [90, 10], "spec.http[].timeout": ["2s"] } } });
    const lens = blocks.find((b) => b.id === "lens");
    expect(lens?.title).toBe("Istio · 요청 경로 규칙");
    expect(lens?.groups[0]?.rows).toEqual([
      { key: "호스트", value: "reviews" },
      { key: "나눔", value: "90, 10" },
      { key: "http.timeout", value: "2s" },
    ]);
    expect(lensOf("Pod")).toBeUndefined();
  });
});
