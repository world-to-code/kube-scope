import type { Kind, Resource, Status } from "../api/types";
import { kindRank } from "./kinds";
import { compareByStatusThenName, isProblem, statusRank, worstStatus } from "./status";
import { nameMatches, parseSearch } from "./search";

export interface ResourceFilter {
  kinds: readonly Kind[];
  statuses: readonly Status[];
  q: string;
}

export type ListRow =
  | { type: "group"; key: string; kind: Kind; count: number; problems: number; worst: Status }
  | { type: "item"; key: string; resource: Resource };

export function filterResources(items: readonly Resource[], f: ResourceFilter): Resource[] {
  const names = parseSearch(f.q).names;
  const kinds = f.kinds.length > 0 ? new Set<string>(f.kinds) : null;
  const statuses = f.statuses.length > 0 ? new Set<string>(f.statuses) : null;
  if (names.length === 0 && !kinds && !statuses) return [...items];
  return items.filter((r) => (!kinds || kinds.has(r.kind)) && (!statuses || statuses.has(r.status)) && nameMatches(r.name, names));
}

/**
 * 종류별로 묶어 가상 목록에 넣을 납작한 행으로 만든다.
 * 문제가 있는 종류가 위로 오고, 한 종류 안에서는 나쁜 상태가 먼저 온다.
 * 접어 둔 종류(`collapsed`)는 머리글만 남기되, 고른 리소스(`keepUid`)는 어디 있는지 보이게 남긴다.
 */
export function buildRows(items: readonly Resource[], collapsed: ReadonlySet<string> = new Set(), keepUid: string | null = null): ListRow[] {
  const groups = new Map<Kind, Resource[]>();
  for (const r of items) {
    const g = groups.get(r.kind);
    if (g) g.push(r);
    else groups.set(r.kind, [r]);
  }
  const ordered = [...groups.entries()].map(([kind, list]) => {
    const worst = worstStatus(list.map((r) => r.status));
    return { kind, list: list.sort(compareByStatusThenName), worst, problems: list.filter((r) => isProblem(r.status)).length };
  });
  ordered.sort((a, b) => {
    const pa = a.problems > 0 ? statusRank(a.worst) : 99;
    const pb = b.problems > 0 ? statusRank(b.worst) : 99;
    return pa - pb || kindRank(a.kind) - kindRank(b.kind);
  });
  const rows: ListRow[] = [];
  for (const g of ordered) {
    rows.push({ type: "group", key: `g:${g.kind}`, kind: g.kind, count: g.list.length, problems: g.problems, worst: g.worst });
    const folded = collapsed.has(g.kind);
    for (const r of g.list) if (!folded || r.uid === keepUid) rows.push({ type: "item", key: r.uid, resource: r });
  }
  return rows;
}

export function countByKind(items: readonly Resource[]): Map<Kind, number> {
  const out = new Map<Kind, number>();
  for (const r of items) out.set(r.kind, (out.get(r.kind) ?? 0) + 1);
  return out;
}
