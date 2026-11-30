import type { Change, KubeEvent, ResourceRef } from "../api/types";
import { isProblem } from "./status";
import { parseTime } from "./time";

export type Trouble =
  | { type: "event"; key: string; ts: number; iso: string; resource: ResourceRef; event: KubeEvent }
  | { type: "change"; key: string; ts: number; iso: string; resource: ResourceRef; change: Change };

/** 같은 워크로드에서 이 시간 안에 잇따라 일어난 일은 한 묶음이다. */
export const TROUBLE_GAP_MS = 10 * 60_000;

export interface TroubleGroup {
  /** 가장 먼저 일어난 일의 키. 새 일이 더해져도 바뀌지 않아 펼친 상태가 유지된다 */
  key: string;
  root: ResourceRef;
  /** 최신순. 적어도 하나 */
  items: Trouble[];
  latest: Trouble;
  first: Trouble;
}

/** 최신순 목록을 맨 위 워크로드별로 묶는다. 사이가 TROUBLE_GAP_MS 보다 벌어지면 다른 묶음이다. */
export function groupTrouble(items: readonly Trouble[], limit: number): TroubleGroup[] {
  const out: TroubleGroup[] = [];
  const open = new Map<string, TroubleGroup>();
  for (const it of items) {
    const root = (it.type === "event" ? it.event.root : it.change.root) ?? it.resource;
    // 클러스터에 없는 대상의 이벤트는 uid 가 비어 있을 수 있다.
    const id = root.uid || `${root.kind}/${root.namespace}/${root.name}`;
    const g = open.get(id);
    if (g && g.first.ts - it.ts <= TROUBLE_GAP_MS) {
      g.items.push(it);
      g.first = it;
      g.key = it.key;
      continue;
    }
    const made: TroubleGroup = { key: it.key, root, items: [it], latest: it, first: it };
    open.set(id, made);
    out.push(made);
  }
  return out.slice(0, limit);
}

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
