import type { ResourceRef } from "../api/types";

/** 자세히 보기에서 최근 연 리소스. 이 브라우저에만 기억한다 (클러스터마다 따로). */
const KEY = "kubescope.inspect.recent";
const MAX = 8;

export interface RecentInspect extends ResourceRef {
  /** 연 때 (ms) */
  at: number;
  cluster: string;
}

function load(): RecentInspect[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is RecentInspect => typeof x === "object" && x !== null && typeof (x as RecentInspect).uid === "string") : [];
  } catch {
    return [];
  }
}

/** 그 클러스터에서 최근 연 것, 새것부터 */
export function recentInspected(cluster: string): RecentInspect[] {
  return load().filter((r) => r.cluster === cluster);
}

/** 연 리소스를 맨 앞에 둔다. 같은 것은 하나만, 클러스터마다 MAX 개까지 */
export function rememberInspected(cluster: string, r: ResourceRef, at: number): void {
  const rest = load().filter((x) => !(x.uid === r.uid && x.cluster === cluster));
  const mine = rest.filter((x) => x.cluster === cluster).slice(0, MAX - 1);
  const others = rest.filter((x) => x.cluster !== cluster);
  const next = [{ uid: r.uid, kind: r.kind, namespace: r.namespace, name: r.name, at, cluster }, ...mine, ...others];
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // 저장이 막혀 있으면 기억하지 않는다
  }
}
