import {
  infiniteQueryOptions,
  keepPreviousData,
  queryOptions,
} from "@tanstack/react-query";
import { api, type ReachTarget } from "./client";
import type {
  AuditFilter,
  SIEMAlertFilter,
  SIEMEventFilter,
  CatalogObject,
  CatalogObjectsParams,
  Kind,
  Resource,
  ResourceRef,
  Severity,
} from "./types";
import { unresolvedOwners } from "../lib/problems";
import { getRefresh, pollInterval } from "../lib/refresh";
import { hasMatch, type SearchMatch } from "../lib/search";
import { PROBLEM_STATUSES } from "../lib/status";

// LIVE 일 때의 갱신 주기는 상단 바의 설정(lib/refresh.ts) 하나에서 나온다.
// 함수로 넘겨서, 설정이 바뀌면 다음 계산 때 바로 반영되게 한다. 과거 시점(at)과 "끔" 은 false.
const fast = (at: string | null) => () =>
  pollInterval(getRefresh(), at, "fast");
const slow = (at: string | null) => () =>
  pollInterval(getRefresh(), at, "slow");
// 과거 시점의 답은 바뀌지 않으므로 다시 받을 필요가 없다.
// 탭을 오가거나 화면을 옮길 때 한꺼번에 다시 받지 않게, 갱신 주기와 비슷하게 둔다.
const stale = (at: string | null) => (at === null ? 15_000 : Infinity);
// 쪽을 여러 개 불러온 피드는 갱신 때 그 쪽들을 차례로 모두 다시 받는다. 첫 쪽만 볼 때만 저절로 갱신한다.
const feedPoll =
  (at: string | null) =>
  (q: { state: { data?: { pages: unknown[] } } }): number | false =>
    (q.state.data?.pages.length ?? 0) > 1 ? false : fast(at)();
const opt = (v: string | null) => v ?? undefined;

export const RESOURCE_PAGE_SIZE = 2000;
/** 목록 한 번에 받는 최대 쪽수 (2000 × 3 = 6000개). 넘으면 잘렸다고 알린다. 예전 서버는 쪽을 500 으로 자르므로 그때는 쪽을 더 넘긴다. */
export const RESOURCE_MAX_PAGES = 12;
const RESOURCE_MAX_ITEMS = 6000;
export const FEED_PAGE_SIZE = 100;

export interface AllResources {
  at: string;
  items: Resource[];
  total: number;
  truncated: boolean;
}

/** 로그인 상태. 세션이 끝난 것은 다른 API 의 401 로 알게 된다 (main.tsx). */
export const meQuery = () =>
  queryOptions({
    queryKey: ["me"] as const,
    queryFn: ({ signal }) => api.me(signal),
    staleTime: 300_000,
    retry: false,
  });

/** 권한 화면의 질의. 변경한 뒤 ["access"] 를 통째로 다시 받는다. */
export const accessMeQuery = () =>
  queryOptions({
    queryKey: ["access", "me"] as const,
    queryFn: ({ signal }) => api.accessMe(signal),
    staleTime: 30_000,
    retry: false,
  });

/** 채널 목록과 읽지 않은 수. 메뉴에 늘 떠 있으므로 천천히 다시 받는다. 로그인을 쓰지 않으면 없다. */
export const channelsQuery = () =>
  queryOptions({
    queryKey: ["channels"] as const,
    queryFn: ({ signal }) => api.channels(signal),
    staleTime: 10_000,
    refetchInterval: 30_000,
    retry: false,
  });

// 제안 목록: 키를 channels 아래에 두어 버튼을 누른 뒤 채널과 함께 새로 읽는다
export const proposalsQuery = () =>
  queryOptions({
    queryKey: ["channels", "proposals"] as const,
    queryFn: ({ signal }) => api.proposals(signal),
    staleTime: 10_000,
    refetchInterval: 30_000,
    retry: false,
  });

export const roomAccessQuery = () =>
  queryOptions({
    queryKey: ["channels", "room-access"] as const,
    queryFn: ({ signal }) => api.roomAccess(signal),
    staleTime: 60_000,
    retry: false,
  });

export const channelMessagesQuery = (id: string, firing = false) =>
  queryOptions({
    queryKey: ["channels", id, "messages", firing] as const,
    queryFn: ({ signal }) => api.channelMessages(id, 0, firing, signal),
    staleTime: 2_000,
    refetchInterval: 5_000,
    retry: false,
  });

// 수정안: 키를 channels 아래에 두어 진행 글의 버튼을 누른 뒤 함께 새로 읽는다
export const fixesQuery = (open: boolean, namespace = "") =>
  queryOptions({
    queryKey: ["channels", "fixes", open, namespace] as const,
    queryFn: ({ signal }) => api.fixes({ open, namespace }, signal),
    staleTime: 5_000,
    refetchInterval: 15_000,
    retry: false,
  });
// 리소스 상세: 그 리소스를 대상으로 한 수정안 (로그인하지 않았거나 못 보면 빈 것처럼)
export const targetFixesQuery = (
  kind: string,
  namespace: string,
  name: string,
) =>
  queryOptions({
    queryKey: ["channels", "fixes", "target", kind, namespace, name] as const,
    queryFn: ({ signal }) => api.fixes({ kind, namespace, name }, signal),
    staleTime: 15_000,
    retry: false,
  });
export const fixQuery = (id: string) =>
  queryOptions({
    queryKey: ["channels", "fix", id] as const,
    queryFn: ({ signal }) => api.fix(id, signal),
    staleTime: 2_000,
    refetchInterval: 5_000,
    retry: false,
  });
// PR 상태는 GitHub 를 읽으므로 드물게 (서버도 1분 기억한다)
/** PR 의 바뀐 파일·줄 댓글·차례. 화면을 보는 동안 30초마다 새로 읽는다 (backend 가 1분 기억). */
export const fixReviewQuery = (id: string) =>
  queryOptions({
    queryKey: ["channels", "fix-review", id] as const,
    queryFn: ({ signal }) => api.fixReview(id, signal),
    staleTime: 20_000,
    refetchInterval: 30_000,
    retry: false,
  });

/** 초안 논의. 함께 보는 동안 새 댓글이 곧 보이게 한다. */
export const fixTalkQuery = (id: string) =>
  queryOptions({
    queryKey: ["channels", "fix-talk", id] as const,
    queryFn: ({ signal }) => api.fixTalk.get(id, signal),
    staleTime: 2_000,
    refetchInterval: 5_000,
    retry: false,
  });
/** 새 글이 있는 수정안 수 (메뉴). 옛 서버에는 없다: 그러면 숫자를 붙이지 않는다. */
export const fixNewsQuery = () =>
  queryOptions({
    queryKey: ["channels", "fix-news"] as const,
    queryFn: ({ signal }) => api.fixTalk.news(signal),
    staleTime: 10_000,
    refetchInterval: 30_000,
    retry: false,
  });
export const fixPeopleQuery = (id: string, q: string) =>
  queryOptions({
    queryKey: ["channels", "fix-people", id, q] as const,
    queryFn: ({ signal }) => api.fixTalk.people(id, q, signal),
    staleTime: 10_000,
    retry: false,
  });

export const fixPullQuery = (id: string) =>
  queryOptions({
    queryKey: ["channels", "fix-pull", id] as const,
    queryFn: ({ signal }) => api.fixPull(id, signal),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
  });

export const channelHooksQuery = (channel: string) =>
  queryOptions({
    queryKey: ["channels", "hooks", channel] as const,
    queryFn: ({ signal }) => api.channelHooks(channel, signal),
    staleTime: 10_000,
    retry: false,
  });

export const apiTokensQuery = (user: string) =>
  queryOptions({
    queryKey: ["access", "tokens", user] as const,
    queryFn: ({ signal }) => api.apiTokens(user, signal),
    staleTime: 10_000,
    retry: false,
  });

export const chatLinksQuery = () =>
  queryOptions({
    queryKey: ["access", "chat-links"] as const,
    queryFn: ({ signal }) => api.chatLinks(signal),
    staleTime: 10_000,
    retry: false,
  });

export const accessDirectoryQuery = () =>
  queryOptions({
    queryKey: ["access", "directory"] as const,
    queryFn: ({ signal }) => api.accessDirectory(signal),
    staleTime: 10_000,
    retry: false,
  });

export const clustersQuery = () =>
  queryOptions({
    queryKey: ["access", "clusters"] as const,
    queryFn: ({ signal }) => api.clusters(signal),
    staleTime: 30_000,
    retry: false,
  });

/** 내 GitHub 계정. ["access"] 아래라 잇기·끊기(useChange) 뒤 다시 받는다. */
export const githubMeQuery = () =>
  queryOptions({
    queryKey: ["access", "github-me"] as const,
    queryFn: ({ signal }) => api.githubMe(signal),
    staleTime: 60_000,
    retry: false,
  });

export const githubQuery = () =>
  queryOptions({
    queryKey: ["access", "github"] as const,
    queryFn: ({ signal }) => api.github(signal),
    staleTime: 30_000,
    retry: false,
  });

export const accessBinderQuery = () =>
  queryOptions({
    queryKey: ["access", "binder"] as const,
    queryFn: ({ signal }) => api.accessBinder(signal),
    staleTime: 10_000,
    retry: false,
  });

export const accessRequestsQuery = () =>
  queryOptions({
    queryKey: ["access", "requests"] as const,
    queryFn: ({ signal }) => api.accessRequests(signal),
    staleTime: 10_000,
    retry: false,
  });

export const siemAlertsQuery = (f: SIEMAlertFilter) =>
  infiniteQueryOptions({
    queryKey: ["siem", "alerts", f] as const,
    queryFn: ({ signal, pageParam }) => api.siemAlerts(f, pageParam, signal),
    placeholderData: keepPreviousData,
    initialPageParam: 0,
    getNextPageParam: (last) => last.next || undefined,
    retry: false,
  });

export const siemAlertQuery = (id: number) =>
  queryOptions({
    queryKey: ["siem", "alert", id] as const,
    queryFn: ({ signal }) => api.siemAlert(id, signal),
    retry: false,
  });

export const siemEventsQuery = (f: SIEMEventFilter) =>
  infiniteQueryOptions({
    queryKey: ["siem", "events", f] as const,
    queryFn: ({ signal, pageParam }) => api.siemEvents(f, pageParam, signal),
    placeholderData: keepPreviousData,
    initialPageParam: 0,
    getNextPageParam: (last) => last.next || undefined,
    retry: false,
  });

export const costQuery = (namespace: string | null) =>
  queryOptions({
    queryKey: ["cost", namespace] as const,
    queryFn: ({ signal }) => api.cost({ namespace: opt(namespace) }, signal),
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  });

export const siemSummaryQuery = () =>
  queryOptions({
    queryKey: ["siem", "summary"] as const,
    queryFn: ({ signal }) => api.siemSummary(signal),
    refetchInterval: 30_000,
    retry: false,
  });

export const siemSettingsQuery = () =>
  queryOptions({
    queryKey: ["siem", "settings"] as const,
    queryFn: ({ signal }) => api.siemSettings(signal),
    retry: false,
  });

export const siemRulesQuery = () =>
  queryOptions({
    queryKey: ["siem", "rules"] as const,
    queryFn: ({ signal }) => api.siemRules(signal),
    retry: false,
  });

/** 감사 기록 요약 (from 은 분 단위로 맞춰 넘긴다) */
export const auditSummaryQuery = (from: string) =>
  queryOptions({
    queryKey: ["access", "audit", "summary", from] as const,
    queryFn: ({ signal }) => api.auditSummary(from, signal),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: false,
  });

/** 규칙 조건 칸의 제안 값 */
export const siemRuleFieldsQuery = () =>
  queryOptions({
    queryKey: ["siem", "ruleFields"] as const,
    queryFn: ({ signal }) => api.siemRuleFields(signal),
    staleTime: 5 * 60_000,
    retry: false,
  });

export const accessAuditQuery = (f: AuditFilter) =>
  infiniteQueryOptions({
    queryKey: ["access", "audit", f] as const,
    queryFn: ({ signal, pageParam }) => api.accessAudit(f, pageParam, signal),
    placeholderData: keepPreviousData,
    initialPageParam: 0,
    getNextPageParam: (last) => last.next || undefined,
    retry: false,
  });

export const questionAuditQuery = (f: { q: string; from: string }) =>
  infiniteQueryOptions({
    queryKey: ["access", "audit", "questions", f] as const,
    queryFn: ({ signal, pageParam }) => api.questionAudit(f, pageParam, signal),
    placeholderData: keepPreviousData,
    initialPageParam: 0,
    getNextPageParam: (last) => last.next || undefined,
    retry: false,
  });

export const metaQuery = (at: string | null) =>
  queryOptions({
    queryKey: ["meta"] as const,
    queryFn: ({ signal }) => api.meta(signal),
    refetchInterval: slow(at),
    staleTime: 10_000,
    placeholderData: keepPreviousData,
  });

/** 목록에 보여 줄 Pod 마다의 최근 15분. 과거 시점에는 묻지 않는다. */
export const podUsageQuery = (
  namespace: string | null,
  at: string | null,
  enabled: boolean,
) =>
  queryOptions({
    queryKey: ["podUsage", namespace] as const,
    queryFn: ({ signal }) => api.podUsage(opt(namespace), signal),
    enabled: enabled && at === null,
    refetchInterval: slow(at),
    staleTime: 10_000,
    placeholderData: keepPreviousData,
  });

/** Pod 하나나 워크로드가 만든 Pod 들의 사용량. 기간을 바꾸는 동안만 전의 그림을 남긴다 (다른 리소스의 값은 남기지 않는다). */
export const resourceUsageQuery = (
  uid: string,
  at: string | null,
  minutes: number,
) =>
  queryOptions({
    queryKey: ["resourceUsage", uid, at, minutes] as const,
    queryFn: ({ signal }) => api.resourceUsage(uid, minutes, opt(at), signal),
    refetchInterval: slow(at),
    staleTime: stale(at),
    placeholderData: (prev, q) =>
      q?.queryKey[1] === uid && q.queryKey[2] === at ? prev : undefined,
  });

/** 노드의 현재 사용량. 과거 시점을 보는 중에는 묻지 않는다 (현재 값뿐이다). */
export const nodeHistoryQuery = (minutes: number, enabled: boolean) =>
  queryOptions({
    queryKey: ["nodeHistory", minutes] as const,
    queryFn: ({ signal }) => api.nodeHistory(minutes, signal),
    enabled,
    refetchInterval: 60_000,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

export const nodeUsageQuery = (at: string | null, enabled: boolean) =>
  queryOptions({
    queryKey: ["nodeUsage"] as const,
    queryFn: ({ signal }) => api.nodeUsage(signal),
    enabled: enabled && at === null,
    refetchInterval: slow(at),
    staleTime: 10_000,
  });

/** PVC 사용량 (kubelet 지표, Prometheus 가 있을 때만). 지금만 있다 */
export const volumeUsageQuery = (namespace: string | null, at: string | null, enabled: boolean) =>
  queryOptions({
    queryKey: ["volumeUsage", namespace] as const,
    queryFn: ({ signal }) => api.volumeUsage(namespace, signal),
    enabled: enabled && at === null,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });

/** 전체 종류. 에이전트가 10분마다 다시 읽으므로 자주 묻지 않는다. */
export const catalogKindsQuery = () =>
  queryOptions({
    queryKey: ["catalogKinds"] as const,
    queryFn: ({ signal }) => api.catalogKinds(signal),
    refetchInterval: () => (getRefresh() === "off" ? false : 60_000),
    staleTime: 30_000,
  });

/** 한 종류의 목록, 또는 (resource 가 없으면) 모든 종류에서 이름으로 찾은 것. 갱신할 때는 이미 불러온 쪽을 모두 다시 받아, 펼친 목록이 줄지 않는다. */
export const catalogObjectsQuery = (p: {
  group: string | null;
  resource: string | null;
  namespace: string | null;
  q: string;
}) =>
  infiniteQueryOptions({
    queryKey: [
      "catalogObjects",
      p.group,
      p.resource,
      p.namespace,
      p.q,
    ] as const,
    queryFn: ({ signal, pageParam }) =>
      api.catalogObjects(
        {
          group: opt(p.group),
          resource: opt(p.resource),
          namespace: opt(p.namespace),
          q: p.q,
          limit: FEED_PAGE_SIZE,
          cursor: pageParam,
        },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: () => (getRefresh() === "off" ? false : 300_000),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });

/** 이름을 고르거나, 권한의 범위에 지금 무엇이 있는지 볼 때 쓴다. 내가 볼 수 있는 것만 나온다. */
export const catalogMatchQuery = (p: CatalogObjectsParams, enabled: boolean) =>
  queryOptions({
    queryKey: ["catalogMatch", p] as const,
    queryFn: ({ signal }) => api.catalogObjects(p, signal),
    enabled,
    staleTime: 30_000,
  });

/** 내 최근 터미널 (kubectl, 노드 셸, Pod 터미널). */
export const terminalSessionsQuery = () =>
  queryOptions({
    queryKey: ["terminalSessions"] as const,
    queryFn: ({ signal }) => api.terminalSessions(signal),
    staleTime: 10_000,
  });

/** 내 세션 하나에서 친 명령과 요청. */
export const terminalSessionLinesQuery = (session: string) =>
  queryOptions({
    queryKey: ["terminalSessions", session] as const,
    queryFn: ({ signal }) => api.terminalSessionLines(session, signal),
    staleTime: 10_000,
  });

export const clusterInfoQuery = (at: string | null) =>
  queryOptions({
    queryKey: ["clusterInfo", at] as const,
    queryFn: ({ signal }) => api.clusterInfo({ at: opt(at) }, signal),
    refetchInterval: slow(at),
    staleTime: stale(at),
    placeholderData: keepPreviousData,
  });

/** 설치한 CRD 전부. 수백 개라서 끝까지 받는다. */
export const crdsQuery = () =>
  queryOptions({
    queryKey: ["crds"] as const,
    queryFn: async ({ signal }) => {
      const out: CatalogObject[] = [];
      let cursor: string | undefined;
      do {
        const page = await api.catalogObjects(
          {
            group: "apiextensions.k8s.io",
            resource: "customresourcedefinitions",
            limit: FEED_PAGE_SIZE,
            cursor,
          },
          signal,
        );
        out.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor && out.length < 5000);
      return out;
    },
    refetchInterval: () => (getRefresh() === "off" ? false : 300_000),
    staleTime: 60_000,
  });

/** 지금 기준만 있다 (과거 시점이면 쓰지 않는다) */
export const rbacUsageQuery = () =>
  queryOptions({
    queryKey: ["security", "rbac-usage"] as const,
    queryFn: ({ signal }) => api.rbacUsage(signal),
    staleTime: 5 * 60_000,
    retry: false,
  });

export const rbacQuery = (namespace: string | null, at: string | null) =>
  queryOptions({
    queryKey: ["security", "rbac", namespace, at] as const,
    queryFn: ({ signal }) =>
      api.rbac({ namespace: opt(namespace), at: opt(at) }, signal),
    refetchInterval: slow(at),
    staleTime: stale(at),
    retry: false,
  });

export const quarantineQuery = (namespace: string | null, at: string | null) =>
  queryOptions({
    queryKey: ["security", "quarantine", namespace, at] as const,
    queryFn: ({ signal }) =>
      api.quarantine({ namespace: opt(namespace), at: opt(at) }, signal),
    refetchInterval: slow(at),
    staleTime: stale(at),
    retry: false,
  });

/** 런타임 판단: 고른 시점(없으면 지금)까지 24시간 */
/** 선택 연동(Tetragon, Hubble, Istio …)이 켜졌는지. 설치 때 정해지므로 자주 읽지 않는다. */
export const integrationsQuery = () =>
  queryOptions({
    queryKey: ["integrations"] as const,
    queryFn: ({ signal }) => api.integrations(signal),
    staleTime: 10 * 60_000,
  });

export const runtimeQuery = (namespace: string | null, at: string | null) =>
  queryOptions({
    queryKey: ["security", "runtime", namespace, at] as const,
    queryFn: ({ signal }) =>
      api.runtimeJudged({ namespace: opt(namespace), to: opt(at) }, signal),
    refetchInterval: slow(at),
    staleTime: stale(at),
    retry: false,
  });

export const securityQuery = (namespace: string | null, at: string | null) =>
  queryOptions({
    queryKey: ["security", namespace, at] as const,
    queryFn: ({ signal }) =>
      api.security({ namespace: opt(namespace), at: opt(at) }, signal),
    refetchInterval: slow(at),
    staleTime: stale(at),
  });

/** 정책으로 계산한 통신 가능 여부. uid 를 바꾸는 동안 앞의 그림을 남긴다. */
export const reachQuery = (
  namespace: string | null,
  uid: string,
  at: string | null,
) =>
  queryOptions({
    queryKey: ["reach", namespace, uid, at] as const,
    queryFn: ({ signal }) =>
      api.reach(
        { namespace: opt(namespace), uid: uid || undefined, at: opt(at) },
        signal,
      ),
    refetchInterval: slow(at),
    staleTime: stale(at),
    placeholderData: keepPreviousData,
  });

export interface ReachRequest {
  from: string;
  to: string;
  port: string;
  protocol: string;
}
export const reachCheckQuery = (r: ReachRequest, at: string | null) =>
  queryOptions({
    queryKey: ["reach-check", r, at] as const,
    queryFn: ({ signal }) =>
      api.reachCheck(
        {
          from: r.from,
          to: r.to,
          port: r.port || undefined,
          protocol: r.protocol,
          at: opt(at),
        },
        signal,
      ),
    enabled: r.from !== "" && r.to !== "",
    refetchInterval: slow(at),
    staleTime: stale(at),
    retry: false,
  });

export const reachMatrixQuery = (namespace: string | null, at: string | null) =>
  queryOptions({
    queryKey: ["reach-matrix", namespace, at] as const,
    queryFn: ({ signal }) =>
      api.reachMatrix({ namespace: opt(namespace), at: opt(at) }, signal),
    refetchInterval: slow(at),
    staleTime: stale(at),
  });

export const reachTestQuery = (
  p: { from: string[]; targets: ReachTarget[]; yaml?: string },
  at: string | null,
) =>
  queryOptions({
    queryKey: ["reach-test", p, at] as const,
    queryFn: ({ signal }) => api.reachTest({ ...p, at: opt(at) }, signal),
    enabled: p.targets.length > 0 && p.from.length > 0,
    refetchInterval: slow(at),
    staleTime: stale(at),
    retry: false,
  });

/** 지난 7일의 네트워크 정책 변경 */
export const policyChangesQuery = (
  namespace: string | null,
  at: string | null,
) =>
  queryOptions({
    queryKey: ["policy-changes", namespace, at] as const,
    queryFn: ({ signal }) =>
      api.policyChanges({ namespace: opt(namespace), at: opt(at) }, signal),
    refetchInterval: slow(at),
    staleTime: stale(at),
  });

export const policyChangeImpactQuery = (uid: string, at: string) =>
  queryOptions({
    queryKey: ["policy-change-impact", uid, at] as const,
    queryFn: ({ signal }) => api.policyChangeImpact({ uid, at }, signal),
    staleTime: Infinity,
  });

export const pathsQuery = (uid: string, at: string | null) =>
  queryOptions({
    queryKey: ["paths", uid, at] as const,
    queryFn: ({ signal }) => api.paths(uid, { at: opt(at) }, signal),
    refetchInterval: slow(at),
    staleTime: stale(at),
  });

export const schedulingQuery = (uid: string, at: string | null) =>
  queryOptions({
    queryKey: ["scheduling", uid, at] as const,
    queryFn: ({ signal }) => api.scheduling(uid, { at: opt(at) }, signal),
    refetchInterval: slow(at),
    staleTime: stale(at),
  });

/** 클러스터 한눈에: 클러스터마다 따로 조회한다 (고른 클러스터와 관계없다). 빈 값은 자기 클러스터. */
export const clusterGlanceQuery = (cluster: string) =>
  queryOptions({
    queryKey: ["clusterGlance", cluster] as const,
    queryFn: async ({ signal }) => {
      const [meta, ns] = await Promise.all([
        api.metaOf(cluster, signal),
        api.namespacesOf(cluster, signal),
      ]);
      return { meta, namespaces: ns.items };
    },
    refetchInterval: 30_000,
    retry: false,
  });

export const namespacesQuery = (at: string | null) =>
  queryOptions({
    queryKey: ["namespaces", at] as const,
    queryFn: ({ signal }) => api.namespaces({ at: opt(at) }, signal),
    refetchInterval: slow(at),
    staleTime: stale(at),
    placeholderData: keepPreviousData,
  });

export const resourcesQuery = (
  namespace: string | null,
  at: string | null,
  match: SearchMatch = {},
) =>
  queryOptions({
    queryKey: hasMatch(match)
      ? (["resources", namespace, at, match] as const)
      : (["resources", namespace, at] as const),
    queryFn: async ({ signal }): Promise<AllResources> => {
      const items: Resource[] = [];
      let cursor: string | undefined;
      let total = 0;
      let usedAt = "";
      // 첫 쪽이 돌려준 at 으로 나머지 쪽을 고정해, LIVE 에서도 쪽 사이에 상태가 어긋나지 않게 한다.
      let pinnedAt = opt(at);
      for (let page = 0; page < RESOURCE_MAX_PAGES; page += 1) {
        const res = await api.resources(
          {
            namespace: opt(namespace),
            at: pinnedAt,
            limit: RESOURCE_PAGE_SIZE,
            cursor,
            ...match,
          },
          signal,
        );
        if (page === 0) {
          usedAt = res.at;
          total = res.total;
          pinnedAt = res.at;
        }
        items.push(...res.items);
        if (res.nextCursor === null)
          return { at: usedAt, items, total, truncated: false };
        if (items.length >= RESOURCE_MAX_ITEMS) break;
        cursor = res.nextCursor;
      }
      return { at: usedAt, items, total, truncated: true };
    },
    // 목록 전체를 다시 받으므로 느린 주기로 갱신한다.
    refetchInterval: slow(at),
    staleTime: stale(at),
    placeholderData: keepPreviousData,
  });

/** 리소스 표: 한 종류 전부. 종류는 서버에서 거르고, 검색·상태 필터·정렬은 받은 뒤에 한다. */
export const kindResourcesQuery = (
  kind: Kind,
  namespace: string | null,
  at: string | null,
  match: SearchMatch = {},
) =>
  queryOptions({
    queryKey: hasMatch(match)
      ? (["resources", "kind", kind, namespace, at, match] as const)
      : (["resources", "kind", kind, namespace, at] as const),
    queryFn: async ({ signal }): Promise<AllResources> => {
      const items: Resource[] = [];
      let cursor: string | undefined;
      let total = 0;
      let usedAt = "";
      let pinnedAt = opt(at);
      for (let page = 0; page < RESOURCE_MAX_PAGES; page += 1) {
        const res = await api.resources(
          {
            namespace: opt(namespace),
            kind: [kind],
            at: pinnedAt,
            limit: RESOURCE_PAGE_SIZE,
            cursor,
            ...match,
          },
          signal,
        );
        if (page === 0) {
          usedAt = res.at;
          total = res.total;
          pinnedAt = res.at;
        }
        items.push(...res.items);
        if (res.nextCursor === null)
          return { at: usedAt, items, total, truncated: false };
        if (items.length >= RESOURCE_MAX_ITEMS) break;
        cursor = res.nextCursor;
      }
      return { at: usedAt, items, total, truncated: true };
    },
    // 목록 전체를 다시 받으므로 느린 주기로 갱신한다.
    refetchInterval: slow(at),
    staleTime: stale(at),
    placeholderData: keepPreviousData,
  });

export interface KindCount {
  total: number;
  problems: number;
}

/**
 * 리소스 표의 종류 탭에 쓰는 개수. 종류마다 limit=1 로 total 만 읽고,
 * 문제 개수는 묶음 전체를 문제 상태로 한 번 물어 종류별로 센다.
 * scopes: 네임스페이스 필터를 받는 종류와 받지 않는(클러스터 범위) 종류를 나눠서 넘긴다.
 */
export const kindCountsQuery = (
  scopes: ReadonlyArray<{ kinds: readonly Kind[]; namespace: string | null }>,
  at: string | null,
) =>
  queryOptions({
    queryKey: [
      "resources",
      "counts",
      scopes.map((s) => `${s.namespace ?? ""}:${s.kinds.join(",")}`).join("|"),
      at,
    ] as const,
    queryFn: async ({ signal }): Promise<Array<[Kind, KindCount]>> => {
      const out = new Map<Kind, KindCount>();
      // 범위마다 따로 기다리지 않고 한꺼번에 묻는다. LIVE 면 각 요청이 거의 같은 순간을 본다.
      const pinned = opt(at);
      const parts = await Promise.all(
        scopes.filter((scope) => scope.kinds.length > 0).map(async (scope) => {
        const [bad, totals] = await Promise.all([
          api.resources(
            {
              namespace: opt(scope.namespace),
              kind: scope.kinds,
              status: PROBLEM_STATUSES,
              at: pinned,
              limit: RESOURCE_PAGE_SIZE,
            },
            signal,
          ),
          Promise.all(
          scope.kinds.map((kind) =>
            api.resources(
              {
                namespace: opt(scope.namespace),
                kind: [kind],
                at: pinned,
                limit: 1,
              },
              signal,
            ),
          ),
          ),
        ]);
        return { scope, bad, totals };
        }),
      );
      for (const { scope, bad, totals } of parts) {
        scope.kinds.forEach((kind, i) =>
          out.set(kind, { total: totals[i]?.total ?? 0, problems: 0 }),
        );
        for (const r of bad.items) {
          const c = out.get(r.kind);
          if (c) c.problems += 1;
        }
      }
      return [...out.entries()];
    },
    refetchInterval: slow(at),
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
      const first = await api.resources(
        {
          namespace: opt(namespace),
          at: opt(at),
          status: PROBLEM_STATUSES,
          limit: RESOURCE_PAGE_SIZE,
        },
        signal,
      );
      const pinned = first.at;
      const owners = unresolvedOwners(first.items).slice(0, OWNER_LOOKUP_LIMIT);
      const ancestors: Array<[string, ResourceRef[]]> = [];
      // 한꺼번에 묻는다 (상한 OWNER_LOOKUP_LIMIT). 차례로 기다리면 개요의 첫 카드가 그만큼 늦게 뜬다.
      {
        const batch = owners;
        const results = await Promise.all(
          batch.map((uid) =>
            api.resource(uid, { at: pinned }, signal).then(
              (d) =>
                d.owners.map((o): ResourceRef => ({
                  uid: o.uid,
                  kind: o.kind,
                  namespace: o.namespace,
                  name: o.name,
                })),
              () => [] as ResourceRef[], // 수집하지 않는 종류의 소유자면 404 — 직속 소유자로 묶는다
            ),
          ),
        );
        batch.forEach((uid, j) => ancestors.push([uid, results[j] ?? []]));
      }
      return {
        at: first.at,
        items: first.items,
        total: first.total,
        ancestors,
      };
    },
    refetchInterval: slow(at),
    staleTime: stale(at),
    placeholderData: keepPreviousData,
  });

/** 문제가 시작된 시각과, 문제가 있는 리소스를 함께 쓰는 워크로드. */
export const problemContextQuery = (
  namespace: string | null,
  at: string | null,
) =>
  queryOptions({
    queryKey: ["problemContext", namespace, at] as const,
    queryFn: ({ signal }) =>
      api.problemContext({ namespace: opt(namespace), at: opt(at) }, signal),
    refetchInterval: slow(at),
    staleTime: stale(at),
  });

export const resourceDetailQuery = (uid: string, at: string | null) =>
  queryOptions({
    queryKey: ["resource", uid, at] as const,
    queryFn: ({ signal }) => api.resource(uid, { at: opt(at) }, signal),
    // 커밋 설명을 아직 받는 중이면 곧 다시 묻는다 (서버는 0.7초만 기다린다)
    refetchInterval: (q) => (q.state.data?.describing ? DESCRIBE_RETRY_MS : fast(at)()),
    staleTime: stale(at),
    // 다른 리소스로 옮길 때 앞 리소스 내용을 잠깐이라도 보여 주면 헷갈리므로, 같은 uid 일 때만 이전 값을 쓴다.
    placeholderData: (prev) => (prev?.resource.uid === uid ? prev : undefined),
    retry: (count, err) =>
      !(err instanceof Error && "status" in err && err.status === 404) &&
      count < 1,
  });

export const graphQuery = (
  namespace: string | null,
  at: string | null,
  problemsOnly: boolean,
) =>
  queryOptions({
    queryKey: ["graph", namespace, at, problemsOnly] as const,
    queryFn: ({ signal }) =>
      api.graph(
        {
          namespace: opt(namespace),
          at: opt(at),
          status: problemsOnly ? PROBLEM_STATUSES : undefined,
        },
        signal,
      ),
    refetchInterval: fast(at),
    staleTime: stale(at),
    placeholderData: keepPreviousData,
  });

export const eventsQuery = (p: {
  namespace: string | null;
  at: string | null;
  severity: Severity | null;
  limit?: number;
}) =>
  infiniteQueryOptions({
    queryKey: [
      "events",
      p.namespace,
      p.at,
      p.severity,
      p.limit ?? FEED_PAGE_SIZE,
    ] as const,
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
    refetchInterval: feedPoll(p.at),
    staleTime: stale(p.at),
    placeholderData: keepPreviousData,
  });

export const changesQuery = (p: {
  namespace: string | null;
  at: string | null;
  onlyStatus: boolean;
  limit?: number;
}) =>
  infiniteQueryOptions({
    queryKey: [
      "changes",
      p.namespace,
      p.at,
      p.onlyStatus,
      p.limit ?? FEED_PAGE_SIZE,
    ] as const,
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
    refetchInterval: feedPoll(p.at),
    staleTime: stale(p.at),
    placeholderData: keepPreviousData,
  });

/** from/to 가 느린 주기마다 움직이므로(lib/refresh.ts 의 timelineNow) 키가 곧 갱신 주기다. 이전 막대를 그대로 두고 새 값으로 바꾼다. */
const MOMENT_LIMIT = 200;

/** 구간 [from, to] 의 경고 이벤트와 상태 변화 (각각 최신 200건까지). from 이 비어 있으면 묻지 않는다. */
export const momentsQuery = (
  namespace: string | null,
  from: string,
  to: string,
) =>
  queryOptions({
    queryKey: ["moments", namespace, from, to] as const,
    queryFn: async ({ signal }) => {
      const p = { namespace: opt(namespace), from, to, limit: MOMENT_LIMIT };
      const [events, changes] = await Promise.all([
        api.events({ ...p, severity: "WARN" }, signal),
        api.changes({ ...p, onlyStatus: true }, signal),
      ]);
      return {
        events: events.items,
        changes: changes.items,
        truncated: events.nextCursor !== null || changes.nextCursor !== null,
      };
    },
    enabled: from !== "",
    staleTime: 30_000,
  });

/** 노드들의 경고 이벤트 (장애 Pod 이 있던 노드). 노드마다 한 번씩 묻고 합친다. */
export const nodeWarningsQuery = (uids: readonly string[], from: string, to: string) =>
  queryOptions({
    queryKey: ["nodeWarnings", uids, from, to] as const,
    queryFn: async ({ signal }) => {
      const pages = await Promise.all(uids.map((uid) => api.events({ uid, from, to, severity: "WARN", limit: 50 }, signal)));
      return pages.flatMap((p) => p.items);
    },
    enabled: uids.length > 0,
    staleTime: 30_000,
  });

export const timelineQuery = (
  namespace: string | null,
  from: string,
  to: string,
  buckets: number,
) =>
  queryOptions({
    queryKey: ["timeline", namespace, from, to, buckets] as const,
    queryFn: ({ signal }) =>
      api.timeline({ namespace: opt(namespace), from, to, buckets }, signal),
    staleTime: 60_000,
    gcTime: 30_000,
    placeholderData: keepPreviousData,
  });

/** 끝이 "지금" 인 구간의 최대 길이: 서버 한도(24시간)에서 시계 차이를 뺀 것. */
export const MAX_LIVE_SPAN_MS = 24 * 3_600_000 - 2 * 60_000;

/**
 * 배포 기록. `live` 는 구간의 끝이 "지금" 인가 — 그럴 때만 전역 갱신 설정을 따르고(느린 묶음), 고정된 과거 구간은 다시 받지 않는다.
 * live 일 때는 to 를 보내지 않아 서버가 지금까지를 돌려주게 하고, 키도 움직이지 않게 한다.
 */
/** 배포 목록이 커밋 설명을 다 받지 못했을 때 다시 묻는 간격 */
const DESCRIBE_RETRY_MS = 2_000;

export const rolloutsQuery = (p: {
  namespace: string | null;
  spanMs: number;
  at: string | null;
}) =>
  queryOptions({
    queryKey: ["rollouts", p.namespace, p.spanMs, p.at] as const,
    queryFn: ({ signal }) => {
      const to = p.at === null ? Date.now() : Date.parse(p.at);
      // 서버는 24시간을 넘는 구간을 거절한다. "지금까지" 는 서버 시계로 끝나므로, 시계 차이만큼 여유를 둔다.
      const span =
        p.at === null ? Math.min(p.spanMs, MAX_LIVE_SPAN_MS) : p.spanMs;
      return api.rollouts(
        {
          namespace: opt(p.namespace),
          from: new Date(to - span).toISOString(),
          to: p.at === null ? undefined : p.at,
        },
        signal,
      );
    },
    // 커밋 설명을 기다리는 중이면 곧 다시 묻는다 (서버가 뒤에서 마친 답을 기억한다)
    refetchInterval: (q) => (q.state.data?.describing ? DESCRIBE_RETRY_MS : slow(p.at)()),
    staleTime: stale(p.at),
    placeholderData: keepPreviousData,
  });

/** 장애 목록. 보는 시점(at)까지 spanMs 동안. 지금을 보면 전역 갱신 설정을 따른다. */
export const incidentsQuery = (p: {
  namespace: string | null;
  spanMs: number;
  at: string | null;
}) =>
  queryOptions({
    queryKey: ["incidents", p.namespace, p.spanMs, p.at] as const,
    queryFn: ({ signal }) => {
      const to = p.at === null ? Date.now() : Date.parse(p.at);
      // 서버는 7일을 넘는 구간을 거절한다. "지금까지" 는 서버 시계로 끝나므로 1분 여유를 둔다.
      const span =
        p.at === null
          ? Math.min(p.spanMs, 7 * 24 * 3_600_000 - 60_000)
          : p.spanMs;
      return api.incidents(
        {
          namespace: opt(p.namespace),
          from: new Date(to - span).toISOString(),
          to: p.at === null ? undefined : p.at,
        },
        signal,
      );
    },
    refetchInterval: slow(p.at),
    staleTime: stale(p.at),
    placeholderData: keepPreviousData,
  });

/** 장애 하나의 근거. 끝난 장애는 바뀌지 않으므로 다시 받지 않는다. */
export const incidentEvidenceQuery = (p: {
  root: string;
  start: string;
  end: string | null;
}) =>
  queryOptions({
    queryKey: ["incidentEvidence", p.root, p.start, p.end] as const,
    queryFn: ({ signal }) => api.incidentEvidence(p, signal),
    refetchInterval: p.end === null ? slow(null) : false,
    staleTime: p.end === null ? stale(null) : Infinity,
  });

/** 재연. `live` 가 아니면(끝이 고정된 구간) 다시 받지 않는다. */
export const storyQuery = (p: {
  uid: string;
  from: string;
  to: string | null;
}) =>
  queryOptions({
    queryKey: ["story", p.uid, p.from, p.to] as const,
    queryFn: ({ signal }) =>
      api.story(p.uid, { from: p.from, to: opt(p.to) }, signal),
    // to 가 null 이면 "지금까지" — 전역 설정의 빠른 묶음을 따른다.
    refetchInterval: fast(p.to),
    staleTime: stale(p.to),
    placeholderData: (prev) =>
      prev?.workload.uid === p.uid ? prev : undefined,
    retry: (count, err) =>
      !(err instanceof Error && "status" in err && err.status === 404) &&
      count < 1,
  });
