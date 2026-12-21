import type { ChangePhase } from "../src/api/types";
import type { MockChange, World } from "./world";

// 상태 전환이 장애인지 가른다. 백엔드의 규칙(internal/backend/incident, api/incidents.go)을 데모에 필요한 만큼만 옮긴 것이다.
const MIN = 60_000;
const BAD = new Set(["error", "degraded", "pending"]);
const HARD = new Set(["CrashLoopBackOff", "OOMKilled", "CreateContainerConfigError", "InvalidImageName", "Quarantined", "ProgressDeadlineExceeded", "PodFailed", "Error"]);
const SLOW = new Set(["ErrImagePull", "ImagePullBackOff", "FailedScheduling", "Unschedulable"]);

/** 장애로 셀 변화면 null, 아니면 배포 과정(rollout)이거나 잠깐 흔들린 것(brief). `now` 까지의 관측으로 본다. */
export function phaseFinder(w: World, now: number): (c: MockChange) => ChangePhase | null {
  const rootUid = (uid: string) => {
    let cur = w.resources.get(uid);
    for (let i = 0; i < 8 && cur?.ownerUid; i += 1) cur = w.resources.get(cur.ownerUid) ?? cur;
    return cur?.ref.uid ?? uid;
  };
  const made = new Map<string, number[]>();
  for (const c of w.changes) {
    const kind = w.resources.get(c.uid)?.ref.kind;
    if (c.change !== "Created" || (kind !== "Pod" && kind !== "ReplicaSet")) continue;
    const root = rootUid(c.uid);
    made.set(root, [...(made.get(root) ?? []), c.t]);
  }
  return (c) => {
    const obs = (w.resources.get(c.uid)?.obs ?? []).filter((o) => o.t <= now);
    const bad = (i: number) => obs[i] !== undefined && obs[i].change !== "Deleted" && BAD.has(obs[i].status);
    let i = obs.findIndex((o) => o.t === c.t);
    if (i < 0) return null;
    // 회복한 순간은 바로 앞 구간에 든다
    if (!bad(i)) i -= 1;
    if (!bad(i)) return null;
    let from = i;
    while (bad(from - 1)) from -= 1;
    let to = i;
    while (bad(to)) to += 1;
    const first = obs[from];
    if (!first) return null;
    const start = first.t;
    const end = obs[to]?.t ?? now;
    const fresh = first.change === "Created" && !first.snapshot;
    const limit = (reason: string) => (HARD.has(reason) ? 0 : SLOW.has(reason) ? 2 * MIN : fresh ? 10 * MIN : 5 * MIN);
    if (obs.slice(from, to).some((o) => end - start >= limit(o.reason))) return null;
    if (fresh || (made.get(rootUid(c.uid)) ?? []).some((t) => t >= start - 5 * MIN && t <= end + MIN)) return "rollout";
    return obs[to] ? "brief" : null;
  };
}
