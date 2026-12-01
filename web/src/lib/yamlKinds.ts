/** YAML 로 볼 수 있는 종류. 서버의 목록(internal/backend/live/objects.go)과 같아야 하고, 서버의 시험이 확인한다. */
export const YAML_KINDS: ReadonlySet<string> = new Set([
  "Pod",
  "Service",
  "PersistentVolumeClaim",
  "Deployment",
  "ReplicaSet",
  "StatefulSet",
  "DaemonSet",
  "Job",
  "CronJob",
  "NetworkPolicy",
  "PodDisruptionBudget",
]);
