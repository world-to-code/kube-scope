import type { KubeEvent, Resource, ResourceRef, Status } from "../api/types";
import { isProblem, statusRank, worstStatus } from "./status";
import { parseTime } from "./time";

export interface ReasonCount {
  reason: string;
  status: Status;
  count: number;
}

/** 최상위 워크로드 하나에 묶인 문제. "Pod 3개가 죽는다" 가 아니라 "checkout-api 가 아프다" 로 읽히게 한다. */
export interface ProblemGroup {
  key: string;
  /** 소유 사슬의 맨 위 (Deployment, StatefulSet, CronJob …). 소유자가 없으면 그 리소스 자신. */
  root: ResourceRef;
  /** root 자신이 문제 상태면 그 상태와 이유 */
  rootStatus: Status | null;
  rootReason: string;
  worst: Status;
  members: Resource[];
  pods: Resource[];
  reasons: ReasonCount[];
  /** 묶음에서 가장 먼저 나빠진 시각 (ms). 알 수 없으면 null */
  since: number | null;
  /** 탐색기에서 열 때 고를 리소스: 가장 나쁜 Pod, 없으면 가장 나쁜 구성원 */
  focusUid: string;
}

/**
 * 문제 리소스를 최상위 소유자별로 묶는다.
 * `starts` 는 uid 마다 문제가 시작된 시각이다. observedAt 은 내용만 바뀌어도 새로워지므로 쓰지 않는다.
 * `open` 은 워크로드 uid 마다 이어지는 장애의 시작이다. 준비 상태가 오락가락하면 리소스의 시작은 방금이어도 장애는 그보다 먼저다.
 * `ancestors` 는 문제 목록에 없는 소유자(건강한 ReplicaSet 등)의 조상 사슬이다 (직속부터 최상위까지).
 */
export function groupProblems(problems: readonly Resource[], ancestors: ReadonlyMap<string, readonly ResourceRef[]>, starts: Readonly<Record<string, string>>, open: ReadonlyMap<string, number> = new Map()): ProblemGroup[] {
  const byUid = new Map<string, Resource>();
  for (const r of problems) if (isProblem(r.status)) byUid.set(r.uid, r);

  const rootOf = (r: Resource): ResourceRef => {
    let cur: Resource = r;
    for (let depth = 0; depth < 8; depth += 1) {
      const owner = cur.owner;
      if (!owner) return cur;
      const known = byUid.get(owner.uid);
      if (known) {
        cur = known;
        continue;
      }
      const chain = ancestors.get(owner.uid);
      return chain && chain.length > 0 ? (chain[chain.length - 1] as ResourceRef) : owner;
    }
    return cur;
  };

  const groups = new Map<string, { root: ResourceRef; members: Resource[] }>();
  for (const r of byUid.values()) {
    const root = rootOf(r);
    const g = groups.get(root.uid);
    if (g) g.members.push(r);
    else groups.set(root.uid, { root, members: [r] });
  }

  const out: ProblemGroup[] = [];
  for (const { root, members } of groups.values()) {
    members.sort((a, b) => statusRank(a.status) - statusRank(b.status) || a.name.localeCompare(b.name));
    const pods = members.filter((m) => m.kind === "Pod");
    const rootSelf = byUid.get(root.uid);
    // 무엇이 잘못됐는지는 맨 아래(Pod)의 이유가 가장 구체적이다. Pod 이 없으면 구성원 전체의 이유를 쓴다.
    const basis = pods.length > 0 ? pods : members;
    const counts = new Map<string, ReasonCount>();
    for (const m of basis) {
      const key = `${m.status}|${m.reason}`;
      const c = counts.get(key);
      if (c) c.count += 1;
      else counts.set(key, { reason: m.reason, status: m.status, count: 1 });
    }
    let since: number | null = null;
    for (const m of members) {
      const t = parseTime(starts[m.uid]);
      if (t === null) {
        since = null; // 하나라도 모르면 그것이 더 먼저일 수 있다
        break;
      }
      if (since === null || t < since) since = t;
    }
    const began = open.get(root.uid);
    if (since !== null && began !== undefined && began < since) since = began;
    out.push({
      key: root.uid,
      root,
      rootStatus: rootSelf ? rootSelf.status : null,
      rootReason: rootSelf ? rootSelf.reason : "",
      worst: worstStatus(members.map((m) => m.status)),
      members,
      pods,
      reasons: [...counts.values()].sort((a, b) => statusRank(a.status) - statusRank(b.status) || b.count - a.count),
      since,
      focusUid: (pods[0] ?? members[0] ?? root).uid,
    });
  }
  out.sort(
    (a, b) =>
      statusRank(a.worst) - statusRank(b.worst) ||
      b.members.length - a.members.length ||
      (a.since ?? 0) - (b.since ?? 0) ||
      a.root.name.localeCompare(b.root.name),
  );
  return out;
}

/** 문제 목록에 없어서 조상을 따로 물어봐야 하는 소유자 uid 들. */
export function unresolvedOwners(problems: readonly Resource[]): string[] {
  const known = new Set(problems.map((r) => r.uid));
  const out = new Set<string>();
  for (const r of problems) if (r.owner && !known.has(r.owner.uid)) out.add(r.owner.uid);
  return [...out];
}

/** 묶음과 관련된 가장 최근 WARN 이벤트 (events 는 최신순). */
export function latestEventFor(group: ProblemGroup, events: readonly KubeEvent[]): KubeEvent | null {
  const uids = new Set(group.members.map((m) => m.uid));
  uids.add(group.root.uid);
  return events.find((e) => e.severity === "WARN" && uids.has(e.object.uid)) ?? null;
}

// 자주 보는 이유를 한 줄 설명으로. 없는 이유는 원문을 그대로 보여 준다.
const REASON_TEXT: Record<string, string> = {
  CrashLoopBackOff: "시작 직후 종료 반복",
  ImagePullBackOff: "이미지를 받지 못함",
  ErrImagePull: "이미지를 받지 못함",
  OOMKilled: "메모리 한도 초과로 강제 종료",
  Error: "오류로 종료",
  Unschedulable: "배치할 노드 없음",
  ContainersNotReady: "준비 상태가 아님",
  ContainerCreating: "컨테이너 만드는 중",
  Pending: "아직 시작 못 함",
  NodeNotReady: "노드가 준비되지 않음",
  NodeStatusUnknown: "노드 응답 없음",
  MemoryPressure: "노드 메모리 부족",
  DiskPressure: "노드 디스크 부족",
  PIDPressure: "노드 프로세스 한도 부족",
  BackoffLimitExceeded: "재시도 한도를 넘겨 실패",
  ProgressDeadlineExceeded: "배포가 제한 시간을 넘김",
  MinimumReplicasUnavailable: "준비된 Pod 부족",
  ReplicasNotReady: "준비 안 된 Pod 있음",
  Released: "PVC 가 지워지고 볼륨만 남음",
  Evicted: "노드에서 쫓겨남",
  Quarantined: "보안 탐지로 격리됨 (서비스 제외, 통신 차단)",
};

export function explainReason(reason: string): string | null {
  return REASON_TEXT[reason] ?? null;
}

/** "Pod 2개 CrashLoopBackOff" 같은 한 줄 요약. */
export function summarize(group: ProblemGroup): string {
  const unit = group.pods.length > 0 ? "Pod" : group.members.length === 1 ? "" : "리소스";
  const parts = group.reasons.slice(0, 3).map((r) => {
    const what = r.reason || "이유 없음";
    if (!unit) return what;
    return `${unit} ${r.count}개 ${what}`;
  });
  const more = group.reasons.length > 3 ? ` 외 ${group.reasons.length - 3}가지` : "";
  return parts.join(", ") + more;
}

/** 수집을 시작한 시각과 이만큼 안쪽이면, 그 관측은 "그때 그렇게 됐다" 가 아니라 "그때 이미 그랬다" 는 뜻이다. */
export const COLLECTION_START_SLACK_MS = 2 * 60_000;

/**
 * 문제가 언제 시작됐는지 실제로 아는가. observedAt 이 수집 시작(/meta.oldest) 직후면
 * 에이전트가 처음 본 상태일 뿐이라 시작 시각을 모른다.
 */
export function sinceIsKnown(since: number | null, oldest: number | null): boolean {
  if (since === null) return false;
  return oldest === null || since - oldest > COLLECTION_START_SLACK_MS;
}
