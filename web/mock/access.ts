/** 권한 화면을 목 서버에서 볼 수 있게 하는 고정 값. 최고 관리자로 보고, 사용자 dev 하나가 몇 가지 권한을 받았다. */
const perm = (id: string, label: string, patch: Record<string, unknown> = {}) => ({ id, label, management: false, keyed: false, ready: true, resources: [] as string[], implies: [] as string[], ...patch });
const CM = ["/configmaps"];
const WL = ["apps/deployments", "apps/statefulsets", "apps/daemonsets"];
export const CATALOG = [
  perm("resource.view", "리소스 보기"),
  perm("resource.events", "이벤트 보기"),
  perm("resource.history", "변경 이력 보기"),
  perm("resource.yaml.view", "YAML 보기"),
  perm("pod.logs", "로그 보기", { resources: ["/pods"] }),
  perm("pod.metrics", "사용량 보기", { resources: ["/pods"] }),
  perm("configmap.keys.view", "ConfigMap 키 이름 보기", { keyed: true, resources: CM }),
  perm("configmap.values.view", "ConfigMap 값 보기", { keyed: true, resources: CM }),
  perm("configmap.values.edit", "ConfigMap 값 수정", { keyed: true, resources: CM, change: true }),
  perm("secret.view", "Secret 목록 보기", { resources: ["/secrets"] }),
  perm("secret.values.view", "Secret 값 보기", { keyed: true, resources: ["/secrets"] }),
  perm("workload.restart", "재시작", { resources: WL, change: true }),
  perm("workload.scale", "크기 조정", { resources: [...WL.filter((w) => w !== "apps/daemonsets")], change: true }),
  perm("resource.patch", "YAML 수정", { change: true }),
  perm("resource.create", "만들기", { change: true }),
  perm("resource.delete", "삭제", { change: true }),
  perm("pod.exec", "터미널 접속(exec)", { resources: ["/pods"], change: true }),
  perm("user.create", "사용자 만들기", { management: true }),
  perm("grant.create", "권한 주기", { management: true }),
  perm("grant.revoke", "권한 거두기", { management: true }),
];
const s = (namespace: string, group: string, resource: string, name = "*") => ({ namespace, group, resource, name });
export const ACCESS_ME = { id: "root", name: "admin", root: true, grants: [], catalog: CATALOG, live: true };
export const ACCESS_DIR = {
  units: [{ id: "top", parent: "", name: "전체", can: ["user.create", "grant.create", "grant.revoke", "user.disable", "user.invite", "group.member.add"] }],
  users: [
    { id: "root", unit: "top", name: "admin", root: true, disabled: false, linked: true, sessions: 1, seenAt: new Date().toISOString() },
    { id: "dev", unit: "top", name: "dev", root: false, disabled: false, linked: true, sessions: 0 },
  ],
  groups: [{ id: "devs", unit: "top", name: "개발" }],
  members: [{ group: "devs", user: "dev" }],
  grants: [
    { id: "g1", user: "dev", permission: "resource.view", scope: s("shop", "apps", "deployments"), delegable: false, cluster: "applied" },
    { id: "g2", user: "dev", permission: "resource.events", scope: s("shop", "apps", "deployments"), delegable: false, cluster: "applied" },
    { id: "g3", user: "dev", permission: "pod.logs", scope: { ...s("shop", "", "pods", ""), owner: "apps/deployments/web" }, delegable: false, cluster: "applied" },
    { id: "g4", user: "dev", permission: "resource.view", scope: s("demo", "", "services", "web"), delegable: true, cluster: "pending" },
    { id: "g5", user: "dev", permission: "workload.restart", scope: s("demo", "apps", "deployments", "web"), delegable: false, cluster: "applied", expires: new Date(Date.now() + 7 * 86_400_000).toISOString() },
  ],
};
export const ACCESS_BINDER = { triedAt: new Date().toISOString(), okAt: new Date().toISOString(), stopped: false, problem: "", unrevoked: 0, applied: 12, failed: 0 };
export const CATALOG_KINDS = [
  ["", "pods", "Pod"], ["", "services", "Service"], ["", "configmaps", "ConfigMap"], ["", "secrets", "Secret"], ["", "persistentvolumeclaims", "PersistentVolumeClaim"],
  ["apps", "deployments", "Deployment"], ["apps", "statefulsets", "StatefulSet"], ["apps", "daemonsets", "DaemonSet"], ["apps", "replicasets", "ReplicaSet"],
  ["batch", "jobs", "Job"], ["batch", "cronjobs", "CronJob"], ["networking.k8s.io", "ingresses", "Ingress"], ["autoscaling", "horizontalpodautoscalers", "HorizontalPodAutoscaler"],
].map(([group, resource, kind]) => ({ group, version: "v1", resource, kind, namespaced: true, access: "allowed", columns: [], count: 3, truncated: false, listedAt: new Date().toISOString() }));
