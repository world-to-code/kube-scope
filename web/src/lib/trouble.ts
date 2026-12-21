import type { Change, KubeEvent, ResourceRef } from "../api/types";
import { groupByRoot, type RootGroup } from "./rootGroups";
import { isProblem } from "./status";
import { parseTime } from "./time";

export type Trouble =
  | { type: "event"; key: string; ts: number; iso: string; resource: ResourceRef; event: KubeEvent }
  | { type: "change"; key: string; ts: number; iso: string; resource: ResourceRef; change: Change };

export type TroubleGroup = RootGroup<Trouble>;

/** 최신순 목록을 맨 위 워크로드별로 묶는다. */
export function groupTrouble(items: readonly Trouble[], limit: number): TroubleGroup[] {
  return groupByRoot(items, (it) => ({ key: it.key, ts: it.ts, root: (it.type === "event" ? it.event.root : it.change.root) ?? it.resource })).slice(0, limit);
}

/** WARN 이벤트와 "나쁜 상태로 바뀐" 변화를 시간순으로 섞는다. 배포 과정과 잠깐 흔들린 것은 뺀다. */
export function mergeTrouble(events: readonly KubeEvent[], changes: readonly Change[], limit: number): Trouble[] {
  const out: Trouble[] = [];
  for (const e of events) {
    if (e.severity !== "WARN") continue;
    out.push({ type: "event", key: `e:${e.id}`, ts: parseTime(e.ts) ?? 0, iso: e.ts, resource: e.object, event: e });
  }
  for (const c of changes) {
    if (c.change === "Deleted" || c.transient || !isProblem(c.status) || c.status === c.prevStatus) continue;
    out.push({ type: "change", key: `c:${c.id}`, ts: parseTime(c.observedAt) ?? 0, iso: c.observedAt, resource: c.resource, change: c });
  }
  out.sort((a, b) => b.ts - a.ts);
  return out.slice(0, limit);
}
