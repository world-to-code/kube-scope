/** 권한 화면을 목 서버에서 볼 수 있게 하는 고정 값. 최고 관리자로 보고, 사용자 dev 하나가 몇 가지 권한을 받았다. */
const perm = (id: string, label: string, patch: Record<string, unknown> = {}) => ({ id, label, management: false, keyed: false, ready: true, resources: [] as string[], implies: [] as string[], ...patch });
/** 서버의 권한 목록(access.Catalog)과 같다 */
export const CATALOG = [
  perm("audit.questions.view", "챗봇 질문 내용 보기", { help: "챗봇에게 물은 글과 답, 비용, 쓴 도구", management: true, use: true, top: true }),
  perm("audit.view", "감사 기록 보기", { help: "로그인, 조회, 변경, 터미널 명령 기록", management: true, use: true }),
  perm("channel.act", "챗봇 조치 승인", { help: "챗봇 글의 재시작·롤백·증설 버튼 누르기", management: true, change: true, use: true, channel: true, alerts: true, implies: ["channel.view"] }),
  perm("channel.ask", "챗봇에게 묻기", { help: "채널에서 질문하기. 답은 묻는 사람의 권한 안에서만 나옵니다", management: true, use: true, channel: true, alerts: true, implies: ["channel.view"] }),
  perm("channel.edit", "채널 이름·받는 조건 바꾸기", { help: "이름, 설명, 채널로 보낼 알림의 조건", management: true, use: true, channel: true, implies: ["channel.view"] }),
  perm("channel.hook", "채널 받는 토큰 관리", { help: "외부에서 이 채널로 글을 보내는 토큰 만들기·지우기", management: true, use: true, channel: true, implies: ["channel.view"] }),
  perm("channel.manage", "채널 만들기·지우기", { help: "새 채널 만들기, 채널과 기록 지우기", management: true, use: true, channel: true, implies: ["channel.edit","channel.hook"] }),
  perm("channel.view", "채널 글 보기", { help: "채널에 온 알림과 챗봇 글, 대화", management: true, use: true, channel: true, alerts: true }),
  perm("configmap.keys.view", "ConfigMap 키 이름 보기", { help: "값은 빼고 키 이름만", keyed: true, resources: ["/configmaps"], implies: ["resource.view"] }),
  perm("configmap.values.edit", "ConfigMap 값 수정", { help: "키의 값 고치기", keyed: true, change: true, resources: ["/configmaps"], implies: ["configmap.values.view"] }),
  perm("configmap.values.view", "ConfigMap 값 보기", { help: "키에 든 값", keyed: true, resources: ["/configmaps"], implies: ["configmap.keys.view"] }),
  perm("grant.create", "권한 주기", { help: "자기가 나눠 줄 수 있는 권한을 다른 사람에게 주기", management: true, implies: ["grant.view"] }),
  perm("grant.revoke", "권한 거두기", { help: "자기에게서 나온 권한 거두기", management: true, implies: ["grant.view"] }),
  perm("grant.view", "준 권한 보기", { help: "누가 어떤 권한을 받았는지", management: true }),
  perm("group.create", "그룹 만들기", { help: "이 영역에 새 그룹 만들기", management: true, implies: ["group.view"] }),
  perm("group.delete", "그룹 삭제", { help: "그룹과 받은 권한 지우기", management: true, implies: ["group.view"] }),
  perm("group.member.add", "그룹에 사용자 추가", { help: "그룹에 사용자 넣기. 그룹의 권한을 함께 받습니다", management: true, implies: ["group.view","user.view"] }),
  perm("group.member.remove", "그룹에서 사용자 빼기", { help: "그룹에서 사용자 빼기", management: true, implies: ["group.view","user.view"] }),
  perm("group.update", "그룹 이름 바꾸기", { help: "그룹 이름 바꾸기", management: true, implies: ["group.view"] }),
  perm("group.view", "그룹 보기", { help: "그룹과 구성원", management: true }),
  perm("node.cordon", "노드 배치 멈춤·재개 (cordon)", { help: "새 Pod 가 뜨지 않게 막고 다시 열기", change: true, resources: ["/nodes"], implies: ["resource.view"] }),
  perm("node.drain", "노드 비우기 (drain)", { help: "노드의 Pod 를 다른 노드로 옮기기", change: true, resources: ["/nodes"], implies: ["node.cordon"] }),
  perm("node.logs", "노드 로그 보기 (kubelet, 런타임)", { help: "kubelet 과 컨테이너 런타임의 로그", change: true, resources: ["/nodes"], implies: ["resource.view"] }),
  perm("node.shell", "긴급 노드 셸 (root)", { help: "노드의 root 셸. 요청하고 다른 사람이 승인해야 열립니다", change: true, requestOnly: true, maxMinutes: 30, resources: ["/nodes"], implies: ["resource.view"] }),
  perm("pod.exec", "터미널 접속(exec)", { help: "컨테이너 안에서 셸 열기. 친 명령은 감사 기록에 남습니다", change: true, resources: ["/pods"], implies: ["resource.view"] }),
  perm("pod.logs", "로그 보기", { help: "컨테이너 로그를 실시간으로, 재시작 전 것까지", resources: ["/pods"], implies: ["resource.view"] }),
  perm("pod.metrics", "사용량 보기", { help: "CPU, 메모리 사용량 그래프", resources: ["/pods"], implies: ["resource.view"] }),
  perm("resource.create", "만들기", { help: "YAML 로 새 리소스 만들기", change: true }),
  perm("resource.delete", "삭제", { help: "리소스 지우기. Pod 를 지우면 워크로드가 새로 만듭니다", change: true, implies: ["resource.view"] }),
  perm("resource.events", "이벤트 보기", { help: "스케줄 실패, 이미지 받기 오류 같은 쿠버네티스 이벤트", implies: ["resource.view"] }),
  perm("resource.history", "변경 이력 보기", { help: "언제 무엇이 바뀌었는지, 바뀌기 전과 뒤", implies: ["resource.view"] }),
  perm("resource.patch", "YAML 수정", { help: "이미지, 환경 변수, 리소스 요청량 등 YAML 고치기", change: true, implies: ["resource.yaml.view"] }),
  perm("resource.view", "리소스 보기", { help: "목록, 상태, 관계 그래프" }),
  perm("resource.yaml.view", "YAML 보기", { help: "지금 클러스터에 있는 YAML 원문", implies: ["resource.view"] }),
  perm("role.manage", "역할 만들기·고치기·지우기", { help: "자주 쓰는 권한 묶음 만들기·고치기·지우기", management: true, implies: ["role.view"] }),
  perm("role.view", "역할 보기", { help: "만들어 둔 역할과 담긴 권한", management: true }),
  perm("secret.values.view", "Secret 값 보기", { help: "키 하나씩 열어 보기. 열 때마다 감사 기록에 남습니다", keyed: true, explicit: true, resources: ["/secrets"], implies: ["secret.view"] }),
  perm("secret.view", "Secret 목록 보기", { help: "이름, 종류, 키 개수. 값은 보이지 않습니다", explicit: true, resources: ["/secrets"] }),
  perm("setting.clusters", "클러스터 등록·해제", { help: "다른 클러스터를 붙이는 키 만들기, 연결 끊기", management: true, use: true, top: true }),
  perm("setting.cost", "비용 단가 설정", { help: "CPU, 메모리, 스토리지 단가 바꾸기", management: true, use: true, top: true }),
  perm("setting.github", "GitHub 연결 설정", { help: "GitHub App 연결과 해제", management: true, use: true, top: true }),
  perm("siem.alert.manage", "보안 경보 처리", { help: "경보를 확인함·닫음으로 바꾸고 메모 남기기", management: true, use: true, top: true, implies: ["siem.alert.view"] }),
  perm("siem.alert.view", "보안 경보 보기", { help: "경보 목록과 관련 이벤트", management: true, use: true, top: true }),
  perm("siem.event.view", "보안 이벤트 검색", { help: "로그인, 감사, 런타임 이벤트 검색", management: true, use: true, top: true }),
  perm("siem.rule.manage", "탐지 규칙 관리", { help: "탐지 규칙 만들기·켜고 끄기, 채널로 알릴 심각도 정하기", management: true, use: true, top: true, implies: ["siem.alert.view","siem.event.view"] }),
  perm("terminal.kubectl", "kubectl 터미널", { help: "브라우저에서 kubectl 쓰기. 명령마다 해당 권한도 있어야 합니다", change: true, resources: ["/namespaces"] }),
  perm("unit.create", "하위 영역 만들기", { help: "이 영역 아래에 새 영역 만들기", management: true, implies: ["unit.view"] }),
  perm("unit.delete", "영역 삭제", { help: "빈 영역 지우기", management: true, implies: ["unit.view"] }),
  perm("unit.update", "영역 이름 바꾸기", { help: "영역 이름 바꾸기", management: true, implies: ["unit.view"] }),
  perm("unit.view", "관리 영역 보기", { help: "영역 이름과 구조", management: true }),
  perm("user.create", "사용자 만들기", { help: "이 영역에 새 사용자 만들기", management: true, implies: ["user.view"] }),
  perm("user.delete", "사용자 삭제", { help: "사용자와 받은 권한 지우기", management: true, implies: ["user.view"] }),
  perm("user.disable", "사용자 사용 중지·재개", { help: "로그인을 막거나 다시 열기, 세션 끝내기", management: true, implies: ["user.view"] }),
  perm("user.invite", "로그인 계정 연결·해제", { help: "초대 링크 만들기, 로그인 계정 연결 끊기", management: true, implies: ["user.view"] }),
  perm("user.update", "사용자 이름 바꾸기", { help: "표시 이름 바꾸기", management: true, implies: ["user.view"] }),
  perm("user.view", "사용자 보기", { help: "이름, 소속, 로그인 연결 상태", management: true }),
  perm("workload.restart", "재시작", { help: "Pod 를 차례로 새로 띄우기 (rollout restart)", change: true, resources: ["apps/deployments","apps/statefulsets","apps/daemonsets"], implies: ["resource.view"] }),
  perm("workload.scale", "크기 조정", { help: "레플리카 수 바꾸기", change: true, resources: ["apps/deployments","apps/statefulsets"], implies: ["resource.view"] }),
];
const s = (namespace: string, group: string, resource: string, name = "*") => ({ namespace, group, resource, name });
export const ACCESS_ME = { id: "root", name: "admin", root: true, grants: [], catalog: CATALOG, live: true, features: CATALOG.filter((p) => "top" in p || p.id === "audit.view").map((p) => p.id) };
export const ACCESS_DIR = {
  units: [{ id: "top", parent: "", top: true, name: "전체", can: ["user.create", "grant.create", "grant.revoke", "user.disable", "user.invite", "group.member.add", "role.manage"] }, { id: "shop", parent: "top", name: "쇼핑 팀", can: ["user.create", "grant.create", "grant.revoke"] }],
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
    { id: "g8", user: "dev", permission: "channel.view", scope: { ...s("shop", "", "", ""), channel: "demo", severity: "critical" }, channelName: "shop 알림", delegable: false },
    { id: "g9", user: "dev", permission: "audit.view", scope: { ...s("", "", "", ""), unit: "shop" }, delegable: false },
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


/** 이름으로 고르는 목록: 그래프에 있는 것을 종류, 네임스페이스, 이름으로 거른다 */
export function graphObjects(nodes: ReadonlyArray<{ uid: string; kind: string; namespace: string; name: string }>, group: string | null, resource: string | null, q: string) {
  return nodes.flatMap((n) => {
    const k = CATALOG_KINDS.find((v) => v.kind === n.kind);
    if (!k || (resource !== null && (k.group !== (group ?? "") || k.resource !== resource)) || !n.name.includes(q)) return [];
    return [{ group: k.group, resource: k.resource, namespace: n.namespace, name: n.name, uid: n.uid, createdAt: null, cells: {} }];
  }).sort((a, b) => a.name.localeCompare(b.name) || a.namespace.localeCompare(b.namespace)).slice(0, 100);
}
