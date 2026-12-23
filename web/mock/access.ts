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
  units: [{ id: "top", parent: "", name: "전체", can: ["user.create", "grant.create", "grant.revoke", "user.disable", "user.invite", "group.member.add", "role.manage"] }],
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
    { id: "g6", group: "devs", permission: "resource.view", scope: s("*", "*", "*"), delegable: false, cluster: "applied", assignment: "as1" },
    { id: "g7", group: "devs", permission: "pod.logs", scope: s("*", "", "pods"), delegable: false, cluster: "applied", assignment: "as1" },
  ],
  roles: [
    { id: "r1", unit: "top", name: "보기 전용", description: "Secret 을 뺀 모든 종류를 봅니다", statements: [{ actions: ["resource.view", "resource.events", "pod.logs"], resources: [s("*", "*", "*")], delegable: false }], placeholder: false, assigned: 1, canManage: true },
    { id: "r2", unit: "top", name: "shop 운영", description: "", statements: [{ actions: ["resource.view", "workload.restart", "workload.scale", "pod.exec"], resources: [s("shop", "apps", "deployments")], delegable: false }], placeholder: false, assigned: 0, canManage: true },
    { id: "r3", unit: "top", name: "개발자", description: "할당할 때 정한 네임스페이스의 워크로드", statements: [{ actions: ["resource.view", "resource.yaml.view", "pod.logs", "workload.restart"], resources: [s("{namespace}", "apps", "deployments")], delegable: false }], placeholder: true, assigned: 0, canManage: true },
  ],
  assignments: [{ id: "as1", role: "r1", group: "devs", namespaces: [] }],
};
export const ACCESS_BINDER = { triedAt: new Date().toISOString(), okAt: new Date().toISOString(), stopped: false, problem: "", unrevoked: 0, applied: 12, failed: 0 };
export const CATALOG_KINDS = [
  ["", "pods", "Pod"], ["", "services", "Service"], ["", "configmaps", "ConfigMap"], ["", "secrets", "Secret"], ["", "persistentvolumeclaims", "PersistentVolumeClaim"],
  ["apps", "deployments", "Deployment"], ["apps", "statefulsets", "StatefulSet"], ["apps", "daemonsets", "DaemonSet"], ["apps", "replicasets", "ReplicaSet"],
  ["batch", "jobs", "Job"], ["batch", "cronjobs", "CronJob"], ["networking.k8s.io", "ingresses", "Ingress"], ["autoscaling", "horizontalpodautoscalers", "HorizontalPodAutoscaler"],
].map(([group, resource, kind]) => ({ group, version: "v1", resource, kind, namespaced: true, access: "allowed", columns: [], count: 3, truncated: false, listedAt: new Date().toISOString() }));

const crdKind = (group: string, resource: string, kind: string, count: number, columns: string[] = [], namespaced = true) => ({ group, version: "v1", resource, kind, namespaced, access: "allowed", columns, count, truncated: false, listedAt: new Date().toISOString() });
/** 애드온이 더한 종류. 끝의 값은 CRD 를 설치한 것(없으면 모르는 것) */
export const ADDON_KINDS: Array<[ReturnType<typeof crdKind>, string]> = [
  [crdKind("cert-manager.io", "certificates", "Certificate", 6, ["Ready"]), "argo:cert-manager"],
  [crdKind("cert-manager.io", "clusterissuers", "ClusterIssuer", 1, ["Ready"], false), "argo:cert-manager"],
  [crdKind("cert-manager.io", "issuers", "Issuer", 0), "argo:cert-manager"],
  [crdKind("acme.cert-manager.io", "challenges", "Challenge", 0), "argo:cert-manager"],
  [crdKind("monitoring.coreos.com", "servicemonitors", "ServiceMonitor", 14), "argo:kube-prometheus-stack"],
  [crdKind("monitoring.coreos.com", "prometheusrules", "PrometheusRule", 9), "argo:kube-prometheus-stack"],
  [crdKind("monitoring.coreos.com", "alertmanagers", "Alertmanager", 1, ["Ready", "Replicas"]), "argo:kube-prometheus-stack"],
  [crdKind("monitoring.coreos.com", "probes", "Probe", 0), "argo:kube-prometheus-stack"],
  [crdKind("argoproj.io", "applications", "Application", 8, ["Sync Status", "Health Status"]), "helm:argocd/argo-cd"],
  [crdKind("argoproj.io", "applicationsets", "ApplicationSet", 1), "helm:argocd/argo-cd"],
  [crdKind("cilium.io", "ciliumnetworkpolicies", "CiliumNetworkPolicy", 11, ["Valid"]), ""],
  [crdKind("cilium.io", "ciliumnodes", "CiliumNode", 2, [], false), ""],
  [crdKind("gateway.networking.k8s.io", "gateways", "Gateway", 1, ["Class", "Programmed"]), ""],
  [crdKind("gateway.networking.k8s.io", "httproutes", "HTTPRoute", 5), ""],
];
/** 그 종류의 표에 보일 값. 둘째 인증서는 준비되지 않았다 */
export function addonObjects(group: string, resource: string) {
  const k = ADDON_KINDS.find(([x]) => x.group === group && x.resource === resource)?.[0];
  if (!k) return [];
  const names: Record<string, string[]> = { certificates: ["shop-tls", "payments-tls", "grafana-tls", "argocd-tls", "search-tls", "platform-tls"], applications: ["shop", "payments", "search", "ml", "batch", "platform", "cert-manager", "kube-prometheus-stack"] };
  const value = (c: string, i: number) => (resource === "certificates" && i === 1 ? "False" : ({ "Sync Status": "Synced", "Health Status": "Healthy", Replicas: "2", Class: "cilium" }[c] ?? "True"));
  return Array.from({ length: k.count }, (_, i) => ({
    group, resource, namespace: k.namespaced ? (["shop", "payments", "monitoring", "argocd", "search", "platform"][i % 6] ?? "shop") : "", name: names[resource]?.[i] ?? `${k.kind.toLowerCase()}-${i + 1}`,
    uid: `${resource}-${i}`, createdAt: new Date(Date.now() - (i + 2) * 86_400_000).toISOString(), cells: Object.fromEntries(k.columns.map((c) => [c, value(c, i)])),
  }));
}

/** 권한 요청: 결정할 것 둘, 지난 것 하나 */
export function accessRequests() {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  return {
    ttlHours: 24,
    items: [
      { id: "q1", user: "dev", userName: "dev", permission: "pod.exec", scope: s("shop", "", "pods"), minutes: 60, reason: "cart 캐시 크기 확인 (장애 #12)", status: "pending", createdAt: ago(3), canDecide: true },
      { id: "q2", user: "guest", userName: "guest", permission: "secret.values.view", scope: { ...s("data", "", "secrets", "pg"), key: "url" }, minutes: 15, reason: "pg 연결 문자열 확인", status: "pending", createdAt: ago(20), canDecide: true },
      { id: "q3", user: "dev", userName: "dev", permission: "workload.restart", scope: s("demo", "apps", "deployments", "web"), minutes: 120, reason: "배포 뒤 재시작", status: "approved", createdAt: ago(1500), decidedBy: "admin", decidedAt: ago(1490), canDecide: false },
    ],
  };
}

