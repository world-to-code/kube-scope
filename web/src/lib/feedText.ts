// 변화 기록과 이벤트의 한 줄: 무슨 일이 있었고 어떻게 끝났는지를 말로 적는다.
import type { Change, KubeEvent, ResourceRef, StoryStep } from "../api/types";
import { changeType } from "./moments";
import { explainReason } from "./problems";
import { changedKeysText, describeStep, formatElapsed } from "./replay";
import { STATUS_LABEL, isCompleted, isProblem, statusRank } from "./status";
import { parseTime } from "./time";

const at = (iso: string | null) => parseTime(iso) ?? 0;

// ---- 변화 기록 ----

/** 묶음의 결과. bad = 문제가 남았거나 회복한 기록이 없음 */
export type Outcome = "bad" | "recovered" | "rollout" | "brief" | "other";
export const OUTCOMES: readonly Outcome[] = ["bad", "recovered", "rollout", "brief", "other"];
export const OUTCOME_LABEL: Record<Outcome, string> = { bad: "나빠짐", recovered: "회복", rollout: "배포 과정", brief: "일시적", other: "기타" };

export interface ChangeSummary {
  outcome: Outcome;
  text: string;
  /** 쿠버네티스가 적은 이유. 문장이 이미 그 말이면 없다 */
  code: string;
  /** 표시에 쓸 변화 */
  lead: Change;
}

const stillBad = (c: Change) => c.change !== "Deleted" && !c.transient && isProblem(c.status);
const pods = (cs: readonly Change[]) => new Set(cs.filter((c) => c.resource.kind === "Pod").map((c) => c.resource.uid)).size;
const byUid = (changes: readonly Change[]) => {
  const out = new Map<string, Change[]>();
  for (const c of changes) out.set(c.resource.uid, [...(out.get(c.resource.uid) ?? []), c]);
  return out;
};

/** 여러 리소스가 함께 나빠졌으면 원인에 가까운 것을 고른다: Pod 먼저, 그다음 심한 상태. */
function worst(cs: readonly Change[]): Change | undefined {
  return [...cs].sort((a, b) => Number(b.resource.kind === "Pod") - Number(a.resource.kind === "Pod") || statusRank(a.status) - statusRank(b.status))[0];
}

function reasonOf(c: Change): { text: string; code: string } {
  const text = c.reason ? explainReason(c.reason) : null;
  return text ? { text, code: c.reason } : { text: c.reason || STATUS_LABEL[c.status], code: "" };
}

/** 한 묶음(최신순)의 결과. 묶음 뒤의 일은 모르므로 "지금" 이라고 말하지 않는다. */
export function summarizeChanges(changes: readonly Change[]): ChangeSummary | null {
  const last = changes[0];
  if (!last) return null;
  const latest = [...byUid(changes).values()].map((cs) => cs[0] as Change);
  const open = latest.filter(stillBad);
  const bad = changes.filter((c) => changeType(c) === "bad");
  const recovered = changes.filter((c) => changeType(c) === "recovered");
  const lead = worst(open) ?? worst(bad);

  if (lead && (open.length > 0 || recovered.length === 0)) {
    const { text, code } = reasonOf(lead);
    const same = open.filter((c) => c.resource.kind === lead.resource.kind && c.reason === lead.reason).length;
    return { outcome: "bad", text: `${same > 1 ? `${lead.resource.kind} ${same}개 ` : ""}${text}${open.length === 0 ? ", 뒤에 지워짐" : ""}`, code, lead };
  }
  if (recovered[0]) {
    if (!lead) return { outcome: "recovered", text: `${STATUS_LABEL[recovered[0].prevStatus ?? "unknown"]}에서 ${STATUS_LABEL[recovered[0].status]}으로`, code: "", lead: recovered[0] };
    const { text, code } = reasonOf(lead);
    const from = Math.min(...bad.map((c) => at(c.observedAt)));
    return { outcome: "recovered", text: `${text}, ${formatElapsed(Math.max(0, at(recovered[0].observedAt) - from))} 뒤 회복`, code, lead: recovered[0] };
  }

  const rollout = changes.filter((c) => c.phase === "rollout");
  if (rollout.length > 0) {
    const fresh = new Set(rollout.map((c) => c.resource.uid));
    const now = latest.filter((c) => c.resource.kind === "Pod" && fresh.has(c.resource.uid));
    const done = pods(now.filter((c) => isCompleted(c.status, c.reason)));
    const ready = pods(now.filter((c) => c.status === "healthy")) - done;
    const waiting = pods(now) - done - ready;
    const old = pods(latest.filter((c) => !fresh.has(c.resource.uid) && (c.change === "Deleted" || c.status === "terminating")));
    // 정해진 때 도는 작업은 배포가 아니다
    const kind = (last.root ?? last.resource).kind;
    if (kind === "Job" || kind === "CronJob") return { outcome: "other", text: [ready + waiting > 0 ? `작업 파드 ${ready + waiting}개 실행` : "", done > 0 ? `작업 파드 ${done}개 완료` : ""].filter(Boolean).join(", ") || "작업 실행", code: "", lead: last };
    const parts = [ready > 0 ? `새 파드 ${ready}개 준비됨` : "", waiting > 0 ? `새 파드 ${waiting}개 준비 중` : "", done > 0 ? `파드 ${done}개 완료` : "", old > 0 ? `예전 파드 ${old}개 종료` : ""].filter(Boolean);
    return { outcome: "rollout", text: parts.join(", ") || "배포로 상태가 바뀌는 중", code: "", lead: last };
  }

  const brief = changes.filter((c) => c.transient);
  if (brief.length > 0) {
    const flips = brief.filter((c) => isProblem(c.status));
    const end = isProblem(last.status) ? "준비되지 않음" : "준비됨";
    return { outcome: "brief", text: flips.length > 1 ? `준비 상태가 ${flips.length}번 흔들림, 마지막에는 ${end}` : flips.length === 1 && !isProblem(last.status) ? "잠깐 준비되지 않았다가 회복" : `잠깐 ${end}`, code: flips[0]?.reason ?? "", lead: last };
  }

  if (changes.length === 1) return { outcome: "other", text: stepLabel(last), code: "", lead: last };
  const n = new Map<string, number>();
  for (const c of latest) n.set(stepLabel(c), (n.get(stepLabel(c)) ?? 0) + 1);
  return { outcome: "other", text: [...n].map(([k, v]) => `${k} ${v}`).join(", "), code: "", lead: last };
}

/** 흐름의 한 걸음. 장애가 아닌 전환은 나쁜 상태의 이름을 쓰지 않는다. */
export function stepLabel(c: Change): string {
  if (c.change === "Deleted") return "삭제됨";
  if (isCompleted(c.status, c.reason)) return "완료";
  if (c.transient) return isProblem(c.status) ? "준비 전" : c.status === "healthy" ? "준비됨" : STATUS_LABEL[c.status];
  if (c.change === "Updated" && c.prevStatus === c.status) return `${STATUS_LABEL[c.status]} 그대로 갱신`;
  return c.change === "Created" && c.status === "healthy" ? "생성" : STATUS_LABEL[c.status];
}

export interface Strand {
  resource: ResourceRef;
  /** 오래된 것부터 */
  steps: Change[];
  /** 처음 나온 상태 앞의 상태 */
  before: string | null;
  reasons: string[];
  /** 두 상태를 오간 것이면 그 횟수와 두 이름 */
  flap: { a: string; b: string; times: number } | null;
}

/** 묶음을 리소스마다의 흐름으로. 문제가 남은 것이 먼저, 그다음 최신순. */
export function strandsOf(changes: readonly Change[]): Strand[] {
  return [...byUid(changes).values()]
    .sort((a, b) => Number(stillBad(b[0] as Change)) - Number(stillBad(a[0] as Change)))
    .map((cs) => {
      const steps = [...cs].reverse();
      const first = steps[0] as Change;
      const labels = steps.map(stepLabel);
      const [a, b] = [...new Set(labels)];
      const alternates = labels.every((l, i) => i === 0 || l !== labels[i - 1]);
      return {
        resource: first.resource,
        steps,
        before: first.prevStatus !== null && first.prevStatus !== first.status && first.change !== "Created" && !first.transient ? STATUS_LABEL[first.prevStatus] : null,
        reasons: [...new Set(steps.map((c) => c.reason).filter(Boolean))],
        flap: a && b && new Set(labels).size === 2 && alternates && steps.length >= 6 ? { a, b, times: Math.floor(steps.length / 2) } : null,
      };
    });
}

/** "준비 상태가 아님 (ContainersNotReady)" */
export function reasonLine(reason: string): string {
  const text = explainReason(reason);
  return text ? `${text} (${reason})` : reason;
}

// ---- 이벤트 ----

const EVENT_NAME: Record<string, string> = {
  Unhealthy: "상태 검사 실패",
  BackOff: "재시도 대기",
  Failed: "컨테이너 실패",
  FailedScheduling: "배치할 노드 없음",
  FailedMount: "볼륨 마운트 실패",
  FailedAttachVolume: "볼륨 연결 실패",
  FailedKillPod: "파드 종료 실패",
  FailedCreate: "파드 만들기 실패",
  FailedCreatePodSandBox: "파드 네트워크 준비 실패",
  FailedGetResourceMetric: "사용량 지표 읽기 실패",
  FailedComputeMetricsReplicas: "늘릴 파드 수 계산 실패",
  ProvisioningFailed: "볼륨 만들기 실패",
  ProgressDeadlineExceeded: "배포 제한 시간 넘김",
  Evicted: "노드에서 쫓겨남",
  OOMKilling: "노드 메모리 부족으로 종료",
  SystemOOM: "노드 메모리 부족",
  NodeNotReady: "노드 준비 안 됨",
  Rebooted: "노드 다시 시작됨",
  BackoffLimitExceeded: "재시도 한도 넘김",
  DNSConfigForming: "DNS 설정 한도 넘김",
  PolicyViolation: "정책 위반",
  Quarantined: "보안 탐지로 격리",
  ScalingReplicaSet: "파드 수 바꿈",
  SuccessfulCreate: "하위 리소스 만듦",
  SuccessfulDelete: "하위 리소스 지움",
  SuccessfulRescale: "자동으로 파드 수 바꿈",
  Scheduled: "노드에 배정",
  Pulling: "이미지 받는 중",
  Pulled: "이미지 준비됨",
  Created: "컨테이너 만듦",
  Started: "컨테이너 시작",
  Killing: "컨테이너 멈추는 중",
  Completed: "작업 완료",
};

/** 이유의 우리말 이름. 모르는 이유는 null (원문을 그대로 쓴다). */
export const reasonName = (reason: string): string | null => EVENT_NAME[reason] ?? null;

/** 메시지까지 보고 더 분명하게 적은 이름. */
export function eventName(e: Pick<KubeEvent, "reason" | "message">): string | null {
  const m = e.message;
  if (e.reason === "Unhealthy") {
    if (/readiness/i.test(m)) return "준비 검사(readiness) 실패";
    if (/liveness/i.test(m)) return "생존 검사(liveness) 실패";
    if (/startup/i.test(m)) return "시작 검사(startup) 실패";
  }
  if (e.reason === "BackOff") return /pulling image/i.test(m) ? "이미지 받기 재시도 대기" : /restarting/i.test(m) ? "컨테이너가 계속 죽어 재시작 대기" : reasonName(e.reason);
  if (e.reason === "Failed" && /pull/i.test(m)) return "이미지 받기 실패";
  return reasonName(e.reason);
}

export interface EventLine {
  key: string;
  latest: KubeEvent;
  count: number;
  firstTs: string;
}

/** 묶음(최신순)을 대상·이유·메시지마다 한 줄로. 보안 위협, 경고, 정보 순. */
export function eventLines(events: readonly KubeEvent[]): EventLine[] {
  const out = new Map<string, EventLine>();
  for (const e of events) {
    const key = [e.object.uid || e.object.name, e.reason, e.message].join("\n");
    const first = e.firstTs ?? e.ts;
    const cur = out.get(key);
    if (!cur) out.set(key, { key, latest: e, count: Math.max(1, e.count), firstTs: first });
    else {
      cur.count += Math.max(1, e.count);
      if (at(first) < at(cur.firstTs)) cur.firstTs = first;
    }
  }
  const rank = (l: EventLine) => (l.latest.reason === "Quarantined" ? 0 : l.latest.severity === "WARN" ? 1 : 2);
  return [...out.values()].sort((a, b) => rank(a) - rank(b));
}

/** 재연의 단계 한 줄. 대상은 옆에 따로 적으므로 문장에는 일어난 일만 둔다. */
export function stepLine(s: StoryStep): { text: string; object: Pick<ResourceRef, "kind" | "name"> } {
  const object = s.object;
  if (s.type === "event") {
    const m = s.reason === "ScalingReplicaSet" ? (s.message ?? "").match(/Scaled (up|down) replica set (\S+) (?:from (\d+) )?to (\d+)/) : null;
    if (m) return { text: `파드 ${m[3] === undefined ? "" : `${m[3]} → `}${m[4]}개로 ${m[1] === "up" ? "늘림" : "줄임"}`, object: { kind: "ReplicaSet", name: m[2] ?? object.name } };
    return { text: eventName({ reason: s.reason, message: s.message ?? "" }) ?? describeStep(s).text, object };
  }
  if (s.type === "config") return { text: `설정 변경: ${changedKeysText(s)}`, object };
  if (s.type !== "change") return { text: describeStep(s).text, object };
  const why = s.reason && s.status && isProblem(s.status) && s.reason !== "Pending" ? (explainReason(s.reason) ?? (object.kind === "Pod" ? s.reason : "")) : "";
  if (s.change === "Deleted") return { text: s.reason === "GoneWhileUnwatched" ? "사라짐 (수집이 끊긴 사이)" : "지워짐", object };
  const status = s.status ? STATUS_LABEL[s.status] : "";
  const head = s.change === "Created" ? "만들어짐" : s.prevStatus && s.prevStatus !== s.status ? `${STATUS_LABEL[s.prevStatus]} → ${status}` : status || "상태 바뀜";
  return { text: why ? `${head}, ${why}` : head, object };
}
