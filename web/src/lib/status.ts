import type { Resource, Status } from "../api/types";

/** 나쁜 순. docs/api.md 의 worst 규칙과 같다. */
export const STATUS_ORDER: readonly Status[] = ["error", "degraded", "pending", "terminating", "healthy", "unknown"];

const RANK: Record<Status, number> = {
  error: 0,
  degraded: 1,
  pending: 2,
  terminating: 3,
  healthy: 4,
  unknown: 5,
};

export const STATUS_LABEL: Record<Status, string> = {
  error: "오류",
  degraded: "저하",
  pending: "대기",
  terminating: "종료 중",
  healthy: "정상",
  unknown: "신호 없음",
};

/** "문제" 로 세는 상태. unknown 은 건강 신호가 없는 종류일 뿐이라 문제가 아니다. */
export const PROBLEM_STATUSES: readonly Status[] = ["error", "degraded", "pending"];

export function statusRank(s: Status): number {
  return RANK[s];
}

export function isProblem(s: Status): boolean {
  return s === "error" || s === "degraded" || s === "pending";
}

export function isStatus(v: string): v is Status {
  return v in RANK;
}

/** 가장 나쁜 상태. 비어 있으면 unknown. */
export function worstStatus(statuses: Iterable<Status>): Status {
  let worst: Status = "unknown";
  for (const s of statuses) if (RANK[s] < RANK[worst]) worst = s;
  return worst;
}

export function emptyStatusCounts(): Record<Status, number> {
  return { error: 0, degraded: 0, pending: 0, terminating: 0, healthy: 0, unknown: 0 };
}

export function countByStatus(items: Iterable<{ status: Status }>): Record<Status, number> {
  const out = emptyStatusCounts();
  for (const it of items) out[it.status] += 1;
  return out;
}

/** 상태 나쁜 순 → 이름. */
export function compareByStatusThenName(a: Pick<Resource, "status" | "name">, b: Pick<Resource, "status" | "name">): number {
  return RANK[a.status] - RANK[b.status] || a.name.localeCompare(b.name);
}

/** 끝난 Job 의 Pod 처럼 정상적으로 일을 마친 것. 서버가 정상 상태에 이 이유(Completed)를 붙인다. */
export const isCompleted = (status: Status, reason?: string) => status === "healthy" && reason === "Completed";
