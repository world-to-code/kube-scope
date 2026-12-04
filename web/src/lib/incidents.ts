// 장애 화면의 계산: 한 줄 결론, 걸린 시간, 재연 주소. 화면과 떼어 두어 따로 시험한다.
import type { Incident, IncidentWarning } from "../api/types";
import { formatElapsed, replaySearch, canReplay } from "./replay";
import { parseTime } from "./time";

const MIN = 60_000;

// 상태 이유 → 무슨 일이었나
const REASON_TITLE: Record<string, string> = {
  Quarantined: "보안 탐지로 격리됨",
  OOMKilled: "메모리 한도를 넘어 강제 종료됨 (OOMKilled)",
  CrashLoopBackOff: "컨테이너가 시작하자마자 죽기를 반복함 (CrashLoopBackOff)",
  CreateContainerConfigError: "컨테이너 설정 오류 (없는 ConfigMap·Secret 등)",
  InvalidImageName: "이미지 이름이 잘못됨",
  ImagePullBackOff: "이미지를 받지 못함 (ImagePullBackOff)",
  ErrImagePull: "이미지를 받지 못함 (ErrImagePull)",
  FailedScheduling: "배치할 노드가 없음 (FailedScheduling)",
  NodeNotReady: "노드가 준비되지 않음",
  NodeStatusUnknown: "노드가 응답하지 않음",
  PodFailed: "Pod 가 실패로 끝남",
  ProgressDeadlineExceeded: "배포가 제한 시간 안에 끝나지 않음",
  Restarted: "컨테이너가 예기치 않게 재시작됨",
  NoAvailableReplicas: "쓸 수 있는 Pod 이 하나도 없음",
  InsufficientReplicas: "준비된 Pod 수가 모자람",
  ContainersNotReady: "컨테이너가 오래 준비되지 않음 (readiness 실패)",
  Pending: "Pod 가 오래 시작되지 못함",
  Progressing: "배포가 오래 끝나지 않음",
  OutOfSync: "Git 과 다른 상태가 오래 이어짐",
  Degraded: "앱 상태가 나쁨",
};

// 경고 이벤트 → 무슨 일이었나. 상태 이유가 증상일 뿐일 때(오래 준비 안 됨 등) 원인을 더 잘 말한다.
const WARNING_TITLE: Record<string, string> = {
  FailedAttachVolume: "볼륨을 노드에 붙이지 못함 (FailedAttachVolume)",
  FailedMount: "볼륨을 마운트하지 못함 (FailedMount)",
  FailedScheduling: "배치할 노드가 없음 (FailedScheduling)",
  FailedCreatePodSandBox: "Pod 네트워크·샌드박스를 만들지 못함",
  Evicted: "노드 자원이 모자라 쫓겨남 (Evicted)",
  OOMKilling: "노드 메모리가 모자라 프로세스가 종료됨",
  FailedCreate: "Pod 를 만들지 못함 (쿼터·권한·정책 등)",
  Unhealthy: "상태 검사(probe)에 실패함",
  BackOff: "컨테이너가 다시 시작하기를 기다리는 중 (BackOff)",
  ProvisioningFailed: "볼륨을 만들지 못함 (ProvisioningFailed)",
};

// 이 이유들은 원인이 아니라 증상이다. 경고에 원인이 있으면 그것을 앞세운다.
const SYMPTOM = new Set(["ContainersNotReady", "Pending", "NoAvailableReplicas", "InsufficientReplicas", "Progressing", "OutOfSync", "Degraded", "PodFailed", "ProgressDeadlineExceeded"]);
// 경고 가운데 원인으로 앞세울 만한 것, 앞선 것이 먼저
const CAUSE_WARNINGS = ["FailedAttachVolume", "FailedMount", "FailedScheduling", "ProvisioningFailed", "Evicted", "OOMKilling", "FailedCreatePodSandBox", "FailedCreate", "Unhealthy"];

export function reasonTitle(reason: string): string {
  return REASON_TITLE[reason] ?? reason;
}

export function warningTitle(reason: string): string {
  return WARNING_TITLE[reason] ?? reason;
}

/** 원인으로 앞세울 경고. 없으면 null. */
export function causeWarning(it: Pick<Incident, "reasons" | "warnings">): IncidentWarning | null {
  const lead = it.reasons[0]?.reason ?? "";
  if (lead && !SYMPTOM.has(lead)) return null;
  for (const r of CAUSE_WARNINGS) {
    const w = (it.warnings ?? []).find((x) => x.reason === r);
    if (w) return w;
  }
  return null;
}

/** 한 줄 결론: 무엇이 일어났나. */
export function headline(it: Pick<Incident, "reasons" | "warnings" | "oomKills" | "restarts">): string {
  const cause = causeWarning(it);
  if (cause) return warningTitle(cause.reason);
  const lead = it.reasons[0]?.reason;
  if (!lead) return "상태가 나빴음";
  if (lead === "OOMKilled" && it.oomKills > 0) return `메모리 한도를 넘어 강제 종료됨 (OOMKilled ${it.oomKills}회)`;
  return reasonTitle(lead);
}

/** "12:05 ~ 12:31 · 26분" 이 아니라 걸린 시간만: 끝났으면 "26분 동안", 진행 중이면 "47분째". */
export function durationText(it: Pick<Incident, "start" | "end">, now: number): string {
  const start = parseTime(it.start) ?? now;
  if (it.end === null) return `${formatElapsed(Math.max(0, now - start))}째`;
  const end = parseTime(it.end) ?? start;
  if (end - start < 1000) return "순간";
  return `${formatElapsed(end - start)} 동안`;
}

/** 장애를 재연할 구간: 시작 10분 전부터 끝 5분 뒤까지 (진행 중이면 지금까지). 재연은 24시간까지라 길면 끝쪽만. */
export function incidentReplay(it: Pick<Incident, "root" | "start" | "end">, now: number, namespace: string | null): { pathname: string; search: string } | null {
  if (!canReplay(it.root.kind) || !it.root.uid) return null;
  const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
  const start = parseTime(it.start) ?? now;
  const endMs = it.end === null ? null : (parseTime(it.end) ?? start) + 5 * MIN;
  const to = endMs === null || endMs >= now ? null : endMs;
  const from = Math.max(start - 10 * MIN, (to ?? now) - 24 * 60 * MIN + MIN);
  return { pathname: `/replay/${encodeURIComponent(it.root.uid)}`, search: replaySearch({ namespace, from: iso(from), to: to === null ? null : iso(to), t: it.start }) };
}

/** "Pod 2개" 처럼, 이유가 나온 리소스 수를 사람 말로. */
export function resourcesText(n: number): string {
  return n === 1 ? "1개" : `${n}개`;
}
