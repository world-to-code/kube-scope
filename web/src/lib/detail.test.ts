import { describe, expect, it } from "vitest";
import { containerLines, detailBlocks, secondaryNetworks, type DetailBlock } from "./detail";

const find = (bs: DetailBlock[], id: string) => bs.find((b) => b.id === id);
const rows = (b: DetailBlock | undefined) => (b?.groups ?? []).flatMap((g) => g.rows.map((r) => [r.key, r.value]));

describe("상세 묶음", () => {
  it("ResourceQuota: 항목마다 쓴 몫, 90% 넘으면 주의", () => {
    const q = find(detailBlocks("ResourceQuota", { status: { hard: { pods: "40", "requests.memory": "16Gi", "count/jobs": "x" }, used: { pods: "10", "requests.memory": "15Gi" } } }), "quota");
    const rs = q?.groups[0]?.rows ?? [];
    const by = (k: string) => rs.find((r) => r.key === k);
    expect(by("pods")).toMatchObject({ value: "10 / 40", share: 0.25 });
    expect(by("pods")?.tone).toBeUndefined();
    expect(by("requests.memory")).toMatchObject({ value: "15Gi / 16Gi", tone: "warn" });
    expect(by("count/jobs")?.share).toBeUndefined();
  });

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
    expect(keys({ dataKeys: ["a"] })).toBeDefined();
    expect(keys({ dataKeys: ["a"] })?.note).toBeUndefined();
    const changed = detailBlocks("ConfigMap", { dataKeys: ["a"], changedKeys: ["a"], changedKeysMore: true }).find((b) => b.id === "config-changed");
    expect(JSON.stringify(changed)).toContain('"key":"a"');
    expect(changed?.note).toContain("일부만");
    expect(detailBlocks("ConfigMap", { dataKeys: ["a"] }).some((b) => b.id === "config-changed")).toBe(false);
  });
});

describe("종류별 설정", () => {
  const find = (kind: string, detail: unknown, id: string) => detailBlocks(kind, detail).find((b) => b.id === id);

  it("엔드포인트의 주소, 노드, 대상, 포트를 보여 주고 대상으로 이동할 수 있다", () => {
    const detail = {
      addressType: "IPv4",
      ports: [{ name: "http", port: 8080, protocol: "TCP" }],
      endpoints: [
        { addresses: ["10.0.0.1"], ready: true, nodeName: "w1", target: { kind: "Pod", namespace: "demo", name: "web-1", uid: "u1" } },
        { addresses: ["10.0.0.2"], ready: false, targetHidden: true },
      ],
    };
    const b = find("EndpointSlice", detail, "endpoints");
    expect(b?.count).toBe(2);
    expect(b?.endpoints).toEqual([
      { address: "10.0.0.1", state: "ready", target: "web-1", ref: { uid: "u1", kind: "Pod", namespace: "demo", name: "web-1" }, node: "w1", more: [{ key: "대상 UID", value: "u1" }] },
      { address: "10.0.0.2", state: "notReady", target: "없거나 볼 권한이 없음", node: "", more: [] },
    ]);
    expect(find("EndpointSlice", detail, "endpoint-ports")?.count).toBe(1);
    expect(find("EndpointSlice", detail, "endpoint-ports")?.groups[0]?.rows).toContainEqual({ key: "http", value: "8080/TCP" });
  });

  it("워크로드는 만들 Pod 의 컨테이너와 볼륨을 보여 준다", () => {
    const detail = {
      spec: {
        strategy: { type: "RollingUpdate", maxUnavailable: 0 },
        template: { containers: [{ name: "app", image: "i", ports: [{ containerPort: 80 }], livenessProbe: { type: "exec" } }], volumes: [{ type: "configMap", sourceHidden: true }], otherVolumes: 2 },
      },
    };
    expect(find("Deployment", detail, "workload")?.groups[0]?.rows).toContainEqual({ key: "빠져도 되는 수", value: "0" });
    const rows = find("Deployment", detail, "containers")?.groups[0]?.rows;
    expect(rows).toContainEqual({ key: "포트", value: "80/TCP" });
    expect(rows).toContainEqual({ key: "생존 검사", value: "명령 실행 (내용은 수집하지 않음)" });
    expect(find("Deployment", detail, "volumes")?.groups[0]?.rows[0]).toEqual({ key: "ConfigMap", value: "없거나 볼 권한이 없음" });
  });

  it("옛 관측에는 새 묶음이 없다", () => {
    for (const kind of ["EndpointSlice", "Service", "Deployment", "Job", "CronJob", "PersistentVolume"]) {
      expect(detailBlocks(kind, { status: {}, spec: {} }).map((b) => b.id)).toEqual([]);
    }
  });
});

describe("LimitRange 기본값", () => {
  it("API 서버가 채운 요청·제한을 컨테이너 줄에 표시한다", () => {
    const bs = detailBlocks("Pod", {
      spec: {
        limitRanger: "LimitRanger plugin set: cpu, memory request for container app; memory limit for container app; cpu request for init container setup",
        containers: [
          { name: "app", image: "i", resources: { requests: { cpu: "100m", memory: "128Mi" }, limits: { memory: "256Mi" } } },
          { name: "side", image: "i", resources: { requests: { cpu: "50m" } } },
        ],
      },
      status: {},
    });
    const c = find(bs, "containers");
    expect(c?.groups[0]?.rows.filter((r) => r.key.includes("요청"))).toEqual([
      { key: "cpu 요청 / 제한", value: "100m / 없음 (요청은 LimitRange 기본값, 매니페스트에 없음)" },
      { key: "memory 요청 / 제한", value: "128Mi / 256Mi (요청·제한은 LimitRange 기본값, 매니페스트에 없음)" },
    ]);
    expect(c?.groups[1]?.rows.find((r) => r.key.includes("요청"))?.value).toBe("50m / 없음");
  });
});

describe("보조 네트워크", () => {
  it("이름, 인터페이스, 주소", () => {
    expect(secondaryNetworks({ networks: [{ name: "shop/macvlan", interface: "net1", ips: ["192.168.1.5"] }, { name: "b" }] })).toBe("shop/macvlan (net1, 192.168.1.5), b");
    expect(secondaryNetworks({})).toBe("");
  });
});

describe("컨테이너 표", () => {
  it("상태·직전 종료·요청·한도를 한 줄로, init 은 뒤에, LimitRange 가 채운 값은 따로", () => {
    const lines = containerLines({
      spec: {
        limitRanger: "LimitRanger plugin set: cpu request for container app",
        containers: [{ name: "app", image: "r.io/shop/web:1", resources: { requests: { cpu: "100m", memory: "128Mi" }, limits: { memory: "256Mi" } } }],
        initContainers: [{ name: "migrate", image: "m:1" }],
      },
      status: {
        containerStatuses: [{ name: "app", ready: false, restartCount: 4, state: { waiting: { reason: "CrashLoopBackOff" } }, lastState: { terminated: { reason: "OOMKilled", exitCode: 137 } } }],
      },
    });
    expect(lines.map((l) => [l.name, l.init])).toEqual([["app", false], ["migrate", true]]);
    const [app] = lines;
    expect(app).toMatchObject({ ready: false, state: "대기 (CrashLoopBackOff)", warn: true, last: "OOMKilled · 코드 137", restarts: 4, memory: { request: "128Mi", limit: "256Mi" }, cpu: { request: "100m", limit: "" }, defaulted: ["cpu request"] });
    expect(lines[1]).toMatchObject({ ready: null, state: "", restarts: null });
  });

  it("워크로드는 만들 Pod(template) 의 컨테이너", () => {
    expect(containerLines({ spec: { template: { containers: [{ name: "web", image: "w:2" }] } } }).map((l) => l.image)).toEqual(["w:2"]);
  });
});
