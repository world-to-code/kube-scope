import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router";
import type { Kind, Status } from "../api/types";
import { isKind } from "./kinds";
import { isStatus } from "./status";
import { parseClip, type Clip } from "./moments";
import { DEFAULT_RANGE, isRangeKey, parseTime, toIso, type RangeKey } from "./time";

export type ExplorerTab = "graph" | "changes" | "events";
const TABS: readonly ExplorerTab[] = ["graph", "changes", "events"];

/** URL 검색 파라미터에 담는 화면 상태 전부. 새로고침과 링크 공유에서 그대로 살아난다. */
export interface UrlState {
  /** null = 전체 네임스페이스. "_cluster" = 클러스터 범위만. */
  namespace: string | null;
  /** 보고 있는 과거 시각 (RFC 3339). null = LIVE. */
  at: string | null;
  atMs: number | null;
  range: RangeKey;
  /** 시간 막대에서 고른 구간. null = 고르지 않음 */
  clip: Clip | null;
  uid: string | null;
  tab: ExplorerTab;
  kinds: readonly Kind[];
  statuses: readonly Status[];
  q: string;
  /** 그래프: 문제 있는 것만 */
  problemsOnly: boolean;
  /** 그래프: 관계 없는 리소스도 표시 */
  showIsolated: boolean;
  /** 그래프: 세부 리소스(EndpointSlice, ConfigMap, PVC 등)도 표시 */
  showDetails: boolean;
  /** 그래프: 이 리소스와 이어진 것만 본다. null = 전체 */
  focus: string | null;
  /** 변화: 상태가 안 바뀐 관측도 표시 */
  allChanges: boolean;
  /** 이벤트: INFO 도 표시 */
  includeInfo: boolean;
  /** 변화 기록·이벤트: 이 결과(이유)만. 탭을 옮기면 풀린다 */
  only: string;
  /** 리소스 표: 정렬 열 (비어 있으면 기본: 문제 먼저, 그다음 이름) */
  sort: string;
  /** 리소스 표: 정렬 방향 */
  dir: "asc" | "desc";
}

export type UrlPatch = Partial<Omit<UrlState, "atMs">>;

function parseList<T extends string>(raw: string | null, guard: (v: string) => v is T): T[] {
  if (!raw) return [];
  return raw.split(",").filter(guard);
}

export function parseUrlState(sp: URLSearchParams): UrlState {
  const atMs = parseTime(sp.get("at"));
  const range = sp.get("range");
  const tab = sp.get("tab");
  return {
    namespace: sp.get("namespace") || null,
    at: atMs === null ? null : toIso(atMs),
    atMs,
    range: isRangeKey(range) ? range : DEFAULT_RANGE,
    clip: parseClip(sp.get("clip")),
    uid: sp.get("uid") || null,
    tab: TABS.find((t) => t === tab) ?? "graph",
    kinds: parseList(sp.get("kind"), isKind),
    statuses: parseList(sp.get("status"), isStatus),
    q: sp.get("q") ?? "",
    problemsOnly: sp.get("problems") === "1",
    showIsolated: sp.get("isolated") === "1",
    showDetails: sp.get("details") === "1",
    focus: sp.get("focus") || null,
    allChanges: sp.get("allChanges") === "1",
    includeInfo: sp.get("info") === "1",
    only: sp.get("only") ?? "",
    sort: sp.get("sort") ?? "",
    dir: sp.get("dir") === "desc" ? "desc" : "asc",
  };
}

function setOrDelete(sp: URLSearchParams, key: string, value: string | null | undefined): void {
  if (value) sp.set(key, value);
  else sp.delete(key);
}

/** 기본값은 URL 에서 지워 링크를 짧게 유지한다. */
export function patchSearchParams(prev: URLSearchParams, patch: UrlPatch): URLSearchParams {
  const sp = new URLSearchParams(prev);
  if ("namespace" in patch) setOrDelete(sp, "namespace", patch.namespace);
  if ("at" in patch) setOrDelete(sp, "at", patch.at);
  if (patch.range !== undefined) setOrDelete(sp, "range", patch.range === DEFAULT_RANGE ? null : patch.range);
  if ("clip" in patch) setOrDelete(sp, "clip", patch.clip ? `${toIso(patch.clip.from)}~${toIso(patch.clip.to)}` : null);
  if ("uid" in patch) setOrDelete(sp, "uid", patch.uid);
  if (patch.tab !== undefined) setOrDelete(sp, "tab", patch.tab === "graph" ? null : patch.tab);
  if (patch.only !== undefined || patch.tab !== undefined) setOrDelete(sp, "only", patch.only);
  if (patch.kinds !== undefined) setOrDelete(sp, "kind", patch.kinds.join(","));
  if (patch.statuses !== undefined) setOrDelete(sp, "status", patch.statuses.join(","));
  if (patch.q !== undefined) setOrDelete(sp, "q", patch.q);
  if (patch.problemsOnly !== undefined) setOrDelete(sp, "problems", patch.problemsOnly ? "1" : null);
  if (patch.showIsolated !== undefined) setOrDelete(sp, "isolated", patch.showIsolated ? "1" : null);
  if (patch.showDetails !== undefined) setOrDelete(sp, "details", patch.showDetails ? "1" : null);
  if ("focus" in patch) setOrDelete(sp, "focus", patch.focus);
  if (patch.allChanges !== undefined) setOrDelete(sp, "allChanges", patch.allChanges ? "1" : null);
  if (patch.includeInfo !== undefined) setOrDelete(sp, "info", patch.includeInfo ? "1" : null);
  if (patch.sort !== undefined) setOrDelete(sp, "sort", patch.sort);
  if (patch.dir !== undefined) setOrDelete(sp, "dir", patch.dir === "desc" ? "desc" : null);
  return sp;
}

/** 화면을 옮겨도 따라가야 하는 것: 네임스페이스, 시각, 범위, 고른 구간. */
export function carrySearch(state: Pick<UrlState, "namespace" | "at" | "range"> & Partial<Pick<UrlState, "clip">>, patch: UrlPatch = {}): string {
  const sp = patchSearchParams(new URLSearchParams(), {
    namespace: state.namespace,
    at: state.at,
    range: state.range,
    clip: state.clip ?? null,
    ...patch,
  });
  const s = sp.toString();
  return s ? `?${s}` : "";
}

// 네임스페이스·시각이 없는 화면(채널·접근·설정·감사): 이 화면들을 거쳐 돌아가도 고른 범위가 풀리지 않도록,
// 범위가 있는 화면에서 마지막으로 쓴 것을 탭마다(sessionStorage) 기억해 메뉴 링크에 다시 붙인다.
const UNSCOPED = /^\/(channels|access|settings|audit)(\/|$)/;
const CARRY_KEY = "kubescope.carry";

export function scopedCarry(pathname: string, carry: string): string {
  try {
    if (!UNSCOPED.test(pathname)) {
      sessionStorage.setItem(CARRY_KEY, carry);
      return carry;
    }
    return sessionStorage.getItem(CARRY_KEY) ?? carry;
  } catch {
    return carry; // 저장소를 못 쓰는 브라우저: 지금처럼
  }
}

/** 자세히 보기(/inspect)에서 처음 열 보기를 더한다. */
export function withView(search: string, view: "logs"): string {
  const sp = new URLSearchParams(search);
  sp.set("view", view);
  return `?${sp.toString()}`;
}

/** 만들기 화면이 처음 보여 줄 종류를 더한다. */
export function withKind(search: string, kind: string): string {
  const sp = new URLSearchParams(search);
  sp.set("kind", kind);
  return `?${sp.toString()}`;
}

export type UpdateUrl = (patch: UrlPatch, opts?: { replace?: boolean }) => void;

export function useUrlState(): [UrlState, UpdateUrl] {
  const [sp, setSp] = useSearchParams();
  const key = sp.toString();
  const state = useMemo(() => parseUrlState(new URLSearchParams(key)), [key]);

  // setSearchParams 의 정체가 바뀌어도 update 는 그대로여서, 이를 props 로 받는 memo 컴포넌트가 다시 그려지지 않는다.
  const setRef = useRef(setSp);
  useLayoutEffect(() => {
    setRef.current = setSp;
  });
  const update = useCallback<UpdateUrl>((patch, opts) => {
    setRef.current((prev) => patchSearchParams(prev, patch), { replace: opts?.replace ?? true });
  }, []);

  return [state, update];
}
