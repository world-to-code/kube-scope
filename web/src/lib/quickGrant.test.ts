import { describe, expect, it } from "vitest";
import type { AccessPermission, GraphResponse } from "../api/types";
import { buildQuick, ownedKinds, relatedTo } from "./quickGrant";

const perm = (id: string, extra: Partial<AccessPermission> = {}): AccessPermission => ({ id, label: id, management: false, keyed: false, ready: true, resources: [], implies: [], ...extra });
const CATALOG = [
  perm("resource.view"),
  perm("pod.logs", { resources: ["/pods"] }),
  perm("workload.restart", { resources: ["apps/deployments", "apps/statefulsets"], change: true }),
  perm("configmap.keys.view", { keyed: true, resources: ["/configmaps"] }),
];
const deploy = { group: "apps", resource: "deployments", label: "Deployment" };
const pods = { group: "", resource: "pods", label: "Pod" };

describe("buildQuick", () => {
  it("네임스페이스 × 대상 × 동작을 만들고, 맞지 않는 조합은 빼며, 같은 동작끼리 묶는다", () => {
    const r = buildQuick({ namespaces: ["a", "b"], targets: [deploy, pods], actions: ["resource.view", "pod.logs", "workload.restart"], delegable: false }, CATALOG);
    expect(r.count).toBe(8); // 보기 4 + 로그 2 + 재시작 2
    expect(r.skipped).toBe(4); // 로그를 Deployment 에, 재시작을 Pod 에
    expect(r.statements).toEqual([
      { actions: ["resource.view", "workload.restart"], resources: [
        { namespace: "a", group: "apps", resource: "deployments", name: "*" },
        { namespace: "b", group: "apps", resource: "deployments", name: "*" },
      ], delegable: false },
      { actions: ["pod.logs", "resource.view"], resources: [
        { namespace: "a", group: "", resource: "pods", name: "*" },
        { namespace: "b", group: "", resource: "pods", name: "*" },
      ], delegable: false },
    ]);
  });

  it("모든 종류는 동작이 쓰는 종류로 나누고, 키를 나누는 동작에는 모든 키를 준다", () => {
    const r = buildQuick({ namespaces: ["a"], targets: [{ group: "*", resource: "*", label: "모든 종류" }], actions: ["resource.view", "pod.logs", "configmap.keys.view"], expires: "2026-12-31T00:00:00.000Z", delegable: true }, CATALOG);
    expect(r.skipped).toBe(0);
    expect(r.statements.flatMap((s) => s.resources.map((v) => `${s.actions.join("+")} ${v.group}/${v.resource} ${v.key ?? ""}`))).toEqual([
      "resource.view */* ",
      "pod.logs /pods ",
      "configmap.keys.view /configmaps *",
    ]);
    expect(r.statements.every((s) => s.delegable && s.expires === "2026-12-31T00:00:00.000Z")).toBe(true);
  });

  it("워크로드가 만든 것에는 키를 나누는 동작을 주지 않고, 이미 받은 권한은 빼고 센다", () => {
    const owned = { group: "", resource: "configmaps", owner: "apps/deployments/web", label: "x" };
    expect(buildQuick({ namespaces: ["a"], targets: [owned], actions: ["configmap.keys.view"], delegable: false }, CATALOG).skipped).toBe(1);
    const existing = [{ id: "g", permission: "resource.view", scope: { namespace: "a", group: "", resource: "pods", name: "*" }, delegable: false }];
    const r = buildQuick({ namespaces: ["a", "b"], targets: [pods], actions: ["resource.view"], delegable: false }, CATALOG, existing);
    expect([r.count, r.held]).toEqual([1, 1]);
    expect(r.statements[0]?.resources).toEqual([{ namespace: "b", group: "", resource: "pods", name: "*" }]);
  });

  it("워크로드가 만드는 종류", () => {
    expect(ownedKinds("apps/deployments")).toEqual(["apps/replicasets", "/pods"]);
    expect(ownedKinds("batch/cronjobs")).toEqual(["batch/jobs", "/pods"]);
    expect(ownedKinds("apps/statefulsets")).toEqual(["/pods"]);
  });
});

describe("relatedTo", () => {
  const node = (uid: string, kind: string, name: string) => ({ uid, kind, namespace: "a", name, status: "Healthy", reason: "" });
  const graph = {
    at: "",
    truncated: false,
    nodes: [node("d", "Deployment", "web"), node("rs", "ReplicaSet", "web-1"), node("p", "Pod", "web-1-x"), node("s", "Service", "web"), node("i", "Ingress", "web"),
      node("c", "ConfigMap", "web-config"), node("h", "HorizontalPodAutoscaler", "web"), node("n", "Node", "n1"), node("o", "Service", "other"), node("x", "Mystery", "m")],
    edges: [
      { source: "d", target: "rs", type: "owns" }, { source: "rs", target: "p", type: "owns" }, { source: "s", target: "p", type: "selects" },
      { source: "i", target: "s", type: "routes" }, { source: "p", target: "c", type: "uses" }, { source: "h", target: "d", type: "scales" },
      { source: "p", target: "n", type: "runsOn" }, { source: "o", target: "x", type: "selects" }, { source: "x", target: "p", type: "refers" },
    ],
  } as unknown as GraphResponse;
  const kinds: Record<string, string> = { Service: "/services", Ingress: "networking.k8s.io/ingresses", ConfigMap: "/configmaps", HorizontalPodAutoscaler: "autoscaling/horizontalpodautoscalers" };

  it("워크로드와 만든 것에 이어진 것, Service 로 보내는 Ingress 를 찾고 모르는 종류와 Node 는 뺀다", () => {
    expect(relatedTo(graph, "Deployment", "web", (k) => kinds[k]).map((r) => `${r.kind}/${r.name} ${r.via}`)).toEqual([
      "ConfigMap/web-config Pod가 씀",
      "HorizontalPodAutoscaler/web 크기를 정함",
      "Ingress/web Service로 통신을 보냄",
      "Service/web Pod를 고름",
    ]);
    expect(relatedTo(graph, "Deployment", "none", (k) => kinds[k])).toEqual([]);
  });
});
