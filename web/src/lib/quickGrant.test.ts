import { describe, expect, it } from "vitest";
import type { AccessPermission, GraphResponse } from "../api/types";
import { scopesFor, ownedKinds, relatedTo } from "./quickGrant";

const perm = (id: string, extra: Partial<AccessPermission> = {}): AccessPermission => ({ id, label: id, management: false, keyed: false, ready: true, resources: [], implies: [], ...extra });
const CATALOG = [
  perm("resource.view"),
  perm("pod.logs", { resources: ["/pods"] }),
  perm("workload.restart", { resources: ["apps/deployments", "apps/statefulsets"], change: true }),
  perm("configmap.keys.view", { keyed: true, resources: ["/configmaps"] }),
];

describe("scopesFor", () => {
  const [view, logs, , keys] = CATALOG as [AccessPermission, AccessPermission, AccessPermission, AccessPermission];
  it("맞지 않는 종류에는 주지 않고, 모든 종류는 권한이 쓰는 종류로 나눈다", () => {
    expect(scopesFor(logs, { group: "apps", resource: "deployments" }, "a")).toEqual([]);
    expect(scopesFor(view, { group: "*", resource: "*" }, "a")).toEqual([{ namespace: "a", group: "*", resource: "*", name: "*" }]);
    expect(scopesFor(logs, { group: "*", resource: "*" }, "a")).toEqual([{ namespace: "a", group: "", resource: "pods", name: "*" }]);
  });
  it("키를 나누는 권한에는 키를 넣고, 워크로드에 딸린 것에는 주지 않는다", () => {
    expect(scopesFor(keys, { group: "", resource: "configmaps", name: "conf" }, "a", "app.yaml")).toEqual([{ namespace: "a", group: "", resource: "configmaps", name: "conf", key: "app.yaml" }]);
    expect(scopesFor(keys, { group: "", resource: "configmaps", owner: "apps/deployments/web" }, "a")).toEqual([]);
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
