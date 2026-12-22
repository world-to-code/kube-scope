import type { Kind } from "../api/types";
import { LENS_KINDS, lensLabel, lensRecord, lensShort } from "./lens";

/** 화면에서 종류를 늘어놓는 순서 (워크로드 → 네트워크 → 설정/저장소 → 노드). */
export const KIND_ORDER: readonly Kind[] = [
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "ReplicaSet",
  "Pod",
  "Job",
  "CronJob",
  "Workflow",
  "Cluster",
  "InferenceService",
  "HorizontalPodAutoscaler",
  "PodDisruptionBudget",
  "Gateway",
  "HTTPRoute",
  "GRPCRoute",
  "Service",
  "Ingress",
  "Certificate",
  "Endpoints",
  "EndpointSlice",
  "ConfigMap",
  "ServiceAccount",
  "PersistentVolumeClaim",
  "PersistentVolume",
  "Node",
  "Namespace",
  "Application",
  "ResourceQuota",
  "LimitRange",
  "PriorityClass",
  "StorageClass",
  "VolumeAttachment",
  "IngressClass",
  "GatewayClass",
  // 생태계 프로젝트의 종류 (역할 순)
  ...LENS_KINDS,
];

const KIND_RANK = new Map<string, number>(KIND_ORDER.map((k, i) => [k, i]));

export const KIND_SHORT: Record<Kind, string> = {
  Pod: "Pod",
  Deployment: "Deploy",
  ReplicaSet: "RS",
  StatefulSet: "STS",
  DaemonSet: "DS",
  Job: "Job",
  CronJob: "CJ",
  Service: "Svc",
  Endpoints: "EP",
  EndpointSlice: "EPS",
  Ingress: "Ing",
  ConfigMap: "CM",
  PersistentVolumeClaim: "PVC",
  PersistentVolume: "PV",
  Node: "Node",
  Application: "App",
  HorizontalPodAutoscaler: "HPA",
  Gateway: "GW",
  HTTPRoute: "Route",
  Namespace: "NS",
  ServiceAccount: "SA",
  PodDisruptionBudget: "PDB",
  ResourceQuota: "Quota",
  LimitRange: "Limit",
  PriorityClass: "PC",
  StorageClass: "SC",
  VolumeAttachment: "VA",
  IngressClass: "IngC",
  GatewayClass: "GWC",
  GRPCRoute: "gRPC",
  Cluster: "PG",
  InferenceService: "ISVC",
  Certificate: "Cert",
  Workflow: "WF",
  ...lensRecord(lensShort),
};

/** 화면에 쓰는 종류 이름. CNPG 의 Cluster 는 쿠버네티스 클러스터로 읽히기 쉬워 풀어 쓴다. */
export function kindLabel(kind: string): string {
  return kind === "Cluster" ? "PostgreSQL Cluster" : (lensLabel(kind) ?? kind);
}

export function kindRank(kind: string): number {
  return KIND_RANK.get(kind) ?? KIND_ORDER.length;
}

export function isKind(v: string): v is Kind {
  return KIND_RANK.has(v);
}

export const CLUSTER_NAMESPACE_PARAM = "_cluster";

/** 표시용 네임스페이스 이름. 빈 문자열은 네임스페이스에 속하지 않는 리소스(Node, PV)다. */
export function namespaceLabel(ns: string): string {
  return ns === "" || ns === CLUSTER_NAMESPACE_PARAM ? "클러스터 공통" : ns;
}

/**
 * 그래프가 읽을 네임스페이스. 클러스터 공통 리소스와 이어진 것(Node 위의 Pod, PV 를 쓰는 PVC)은 다른 네임스페이스에 있으므로,
 * 그런 리소스를 집중해서 볼 때는 전체를 읽는다.
 */
export function graphNamespace(namespace: string | null, focus: string | null, focusKind?: string): string | null {
  // Gateway 는 다른 네임스페이스의 HTTPRoute 를 거쳐 또 다른 네임스페이스의 Service 로 보낸다.
  // 고른 네임스페이스만 읽으면 HTTPRoute 까지만 오므로, Gateway 에 집중할 때는 전체를 읽는다.
  if (focus !== null && focusKind === "Gateway") return null;
  return focus !== null && namespace === CLUSTER_NAMESPACE_PARAM ? null : namespace;
}

/** API 질의용 네임스페이스 값. */
export function namespaceParam(ns: string): string {
  return ns === "" ? CLUSTER_NAMESPACE_PARAM : ns;
}
