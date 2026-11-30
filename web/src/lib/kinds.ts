import type { Kind } from "../api/types";

/** 화면에서 종류를 늘어놓는 순서 (워크로드 → 네트워크 → 설정/저장소 → 노드). */
export const KIND_ORDER: readonly Kind[] = [
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "ReplicaSet",
  "Pod",
  "Job",
  "CronJob",
  "Service",
  "Ingress",
  "Endpoints",
  "EndpointSlice",
  "ConfigMap",
  "PersistentVolumeClaim",
  "PersistentVolume",
  "Node",
  "Application",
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
};

/** 종류를 묶는 색 계열. 색만으로 구분하지 않도록 항상 약어 텍스트와 같이 쓴다. */
export type KindFamily = "workload" | "pod" | "network" | "config" | "storage" | "node";

export const KIND_FAMILY: Record<Kind, KindFamily> = {
  Pod: "pod",
  Deployment: "workload",
  ReplicaSet: "workload",
  StatefulSet: "workload",
  DaemonSet: "workload",
  Job: "workload",
  CronJob: "workload",
  Service: "network",
  Endpoints: "network",
  EndpointSlice: "network",
  Ingress: "network",
  ConfigMap: "config",
  PersistentVolumeClaim: "storage",
  PersistentVolume: "storage",
  Node: "node",
  Application: "config",
};

export function kindRank(kind: string): number {
  return KIND_RANK.get(kind) ?? KIND_ORDER.length;
}

export function isKind(v: string): v is Kind {
  return KIND_RANK.has(v);
}

export const CLUSTER_NAMESPACE_PARAM = "_cluster";

/** 표시용 네임스페이스 이름. 빈 문자열은 클러스터 범위. */
export function namespaceLabel(ns: string): string {
  return ns === "" || ns === CLUSTER_NAMESPACE_PARAM ? "클러스터 범위" : ns;
}

/** API 질의용 네임스페이스 값. */
export function namespaceParam(ns: string): string {
  return ns === "" ? CLUSTER_NAMESPACE_PARAM : ns;
}
