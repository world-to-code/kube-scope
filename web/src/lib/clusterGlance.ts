import type { ClusterEntry, NamespaceSummary } from "../api/types";
import { formatRelative, parseTime } from "./time";

/** 에이전트가 이 시간 안에 보냈으면 연결된 것으로 본다. */
const FRESH_MS = 2 * 60_000;

export function connection(
  c: ClusterEntry,
  now: number,
): { live: boolean; text: string } {
  if (c.local) return { live: true, text: "이 클러스터" };
  const seen = parseTime(c.lastSeen);
  if (seen === null) return { live: false, text: "아직 받은 것 없음" };
  if (now - seen < FRESH_MS) return { live: true, text: "연결됨" };
  return { live: false, text: `마지막 수신 ${formatRelative(seen, now)}` };
}

const NAME = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;

/** 주소의 ids=a,b. 없으면 모든 클러스터. */
export function pickedIds(
  raw: string | null,
  all: readonly string[],
): string[] {
  const ids = (raw ?? "").split(",").filter((v) => NAME.test(v));
  return ids.length > 0 ? [...new Set(ids)] : [...all];
}

export interface Totals {
  total: number;
  healthy: number;
  degraded: number;
  error: number;
  warnings: number;
  worst: NamespaceSummary[];
}

export function totals(items: readonly NamespaceSummary[]): Totals {
  const t: Totals = {
    total: 0,
    healthy: 0,
    degraded: 0,
    error: 0,
    warnings: 0,
    worst: [],
  };
  for (const n of items) {
    t.total += n.total;
    t.healthy += n.byStatus.healthy ?? 0;
    t.degraded += n.byStatus.degraded ?? 0;
    t.error += n.byStatus.error ?? 0;
    t.warnings += n.warnings;
  }
  t.worst = [...items]
    .filter((n) => (n.byStatus.error ?? 0) + (n.byStatus.degraded ?? 0) > 0)
    .sort(
      (a, b) =>
        (b.byStatus.error ?? 0) - (a.byStatus.error ?? 0) ||
        (b.byStatus.degraded ?? 0) - (a.byStatus.degraded ?? 0),
    )
    .slice(0, 3);
  return t;
}
