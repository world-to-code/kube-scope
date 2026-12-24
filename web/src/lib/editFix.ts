import type { EditResult, FixRequestBody, ResourceRef } from "../api/types";

/** 수정안으로 고칠 수 있는 종류. 서버(createKinds)와 같다. Secret 은 값이 저장소에 들어가 받지 않는다 */
export const EDIT_FIX_KINDS: ReadonlySet<string> = new Set([
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "Job",
  "CronJob",
  "Service",
  "Ingress",
  "ConfigMap",
  "NetworkPolicy",
  "HorizontalPodAutoscaler",
  "PodDisruptionBudget",
  "PersistentVolumeClaim",
  "ServiceAccount",
]);

const LINE_MAX = 160;
const show = (v: unknown) => (v === undefined ? "(없음)" : typeof v === "string" ? v || "(빈 값)" : JSON.stringify(v));

/** 바뀌는 곳 한 줄: "경로: 전 → 후" */
export function changeLine(c: EditResult["changes"][number]): string {
  const line = `${c.path}: ${show(c.before)} → ${show(c.after)}`;
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line;
}

/** 확인한 YAML 수정을 수정안 요청으로. 받지 않는 종류이거나, 바뀌는 곳이 없거나 다 보이지 않으면 null */
export function editFixBody(target: ResourceRef, result: EditResult): FixRequestBody | null {
  if (!EDIT_FIX_KINDS.has(target.kind) || result.changes.length === 0 || result.more > 0 || result.changes.length > 60) return null;
  return { kind: "edit", target: { kind: target.kind, namespace: target.namespace, name: target.name }, lines: result.changes.map(changeLine) };
}
