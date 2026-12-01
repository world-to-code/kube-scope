import type { ResourceRef } from "../api/types";

/** 같은 워크로드에서 이 시간 안에 잇따라 일어난 일은 한 묶음이다. */
export const GROUP_GAP_MS = 10 * 60_000;

export interface RootGroup<T> {
  /** 가장 먼저 일어난 일의 키. 새 일이 더해져도 바뀌지 않는다 */
  key: string;
  root: ResourceRef;
  /** 최신순. 적어도 하나 */
  items: T[];
  latest: T;
  first: T;
}

/** 최신순 목록을 소유 사슬의 맨 위별로 묶는다. 사이가 GROUP_GAP_MS 보다 벌어지면 다른 묶음이다. */
export function groupByRoot<T>(items: readonly T[], read: (item: T) => { key: string; ts: number; root: ResourceRef }): RootGroup<T>[] {
  const out: RootGroup<T>[] = [];
  const open = new Map<string, { group: RootGroup<T>; ts: number }>();
  for (const it of items) {
    const { key, ts, root } = read(it);
    // 클러스터에 없는 대상의 이벤트는 uid 가 비어 있을 수 있다.
    const id = root.uid || `${root.kind}/${root.namespace}/${root.name}`;
    const cur = open.get(id);
    if (cur && cur.ts - ts <= GROUP_GAP_MS) {
      cur.group.items.push(it);
      cur.group.first = it;
      cur.group.key = key;
      cur.ts = ts;
      continue;
    }
    const group: RootGroup<T> = { key, root, items: [it], latest: it, first: it };
    open.set(id, { group, ts });
    out.push(group);
  }
  return out;
}

/** 목록의 한 줄: 묶음의 머리, 펼친 묶음 안의 것(inner), 혼자인 것. */
export type FeedRow<T> = { type: "group"; key: string; group: RootGroup<T>; open: boolean; partial: boolean } | { type: "item"; key: string; item: T; inner: boolean };

/**
 * 묶음을 목록의 줄로 편다. 하나뿐인 묶음은 그냥 한 줄이다.
 * 펼쳤는지는 묶음이 아니라 그 안의 항목(expanded)으로 기억한다. 앞뒤로 기록이 더해져도 펼친 채로 있다.
 * more 면 아직 안 불러온 이전 기록이 이어질 수 있는 묶음을 partial 로 알린다.
 */
export function feedRows<T>(items: readonly T[], read: (item: T) => { key: string; ts: number; root: ResourceRef }, expanded: ReadonlySet<string>, more: boolean): FeedRow<T>[] {
  const last = items.at(-1);
  const oldest = last === undefined ? 0 : read(last).ts;
  return groupByRoot(items, read).flatMap((group): FeedRow<T>[] => {
    if (group.items.length === 1) return [{ type: "item", key: group.key, item: group.latest, inner: false }];
    const open = group.items.some((it) => expanded.has(read(it).key));
    const partial = more && read(group.first).ts - oldest <= GROUP_GAP_MS;
    const head: FeedRow<T> = { type: "group", key: `g:${group.key}`, group, open, partial };
    return open ? [head, ...group.items.map((item): FeedRow<T> => ({ type: "item", key: read(item).key, item, inner: true }))] : [head];
  });
}
