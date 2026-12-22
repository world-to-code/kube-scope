import type { CatalogKind, Kind } from "../api/types";
import { LENSES, lensKind, lensRecord } from "./lens";
import { formatMemory, groupOfKind, type Cell } from "./resourceTable";

/** 용도별 묶음. 순서가 곧 화면 순서다. */
export const CATEGORIES = [
  { key: "workload", label: "워크로드", hint: "앱을 실행하고 늘리고 지키는 것" },
  { key: "network", label: "네트워크", hint: "서비스, 들어오는 경로, 주소" },
  { key: "storage", label: "저장소", hint: "볼륨, 스냅샷, 볼륨 백업" },
  { key: "config", label: "설정과 인증서", hint: "ConfigMap, 인증서, Secret 연동" },
  { key: "security", label: "보안과 정책", hint: "통신·실행 정책, 정책 검사 결과, 권한" },
  { key: "delivery", label: "배포와 워크플로", hint: "Argo CD, Argo Workflows" },
  { key: "data", label: "데이터", hint: "PostgreSQL, Kafka, MinIO, Elastic" },
  { key: "ml", label: "머신러닝", hint: "모델 서빙" },
  { key: "monitoring", label: "모니터링", hint: "수집 대상, 경보 규칙, 이벤트" },
  { key: "cluster", label: "클러스터와 확장 API", hint: "Node, Namespace, CRD, 웹훅" },
  { key: "etc", label: "그 밖", hint: "분류하지 못한 확장 리소스" },
] as const;
export type CategoryKey = (typeof CATEGORIES)[number]["key"];

/** 그룹 안에서 따로 분류하는 리소스: "그룹/리소스" */
const BY_RESOURCE: Record<string, CategoryKey> = {
  "/pods": "workload",
  "/podtemplates": "workload",
  "/replicationcontrollers": "workload",
  "/services": "network",
  "/endpoints": "network",
  "/persistentvolumes": "storage",
  "/persistentvolumeclaims": "storage",
  "/configmaps": "config",
  "/secrets": "config",
  "/serviceaccounts": "security",
  "/events": "monitoring",
  "networking.k8s.io/networkpolicies": "security",
  "cilium.io/ciliumnetworkpolicies": "security",
  "cilium.io/ciliumclusterwidenetworkpolicies": "security",
  "policy.networking.k8s.io/adminnetworkpolicies": "security",
  "policy.networking.k8s.io/baselineadminnetworkpolicies": "security",
  "crd.projectcalico.org/networkpolicies": "security",
  "crd.projectcalico.org/globalnetworkpolicies": "security",
  "crd.projectcalico.org/tiers": "security",
  "crd.antrea.io/clusternetworkpolicies": "security",
  "crd.antrea.io/networkpolicies": "security",
  "crd.antrea.io/tiers": "security",
  "cilium.io/ciliumidentities": "security",
  "cilium.io/tracingpolicies": "security",
  "cilium.io/tracingpoliciesnamespaced": "security",
  "admissionregistration.k8s.io/validatingadmissionpolicies": "security",
  "admissionregistration.k8s.io/validatingadmissionpolicybindings": "security",
  "gateway.envoyproxy.io/securitypolicies": "security",
};

/** API 그룹의 분류. 이름이 같거나 ".이름" 으로 끝나면 맞는다. */
const BY_GROUP: ReadonlyArray<readonly [string, CategoryKey]> = [
  ["apps", "workload"],
  ["batch", "workload"],
  ["autoscaling", "workload"],
  ["policy", "workload"],
  ["networking.k8s.io", "network"],
  ["discovery.k8s.io", "network"],
  ["gateway.networking.x-k8s.io", "network"],
  ["gateway.envoyproxy.io", "network"],
  ["cilium.io", "network"],
  ["storage.k8s.io", "storage"],
  ["longhorn.io", "storage"],
  ["cert-manager.io", "config"],
  ["external-secrets.io", "config"],
  ["kyverno.io", "security"],
  ["wgpolicyk8s.io", "security"],
  ["rbac.authorization.k8s.io", "security"],
  ["certificates.k8s.io", "security"],
  ["sts.min.io", "security"],
  ["argoproj.io", "delivery"],
  ["postgresql.cnpg.io", "data"],
  ["strimzi.io", "data"],
  ["min.io", "data"],
  ["k8s.elastic.co", "data"],
  ["kserve.io", "ml"],
  ["monitoring.coreos.com", "monitoring"],
  ["monitoring.grafana.com", "monitoring"],
  ["metrics.k8s.io", "monitoring"],
  ["events.k8s.io", "monitoring"],
  ["scheduling.k8s.io", "cluster"],
  ["coordination.k8s.io", "cluster"],
  ["node.k8s.io", "cluster"],
  ["resource.k8s.io", "cluster"],
  ["apiextensions.k8s.io", "cluster"],
  ["apiregistration.k8s.io", "cluster"],
  ["admissionregistration.k8s.io", "cluster"],
  ["flowcontrol.apiserver.k8s.io", "cluster"],
];

type KindRef = Pick<CatalogKind, "group" | "resource">;
export const kindKey = (k: KindRef): string => `${k.group}/${k.resource}`;

export function categoryOf(k: KindRef): CategoryKey {
  const exact = BY_RESOURCE[kindKey(k)];
  if (exact) return exact;
  if (k.group === "") return "cluster";
  return BY_GROUP.find(([g]) => k.group === g || k.group.endsWith(`.${g}`))?.[1] ?? "etc";
}

/** 자세히 수집하는 종류의 API 그룹. 이름이 같은 다른 그룹의 종류(예: 다른 제품의 Cluster)와 헷갈리지 않게 함께 본다. */
const DETAILED: Record<Exclude<Kind, "Endpoints">, string> = {
  Pod: "", Service: "", ConfigMap: "", PersistentVolumeClaim: "", PersistentVolume: "", Node: "", Namespace: "", ServiceAccount: "", ResourceQuota: "", LimitRange: "",
  Deployment: "apps", ReplicaSet: "apps", StatefulSet: "apps", DaemonSet: "apps",
  Job: "batch", CronJob: "batch", EndpointSlice: "discovery.k8s.io", Ingress: "networking.k8s.io", IngressClass: "networking.k8s.io",
  HorizontalPodAutoscaler: "autoscaling", PodDisruptionBudget: "policy", PriorityClass: "scheduling.k8s.io",
  StorageClass: "storage.k8s.io", VolumeAttachment: "storage.k8s.io",
  Gateway: "gateway.networking.k8s.io", HTTPRoute: "gateway.networking.k8s.io", GRPCRoute: "gateway.networking.k8s.io", GatewayClass: "gateway.networking.k8s.io",
  Application: "argoproj.io", Workflow: "argoproj.io", Cluster: "postgresql.cnpg.io", InferenceService: "serving.kserve.io", Certificate: "cert-manager.io",
  ...lensRecord((l) => l.group),
};

/** 상세 화면이 있는 종류면 그 종류와 메뉴 묶음. */
export function detailedKind(k: Pick<CatalogKind, "group" | "kind">): { kind: Kind; section: string } | null {
  // 렌즈는 저장 이름이 다를 수 있다 (Istio Gateway → Gateway.networking.istio.io)
  const lens = LENSES.find((l) => l.kind === k.kind && l.group === k.group);
  if (lens) {
    const section = groupOfKind(lensKind(lens));
    return section ? { kind: lensKind(lens), section: section.key } : null;
  }
  for (const [kind, group] of Object.entries(DETAILED) as Array<[Kind, string]>) {
    const section = kind === k.kind && group === k.group ? groupOfKind(kind) : null;
    if (section) return { kind, section: section.key };
  }
  return null;
}

export interface CategoryGroup {
  key: CategoryKey;
  label: string;
  hint: string;
  kinds: CatalogKind[];
  /** 읽을 수 있는 종류의 리소스 수 */
  objects: number;
}

/**
 * 용도별로 묶는다. 리소스가 없는 종류는 빼되(showEmpty 로 켠다) 개수를 모르는 종류는 남긴다.
 * 묶음 안에서는 API 그룹끼리 모으고 이름 순서로 놓는다.
 */
export function groupKinds(kinds: readonly CatalogKind[], opts: { q: string; showEmpty: boolean }): CategoryGroup[] {
  const q = opts.q.trim().toLowerCase();
  return CATEGORIES.map((c) => {
    const mine = kinds
      .filter((k) => categoryOf(k) === c.key)
      .filter((k) => (q === "" ? opts.showEmpty || k.count !== 0 : `${k.kind} ${k.resource}.${k.group}`.toLowerCase().includes(q)))
      .sort((a, b) => a.group.localeCompare(b.group) || a.kind.localeCompare(b.kind));
    return { key: c.key, label: c.label, hint: c.hint, kinds: mine, objects: mine.reduce((n, k) => n + (k.count ?? 0), 0) };
  }).filter((c) => c.kinds.length > 0);
}

const GOOD = /^(healthy|ready|running|active|bound|succeeded|deployed|synced|completed|attached|available)$/i;
const BAD = /^(degraded|faulted|error|failed|unhealthy|outofsync|missing|lost|crashloopbackoff)$/i;
/** True 면 좋고 False 면 나쁜 열. Suspended, Paused 같은 열은 어느 쪽도 나쁘지 않다. */
const TRUE_IS_GOOD = /^(ready|available|healthy|accepted|programmed|reconciled|valid|established)$/i;

/** 표의 값과 강조. 종류마다 뜻이 달라 문제로 세지는 않고, 눈에 띄게만 한다. */
export function browseCell(column: string, value: string | undefined): Pick<Cell, "text"> & { tone?: "good" | "warn" } {
  if (!value) return { text: "—" };
  // Longhorn 처럼 단위 없이 바이트로 주는 크기
  if (/^(size|capacity)$/i.test(column) && /^\d{4,}$/.test(value)) return { text: formatMemory(value) };
  const flag = TRUE_IS_GOOD.test(column);
  if (GOOD.test(value) || (flag && value.toLowerCase() === "true")) return { text: value, tone: "good" };
  if (BAD.test(value) || (flag && value.toLowerCase() === "false")) return { text: value, tone: "warn" };
  return { text: value };
}

export const ACCESS_TEXT: Record<CatalogKind["access"], string> = {
  allowed: "",
  forbidden: "이 종류를 볼 권한이 없습니다.",
  denied: "에이전트에 이 종류를 읽을 권한이 없습니다.",
  excluded: "권한 정보가 드러날 수 있거나, 계속 바뀌는 종류라서 일부러 읽지 않습니다.",
};

export const groupName = (group: string) => group || "기본 API";
