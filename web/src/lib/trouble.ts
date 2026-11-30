import type { Change, KubeEvent, ResourceRef } from "../api/types";
import { isProblem } from "./status";
import { parseTime } from "./time";

export type Trouble =
  | { type: "event"; key: string; ts: number; iso: string; resource: ResourceRef; event: KubeEvent }
  | { type: "change"; key: string; ts: number; iso: string; resource: ResourceRef; change: Change };

/** WARN 이벤트와 "나쁜 상태로 바뀐" 변화를 시간순으로 섞는다. */
export function mergeTrouble(events: readonly KubeEvent[], changes: readonly Change[], limit: number): Trouble[] {
  const out: Trouble[] = [];
  for (const e of events) {
    if (e.severity !== "WARN") continue;
    out.push({ type: "event", key: `e:${e.id}`, ts: parseTime(e.ts) ?? 0, iso: e.ts, resource: e.object, event: e });
  }
  for (const c of changes) {
    if (c.change === "Deleted" || !isProblem(c.status) || c.status === c.prevStatus) continue;
    out.push({ type: "change", key: `c:${c.id}`, ts: parseTime(c.observedAt) ?? 0, iso: c.observedAt, resource: c.resource, change: c });
  }
  out.sort((a, b) => b.ts - a.ts);
  return out.slice(0, limit);
}
