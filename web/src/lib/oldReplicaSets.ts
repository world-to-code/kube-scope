import type { Resource } from "../api/types";
import { isProblem } from "./status";

/** 이전 버전의 빈 ReplicaSet 을 보여 줄지. 그래프, 목록, 표, 상세가 함께 쓴다. */
export const OLD_REPLICA_SETS = "kubescope.showOldReplicaSets";

/** 지난 배포가 남긴 ReplicaSet: 원하는 Pod 도 떠 있는 Pod 도 없다. 문제가 있거나 지워지는 중이면 아니다. */
export function isOldReplicaSet(r: Resource): boolean {
  return r.kind === "ReplicaSet" && r.summary?.desired === 0 && (r.summary.ready ?? 0) === 0 && !isProblem(r.status) && r.status !== "terminating";
}

/** 이전 ReplicaSet 을 뺀 목록과 뺀 개수. keep 은 고른 리소스라 남긴다. */
export function withoutOld(items: readonly Resource[], show: boolean, keep: string | null = null): { items: readonly Resource[]; hidden: number } {
  if (show) return { items, hidden: 0 };
  const kept = items.filter((r) => r.uid === keep || !isOldReplicaSet(r));
  return { items: kept, hidden: items.length - kept.length };
}
