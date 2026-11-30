import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import type { Resource, ResourceRef, Severity } from "./types";
import { unresolvedOwners } from "../lib/problems";
import { PROBLEM_STATUSES } from "../lib/status";

/** LIVE 일 때의 갱신 주기. 과거 시점(at)을 볼 때는 갱신하지 않는다. */
export const POLL_FAST_MS = 10_000;
export const POLL_SLOW_MS = 30_000;

const poll = (at: string | null, ms: number) => (at === null ? ms : (false as const));
// 과거 시점의 답은 바뀌지 않으므로 다시 받을 필요가 없다.
const stale = (at: string | null) => (at === null ? 5_000 : Infinity);
const opt = (v: string | null) => v ?? undefined;

export const RESOURCE_PAGE_SIZE = 500;
/** 목록 한 번에 받는 최대 쪽수 (500 × 12 = 6000개). 넘으면 잘렸다고 알린다. */
export const RESOURCE_MAX_PAGES = 12;
export const FEED_PAGE_SIZE = 100;

export interface AllResources {
  at: string;
  items: Resource[];
  total: number;
  truncated: boolean;
}

export const metaQuery = (at: string | null) =>
  queryOptions({
    queryKey: ["meta"] as const,
    queryFn: ({ signal }) => api.meta(signal),
    refetchInterval: poll(at, POLL_SLOW_MS),
    staleTime: 10_000,
    placeholderData: keepPreviousData,
  });

export const namespacesQuery = (at: string | null) =>
  queryOptions({
    queryKey: ["namespaces", at] as const,
    queryFn: ({ signal }) => api.namespaces({ at: opt(at) }, signal),
    refetchInterval: poll(at, POLL_SLOW_MS),
    staleTime: stale(at),
    placeholderData: keepPreviousData,
  });

export const resourcesQuery = (namespace: string | null, at: string | null) =>
  queryOptions({
    queryKey: ["resources", namespace, at] as const,
    queryFn: async ({ signal }): Promise<AllResources> => {
      const items: Resource[] = [];
      let cursor: string | undefined;
      let total = 0;
      let usedAt = "";
      // 첫 쪽이 돌려준 at 으로 나머지 쪽을 고정해, LIVE 에서도 쪽 사이에 상태가 어긋나지 않게 한다.
      let pinnedAt = opt(at);
      for (let page = 0; page < RESOURCE_MAX_PAGES; page += 1) {
        const res = await api.resources(
          { namespace: opt(namespace), at: pinnedAt, limit: RESOURCE_PAGE_SIZE, cursor },
          signal,
        );
        if (page === 0) {
          usedAt = res.at;
          total = res.total;
          pinnedAt = res.at;
        }
        items.push(...res.items);
        if (res.nextCursor === null) return { at: usedAt, items, total, truncated: false };
        cursor = res.nextCursor;
      }
      return { at: usedAt, items, total, truncated: true };
    },
    refetchInterval: poll(at, POLL_FAST_MS),
    staleTime: stale(at),
    placeholderData: keepPreviousData,
  });

export interface ProblemResources {
  at: string;
  items: Resource[];
  total: number;
  /** 문제 목록에 없는 소유자의 조상 사슬 (직속부터 최상위까지). [소유자 uid, 조상들] */
  ancestors: Array<[string, ResourceRef[]]>;
}

/** 조상을 따로 묻는 소유자 수의 상한. 넘으면 나머지는 직속 소유자 기준으로 묶인다. */
const OWNER_LOOKUP_LIMIT = 24;

/**
 * 지금(또는 at 시점에) 문제 상태인 리소스 전부와, 그것들을 최상위 워크로드로 묶는 데 필요한 조상.
 * Pod 만 아프고 ReplicaSet/Deployment 는 멀쩡한 경우, 목록에는 Pod 의 직속 소유자만 있으므로
 * 그 소유자의 상세(/resources/{uid})에서 조상을 얻는다.
 */
export const problemsQuery = (namespace: string | null, at: string | null) =>
  queryOptions({
    queryKey: ["problems", namespace, at] as const,
    queryFn: async ({ signal }): Promise<ProblemResources> => {
      const first = await api.resources({ namespace: opt(namespace), at: opt(at), status: PROBLEM_STATUSES, limit: RESOURCE_PAGE_SIZE }, signal);
      const pinned = first.at;
      const owners = unresolvedOwners(first.items).slice(0, OWNER_LOOKUP_LIMIT);
      const ancestors: Array<[string, ResourceRef[]]> = [];
      // 한 번에 4개씩만 묻는다.
      for (let i = 0; i < owners.length; i += 4) {
        const batch = owners.slice(i, i + 4);
        const results = await Promise.all(
          batch.map((uid) =>
            api.resource(uid, { at: pinned }, signal).then(
              (d) => d.owners.map((o): ResourceRef => ({ uid: o.uid, kind: o.kind, namespace: o.namespace, name: o.name })),
              () => [] as ResourceRef[], // 수집하지 않는 종류의 소유자면 404 — 직속 소유자로 묶는다
            ),
          ),
        );
        batch.forEach((uid, j) => ancestors.push([uid, results[j] ?? []]));
      }
      return { at: first.at, items: first.items, total: first.total, ancestors };
    },
    refetchInterval: poll(at, POLL_SLOW_MS),
    staleTime: stale(at),
    placeholderData: keepPreviousData,
  });

export const resourceDetailQuery = (uid: string, at: string | null) =>
  queryOptions({
    queryKey: ["resource", uid, at] as const,
    queryFn: ({ signal }) => api.resource(uid, { at: opt(at) }, signal),
    refetchInterval: poll(at, POLL_FAST_MS),
    staleTime: stale(at),
    // 다른 리소스로 옮길 때 앞 리소스 내용을 잠깐이라도 보여 주면 헷갈리므로, 같은 uid 일 때만 이전 값을 쓴다.
    placeholderData: (prev) => (prev?.resource.uid === uid ? prev : undefined),
    retry: (count, err) => !(err instanceof Error && "status" in err && err.status === 404) && count < 1,
  });

export const graphQuery = (namespace: string | null, at: string | null, problemsOnly: boolean) =>
  queryOptions({
    queryKey: ["graph", namespace, at, problemsOnly] as const,
    queryFn: ({ signal }) =>
      api.graph(
        { namespace: opt(namespace), at: opt(at), status: problemsOnly ? PROBLEM_STATUSES : undefined },
        signal,
      ),
    refetchInterval: poll(at, POLL_FAST_MS),
    staleTime: stale(at),
    placeholderData: keepPreviousData,
  });

export const eventsQuery = (p: { namespace: string | null; at: string | null; severity: Severity | null; limit?: number }) =>
  infiniteQueryOptions({
    queryKey: ["events", p.namespace, p.at, p.severity, p.limit ?? FEED_PAGE_SIZE] as const,
    queryFn: ({ signal, pageParam }) =>
      api.events(
        {
          namespace: opt(p.namespace),
          to: opt(p.at),
          severity: p.severity ?? undefined,
          limit: p.limit ?? FEED_PAGE_SIZE,
          cursor: pageParam,
        },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: poll(p.at, POLL_FAST_MS),
    staleTime: stale(p.at),
    placeholderData: keepPreviousData,
  });

export const changesQuery = (p: { namespace: string | null; at: string | null; onlyStatus: boolean; limit?: number }) =>
  infiniteQueryOptions({
    queryKey: ["changes", p.namespace, p.at, p.onlyStatus, p.limit ?? FEED_PAGE_SIZE] as const,
    queryFn: ({ signal, pageParam }) =>
      api.changes(
        {
          namespace: opt(p.namespace),
          to: opt(p.at),
          onlyStatus: p.onlyStatus,
          limit: p.limit ?? FEED_PAGE_SIZE,
          cursor: pageParam,
        },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: poll(p.at, POLL_FAST_MS),
    staleTime: stale(p.at),
    placeholderData: keepPreviousData,
  });

/** from/to 가 10초마다 움직이므로 키가 곧 갱신 주기다. 이전 막대를 그대로 두고 새 값으로 바꾼다. */
export const timelineQuery = (namespace: string | null, from: string, to: string, buckets: number) =>
  queryOptions({
    queryKey: ["timeline", namespace, from, to, buckets] as const,
    queryFn: ({ signal }) => api.timeline({ namespace: opt(namespace), from, to, buckets }, signal),
    staleTime: 60_000,
    gcTime: 30_000,
    placeholderData: keepPreviousData,
  });
