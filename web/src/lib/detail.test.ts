import { describe, expect, it } from "vitest";
import { detailBlocks, type DetailBlock } from "./detail";

const find = (bs: DetailBlock[], id: string) => bs.find((b) => b.id === id);
const rows = (b: DetailBlock | undefined) => (b?.groups ?? []).flatMap((g) => g.rows.map((r) => [r.key, r.value]));

describe("상세 묶음", () => {
  it("Pod: 컨테이너 상태와 요청/제한, 라벨, 스케줄링 조건", () => {
    const bs = detailBlocks("Pod", {
      meta: { labels: { b: "2", a: "1" }, annotations: { note: "x" } },
      spec: {
        serviceAccountName: "sa",
        nodeSelector: { disk: "ssd" },
        tolerations: [{ key: "gpu", operator: "Exists", effect: "NoSchedule" }, { operator: "Exists" }, { key: "node.kubernetes.io/not-ready", operator: "Exists", effect: "NoExecute", tolerationSeconds: 300 }],
        containers: [
          { name: "app", image: "img:1", resources: { requests: { cpu: "100m", memory: "1Gi" }, limits: { memory: "2Gi" } } },
          { name: "side", image: "img:2" },
        ],
      },
      status: { qosClass: "Burstable", conditions: [{ type: "Ready", status: "False" }], containerStatuses: [{ name: "app", restartCount: 2, state: { waiting: { reason: "CrashLoopBackOff" } } }] },
    });
    const containers = find(bs, "containers");
    expect(containers?.groups.map((g) => g.title)).toEqual(["app", "side"]);
    expect(containers?.groups[0]?.rows).toEqual([
      { key: "이미지", value: "img:1" },
      { key: "상태", value: "대기 (CrashLoopBackOff)", tone: "warn" },
      { key: "재시작", value: "2회", tone: "warn" },
      { key: "cpu 요청 / 제한", value: "100m / 없음" },
      { key: "memory 요청 / 제한", value: "1Gi / 2Gi" },
    ]);
    expect(rows(find(bs, "labels"))).toEqual([["a", "1"], ["b", "2"]]);
    expect(find(bs, "annotations")).toMatchObject({ count: 1, open: false });
    expect(rows(find(bs, "scheduling"))).toEqual([
      ["QoS 등급", "Burstable"],
      ["서비스어카운트", "sa"],
      ["disk", "ssd"],
      ["gpu", "있으면 · NoSchedule"],
      ["(모든 키)", "있으면 · 모든 효과"],
      ["node.kubernetes.io/not-ready", "있으면 · NoExecute · 300초 동안만"],
    ]);
    expect(find(bs, "conditions")?.groups[0]?.rows[0]?.tone).toBe("warn");
  });

  it("끝난 Pod 의 Ready=False 는 강조하지 않는다", () => {
    const bs = detailBlocks("Pod", { status: { phase: "Succeeded", conditions: [{ type: "Ready", status: "False", reason: "PodCompleted" }] } });
    expect(find(bs, "conditions")?.groups[0]?.rows[0]).toEqual({ key: "Ready", value: "False (PodCompleted)" });
  });

  it("Node: 테인트, 용량, 노드 정보. 압박 조건은 True 가 나쁘다", () => {
    const node = (taints: unknown) => ({
      spec: { taints },
      status: {
        capacity: { cpu: "8", memory: "8Gi", "hugepages-1Gi": "0" },
        allocatable: { cpu: "7", memory: "4Gi", "hugepages-1Gi": "0" },
        nodeInfo: { kubeletVersion: "v1.35.5" },
        addresses: [{ type: "InternalIP", address: "10.0.0.1" }],
        conditions: [{ type: "MemoryPressure", status: "True" }, { type: "Ready", status: "True" }],
      },
    });
    const bs = detailBlocks("Node", node([{ key: "dedicated", value: "gpu", effect: "NoSchedule" }]));
    expect(find(bs, "taints")?.groups[0]?.rows[0]).toEqual({ key: "dedicated", value: "gpu : NoSchedule", raw: "dedicated=gpu:NoSchedule" });
    expect(rows(find(bs, "capacity"))).toEqual([["cpu", "7 / 8"], ["memory", "4.0Gi / 8.0Gi"]]);
    expect(rows(find(bs, "node"))).toEqual([["kubelet", "v1.35.5"], ["InternalIP", "10.0.0.1"]]);
    expect(find(bs, "conditions")?.groups[0]?.rows.map((r) => r.tone)).toEqual(["warn", undefined]);
    expect(find(detailBlocks("Node", node(undefined)), "taints")).toMatchObject({ count: 0, empty: expect.stringContaining("테인트가 없습니다") as string });
  });

  it("ConfigMap: 키 이름만 보여 준다", () => {
    const bs = detailBlocks("ConfigMap", { dataKeys: ["app.yaml"], binaryDataKeys: ["logo.png"] });
    expect(rows(find(bs, "config-keys"))).toEqual([["app.yaml", "텍스트"], ["logo.png", "바이너리"]]);
  });

  it("없거나 모양이 다른 상세에서도 깨지지 않는다", () => {
    for (const bad of [null, undefined, "x", 3, [], {}, { spec: [], status: "x", meta: 1, managers: [1, null] }]) {
      for (const kind of ["Pod", "Node", "Application", "ConfigMap"]) expect(() => detailBlocks(kind, bad)).not.toThrow();
    }
    expect(detailBlocks("ConfigMap", {})).toEqual([]); // 옛 관측: 수집하지 않은 라벨을 "없다" 고 말하지 않는다
  });
});

describe("숨긴 ConfigMap 키", () => {
  it("빠진 키가 있다고 알리고, 키가 없는 ConfigMap 과 구별한다", () => {
    const keys = (status: Record<string, unknown>) => detailBlocks("ConfigMap", status).find((b) => b.id === "config-keys");
    expect(keys({ dataKeys: ["a"], keysHidden: true })?.note).toContain("빠져 있습니다");
    expect(JSON.stringify(keys({ dataKeys: [], keysHidden: true }))).toContain("볼 수 있는 키가 없습니다");
    expect(keys({ dataKeys: ["a"] })?.note).not.toContain("빠져 있습니다");
  });
});
