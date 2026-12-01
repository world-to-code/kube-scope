import type { WorkloadChange } from "../api/types";

/** 작업마다 쓸 수 있는 종류. 서버의 권한 목록(access.Catalog)과 같고, 다르면 서버가 거부한다. */
export const CHANGE_KINDS: Record<WorkloadChange["action"], ReadonlySet<string>> = {
  restart: new Set(["Deployment", "StatefulSet", "DaemonSet"]),
  scale: new Set(["Deployment", "StatefulSet"]),
};

export const canChange = (kind: string) => CHANGE_KINDS.restart.has(kind);

/** 지울 수 있는 종류. 서버와 정책의 목록과 같다 (서버의 시험이 확인한다). PVC 는 데이터가 사라질 수 있어 뺐다. */
export const DELETE_KINDS: ReadonlySet<string> = new Set([
  "Pod",
  "Service",
  "Deployment",
  "ReplicaSet",
  "StatefulSet",
  "DaemonSet",
  "Job",
  "CronJob",
  "NetworkPolicy",
  "PodDisruptionBudget",
]);

/** YAML 로 고칠 수 있는 종류. 서버와 정책의 목록과 같다 (서버의 시험이 확인한다). */
export const EDIT_KINDS: ReadonlySet<string> = new Set(["Deployment", "StatefulSet", "DaemonSet", "CronJob", "Service", "NetworkPolicy", "PodDisruptionBudget"]);

/** 만들 수 있는 종류. 서버와 정책의 목록과 같다 (서버의 시험이 확인한다). */
export const CREATE_KINDS = ["Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob", "Pod", "Service", "NetworkPolicy", "PodDisruptionBudget"] as const;
