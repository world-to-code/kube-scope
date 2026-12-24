/** 새 리소스 수정안 (만들기 화면의 "수정안으로 만들기"). 받는 종류와 크기는 서버(fix_request.go)·챗봇(newfile.py)과 같다. */

/** 새 리소스 수정안이 받는 종류 (서버·챗봇과 같다). 생겼는지 kube-state-metrics 로 확인할 수 있는 것만, Secret 은 빼고 */
export const FIX_CREATE_KINDS: ReadonlySet<string> = new Set([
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
/** 인계서가 8KB 버튼 값에 들어가도록 (서버와 같다) */
export const FIX_MANIFEST_MAX = 5000;

/** 수정안으로 보낼 수 없으면 까닭, 보낼 수 있으면 null */
export function createFixBlock(kind: string, text: string): string | null {
  if (!FIX_CREATE_KINDS.has(kind)) return `${kind} 은(는) 수정안으로 만들 수 없습니다. 생겼는지 확인할 지표가 없습니다.`;
  if (new Blob([text]).size > FIX_MANIFEST_MAX) return `YAML 이 ${FIX_MANIFEST_MAX.toLocaleString()}바이트를 넘어 수정안으로 보낼 수 없습니다.`;
  return null;
}
