import { getCluster } from "../lib/cluster";
import { fetchGet } from "./batch";
import type {
  Kind,
  BotState,
  FixReview,
  ResourceSchema,
  IntegrationList,
  FlowList,
  ApiToken,
  ChatLink,
  ChatLinkCode,
  RoleCheck,
  Channel,
  ChannelHook,
  ChannelMessage,
  Fix,
  FixPull,
  ManifestFacts,
  ChannelRoute,
  RoutePreview,
  RbacUsage,
  FixRequestBody,
  ClusterEntry,
  GitHubMe,
  FixReviewAction,
  FixReviewWrite,
  FixTalk,
  GitHubStatus,
  AccessCheck,
  AccessRequest,
  AccessDirectory,
  AccessMe,
  AccessPreview,
  AuditEntry,
  AuditSummary,
  QuestionAudit,
  AuditFilter,
  SIEMAlert,
  SIEMSettings,
  SIEMSeverity,
  SIEMAlertPost,
  SIEMAlertFilter,
  SIEMEventFilter,
  SIEMEvent,
  SIEMRule,
  SIEMRuleDef,
  SIEMRuleFields,
  SIEMRuleLimits,
  SIEMRulePreview,
  SIEMSummary,
  CostPrice,
  CostReport,
  BinderStatus,
  RbacResponse,
  CatalogKind,
  CatalogObjectsParams,
  CatalogObjectsResponse,
  ConfigEditResult,
  ConfigValue,
  SecretKeys,
  SecretList,
  ClusterInfo,
  CreateResult,
  DeleteResult,
  EditResult,
  FollowEnd,
  PodLogs,
  ResourceYaml,
  WorkloadChange,
  WorkloadChangeResult,
  NodeChange,
  NodeChangeResult,
  DrainRequest,
  DrainResponse,
  NodeLogResult,
  NodeShellResult,
  TerminalOpenResult,
  TerminalSession,
  TerminalSessionLine,
  ChangesParams,
  ChangesResponse,
  EventsParams,
  EventsResponse,
  GraphParams,
  GraphResponse,
  Me,
  Meta,
  NamespacesResponse,
  NodeHistory,
  NodeUsage,
  VolumeUsage,
  UsageResponse,
  ResourceDetailResponse,
  ResourcesParams,
  ResourcesResponse,
  RolloutsParams,
  RolloutsResponse,
  IncidentsResponse,
  IncidentEvidence,
  PathsResponse,
  SchedulingResponse,
  AskAbout,
  PodMessage,
  Proposal,
  QuarantineResponse,
  RuntimeResponse,
  QuarantineStory,
  PolicyChangesResponse,
  ReachCheck,
  ReachImpact,
  ReachMatrix,
  ReachPreview,
  ReachTest,
  ReachMap,
  SecurityResponse,
  StoryResponse,
  TimelineParams,
  TimelineResponse,
  ProblemContext,
} from "./types";

export const API_BASE = "/api/v1";

/** 모든 API 실패가 이 한 가지 타입으로 나온다. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }
}

type QueryValue =
  string | number | boolean | readonly string[] | null | undefined;

/**
 * 질의 문자열을 만든다. undefined / null / "" / 빈 배열은 빼고, 배열은 쉼표로 잇는다.
 * 키를 정렬해 같은 파라미터면 항상 같은 URL 이 나오게 한다.
 */
export function buildQuery(params: Record<string, QueryValue>): string {
  const sp = new URLSearchParams();
  for (const key of Object.keys(params).sort()) {
    const value = params[key];
    if (value === undefined || value === null) continue;
    if (typeof value === "string") {
      if (value !== "") sp.set(key, value);
    } else if (typeof value === "number" || typeof value === "boolean") {
      sp.set(key, String(value));
    } else if (value.length > 0) {
      sp.set(key, value.join(","));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** 오류 응답 본문 `{"error": {"code", "message"}}` 을 ApiError 로 바꾼다. */
export async function toApiError(res: Response): Promise<ApiError> {
  let code = `http_${res.status}`;
  let message = `요청이 실패했습니다 (HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""})`;
  try {
    const body: unknown = await res.json();
    if (isRecord(body) && isRecord(body.error)) {
      if (typeof body.error.code === "string") code = body.error.code;
      if (typeof body.error.message === "string" && body.error.message)
        message = body.error.message;
    }
  } catch {
    // JSON 이 아닌 오류 본문(프록시 502 등)은 기본 메시지를 쓴다.
  }
  return new ApiError(res.status, code, message);
}

async function getJson<T>(
  path: string,
  params: Record<string, QueryValue>,
  signal?: AbortSignal,
): Promise<T> {
  let res: Response;
  try {
    // 다른 클러스터를 골랐으면 조회는 모두 그 클러스터로 (권한 관리 API 는 클러스터와 관계없다).
    const cluster = getCluster();
    // 부른 쪽이 cluster 를 정했으면 그대로 쓴다 (클러스터 한눈에). 빈 값은 자기 클러스터다.
    const all =
      cluster && !path.startsWith("/access/") && params.cluster === undefined
        ? { ...params, cluster }
        : params;
    res = await fetchGet(API_BASE, `${path}${buildQuery(all)}`, signal);
  } catch (err) {
    // 질의가 취소된 것은 오류가 아니다 (TanStack Query 가 처리한다).
    if (isRecord(err) && err.name === "AbortError") throw err;
    throw new ApiError(
      0,
      "network_error",
      "백엔드에 연결하지 못했습니다. 네트워크나 서버 상태를 확인하세요.",
    );
  }
  if (!res.ok) throw await toApiError(res);
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError(
      res.status,
      "invalid_response",
      "서버 응답을 해석하지 못했습니다 (JSON 아님).",
    );
  }
}

async function send(
  method: "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  init?: Pick<RequestInit, "signal" | "cache">,
): Promise<Response> {
  let res: Response;
  try {
    // live 는 자기 클러스터에만 닿는다. 다른 클러스터를 고른 채 부르면 서버가 거절하도록 알린다.
    const cluster = getCluster();
    res = await fetch(
      `${API_BASE}${path}${cluster && path.startsWith("/live/") ? `?cluster=${encodeURIComponent(cluster)}` : ""}`,
      {
        method,
        headers: {
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        ...init,
      },
    );
  } catch {
    throw new ApiError(
      0,
      "network_error",
      "응답을 받지 못했습니다. 처리됐을 수도 있으니 확인한 뒤 다시 시도하세요.",
    );
  }
  if (!res.ok) throw await toApiError(res);
  return res;
}

/** POST 의 주소. 고른 클러스터를 붙인다. */
function withCluster(
  path: string,
  params: Record<string, string> = {},
): string {
  const cluster = getCluster();
  const q = new URLSearchParams({
    ...(cluster ? { cluster } : {}),
    ...params,
  }).toString();
  return q ? `${path}?${q}` : path;
}

export interface ReachTarget {
  host: string;
  /** 0: 정하지 않음 */
  port: number;
  protocol: string;
}

export const api = {
  me: (signal?: AbortSignal) => getJson<Me>("/auth/me", {}, signal),

  /** 자체 로그인: 로그인, 초대받은 계정 만들기, 비밀번호 바꾸기. */
  localAuth: async (
    action: "login" | "setup" | "password",
    body: Record<string, string>,
  ) => {
    await send("POST", `/auth/local/${action}`, body);
  },

  logout: async () => {
    const res = await fetch(`${API_BASE}/auth/logout`, { method: "POST" });
    if (!res.ok) throw await toApiError(res);
  },

  accessMe: (signal?: AbortSignal) =>
    getJson<AccessMe>("/access/me", {}, signal),

  accessDirectory: (signal?: AbortSignal) =>
    getJson<AccessDirectory>("/access/directory", {}, signal),

  accessBinder: (signal?: AbortSignal) =>
    getJson<BinderStatus>("/access/binder", {}, signal),

  /** 자기 클러스터와 등록한 다른 클러스터 (최고 관리자만). */
  clusters: (signal?: AbortSignal) =>
    getJson<{ items: ClusterEntry[] }>("/access/clusters", {}, signal),

  /** GitHub App 연결 상태 (최고 관리자만). fresh 면 GitHub 의 새 답을 기다린다. */
  github: (signal?: AbortSignal, fresh?: boolean) =>
    getJson<GitHubStatus>("/access/github", fresh ? { fresh: "1" } : {}, signal),

  /** 앱 만들기를 시작한다. 받은 action 으로 manifest 를 폼 제출하면 GitHub 가 이어받는다. */
  githubManifest: async (name: string, org: string) => {
    const res = await send(
      "POST",
      "/access/github/manifest",
      org ? { name, org } : { name },
    );
    return (await res.json()) as { action: string; manifest: string };
  },

  /** 내가 이은 GitHub 계정 (누구나). */
  githubMe: (signal?: AbortSignal) =>
    getJson<GitHubMe>("/access/me/github", {}, signal),

  /** GitHub 계정 잇기를 시작한다. 받은 url 로 가면 GitHub 가 허락을 묻고 returnTo 로 돌려보낸다. */
  githubUserLink: async (app: number, returnTo: string) => {
    const res = await send("POST", `/access/me/github/${app}/link`, {
      returnTo,
    });
    return (await res.json()) as { url: string };
  },

  /** 다른 클러스터를 등록한다. 돌려준 키는 다시 볼 수 없다. */
  createCluster: async (id: string) => {
    const res = await send("POST", "/access/clusters", { id });
    return (await res.json()) as { id: string; key: string };
  },

  /** next 가 0 이면 끝이다. */
  auditSummary: (from: string, signal?: AbortSignal) =>
    getJson<AuditSummary>("/access/audit/summary", { from }, signal),

  accessAudit: (f: AuditFilter, before: number, signal?: AbortSignal) =>
    getJson<{ items: AuditEntry[]; next: number }>(
      "/access/audit",
      {
        before: before || undefined,
        q: f.q || undefined,
        type: f.type || undefined,
        outcome: f.outcome || undefined,
        from: f.from || undefined,
        actor: f.actor || undefined,
        session: f.session || undefined,
      },
      signal,
    ),

  /** 보안 관제 경보. next 가 0 이면 끝이다. */
  siemAlerts: (f: SIEMAlertFilter, before: number, signal?: AbortSignal) =>
    getJson<{ items: SIEMAlert[]; next: number }>(
      "/siem/alerts",
      {
        before: before || undefined,
        status: f.status || undefined,
        severity: f.severity || undefined,
      },
      signal,
    ),
  siemAlert: (id: number, signal?: AbortSignal) =>
    getJson<{ alert: SIEMAlert; events: SIEMEvent[]; posts?: SIEMAlertPost[] }>(
      `/siem/alerts/${id}`,
      {},
      signal,
    ),
  setSiemAlert: async (
    id: number,
    body: { status: SIEMAlert["status"]; note: string },
  ) => {
    const res = await send("POST", `/siem/alerts/${id}`, body);
    return (await res.json()) as SIEMAlert;
  },
  siemEvents: (f: SIEMEventFilter, before: number, signal?: AbortSignal) =>
    getJson<{ items: SIEMEvent[]; next: number }>(
      "/siem/events",
      {
        before: before || undefined,
        q: f.q || undefined,
        actor: f.actor || undefined,
        namespace: f.namespace || undefined,
        source: f.source || undefined,
        category: f.category || undefined,
        outcome: f.outcome || undefined,
        severity: f.severity || undefined,
        from: f.from || undefined,
      },
      signal,
    ),
  cost: (params: { namespace?: string; part?: "requests" }, signal?: AbortSignal) =>
    getJson<CostReport>("/cost", params, signal),
  setCostPrice: async (
    p: Omit<CostPrice, "default" | "updatedBy" | "updatedAt">,
  ) => {
    const cluster = getCluster();
    const res = await send(
      "PUT",
      `/cost/price${cluster ? `?cluster=${encodeURIComponent(cluster)}` : ""}`,
      p,
    );
    return (await res.json()) as CostPrice;
  },
  siemSummary: (signal?: AbortSignal) =>
    getJson<SIEMSummary>("/siem/summary", {}, signal),
  siemSettings: (signal?: AbortSignal) =>
    getJson<SIEMSettings>("/siem/settings", {}, signal),
  /** 빈 값은 기본값(SIEM_NOTIFY_SEVERITY)으로 돌린다 */
  setSiemSettings: async (notifyMin: SIEMSeverity | "") =>
    (await send("POST", "/siem/settings", { notifyMin })).json() as Promise<SIEMSettings>,
  siemRules: (signal?: AbortSignal) =>
    getJson<{ items: SIEMRule[] }>("/siem/rules", {}, signal),
  setSiemRule: async (id: string, enabled: boolean) => {
    await send("POST", `/siem/rules/${encodeURIComponent(id)}`, { enabled });
  },
  /** 기준이나 조건을 바꾼다. reset 은 기본 규칙의 기준을 처음 값으로. */
  updateSiemRule: async (
    id: string,
    body: { limits?: SIEMRuleLimits; def?: SIEMRuleDef; reset?: boolean },
  ) => {
    await send("POST", `/siem/rules/${encodeURIComponent(id)}`, body);
  },
  createSiemRule: async (rule: SIEMRuleDef & SIEMRuleLimits) => {
    const res = await send("POST", "/siem/rules", rule);
    return (await res.json()) as { id: string };
  },
  deleteSiemRule: async (id: string) => {
    await send("DELETE", `/siem/rules/${encodeURIComponent(id)}`);
  },
  previewSiemRule: async (rule: SIEMRuleDef & SIEMRuleLimits) => {
    const res = await send("POST", "/siem/rules/preview", rule);
    return (await res.json()) as SIEMRulePreview;
  },
  siemRuleFields: (signal?: AbortSignal) =>
    getJson<SIEMRuleFields>("/siem/rules/fields", {}, signal),

  /** 챗봇 질문 감사. next 가 0 이면 끝이다. */
  questionAudit: (
    f: { q: string; from: string },
    before: number,
    signal?: AbortSignal,
  ) =>
    getJson<{ items: QuestionAudit[]; next: number }>(
      "/access/audit/questions",
      {
        before: before || undefined,
        q: f.q || undefined,
        from: f.from || undefined,
      },
      signal,
    ),

  /** 권한 관리의 변경. path 의 ID 는 부르는 쪽이 인코딩한다. */
  accessChange: async (
    method: "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ) => {
    await send(method, `/access${path}`, body);
  },

  channels: (signal?: AbortSignal) =>
    getJson<{ items: Channel[]; bot?: BotState }>("/channels", {}, signal),

  /** next 가 0 이면 끝이다. */
  channelMessages: (
    id: string,
    before: number,
    firing: boolean,
    signal?: AbortSignal,
  ) =>
    getJson<{ items: ChannelMessage[]; next: number }>(
      `/channels/${encodeURIComponent(id)}/messages`,
      { before: before || undefined, firing: firing ? "true" : undefined },
      signal,
    ),

  /** 채널에서 챗봇에게 묻는다. thread 가 있으면 그 질문에 이어서. 질문 ID 를 돌려준다. */
  channelAsk: async (
    id: string,
    text: string,
    thread: string,
    about?: AskAbout,
  ) => {
    const res = await send(
      "POST",
      `/channels/${encodeURIComponent(id)}/ask`,
      about ? { text, thread, about } : { text, thread },
    );
    return (await res.json()) as { id: number; outside?: string[] | null };
  },
  /** 채널 밖 네임스페이스가 나와 확인을 기다리는 질문을 넘긴다: wide 면 내 권한으로, 아니면 채널 안에서만. 묻는 사람만. */
  channelQuestionScope: async (id: string, question: number, wide: boolean) => {
    await send(
      "POST",
      `/channels/${encodeURIComponent(id)}/questions/${question}/scope`,
      { wide },
    );
  },
  /** 챗봇 글의 버튼을 누른다 (channel.act). 챗봇이 가져가 처리한다. */
  fixes: (
    p: { open?: boolean; namespace?: string; kind?: string; name?: string },
    signal?: AbortSignal,
  ) =>
    getJson<{ items: Fix[] }>(
      "/fixes",
      {
        open: p.open ? "true" : undefined,
        namespace: p.namespace || undefined,
        kind: p.kind || undefined,
        name: p.name || undefined,
      },
      signal,
    ),
  fix: (id: string, signal?: AbortSignal) =>
    getJson<Fix>(`/fixes/${encodeURIComponent(id)}`, {}, signal),
  /** API 서버 OpenAPI 로 만든 종류의 필드 표 (YAML 추천). 이 클러스터에만 닿는다 */
  resourceSchema: (apiVersion: string, kind: string, signal?: AbortSignal) =>
    getJson<ResourceSchema>("/live/schema", { apiVersion, kind }, signal),
  manifestHints: (namespace: string, signal?: AbortSignal) =>
    getJson<ManifestFacts>(
      "/manifest-hints",
      { namespace: namespace || undefined },
      signal,
    ),
  fixReview: (id: string, signal?: AbortSignal) =>
    getJson<FixReview>(`/fixes/${encodeURIComponent(id)}/review`, {}, signal),
  fixPull: (id: string, signal?: AbortSignal) =>
    getJson<FixPull>(`/fixes/${encodeURIComponent(id)}/pull`, {}, signal),
  /** 수정안 버튼을 누른다 (그 채널의 channel.act). 챗봇이 가져가 Slack 진행 글에서 누른 것처럼 처리한다. */
  fixAct: async (id: string, action: string) => {
    await send("POST", `/fixes/${encodeURIComponent(id)}/act`, { action });
  },

  /** 수정안 PR 에 내 GitHub 계정으로 쓴다 (comment·reply·resolve·unresolve·submit·note). */
  fixReviewWrite: async (
    id: string,
    action: FixReviewAction,
    body: FixReviewWrite,
  ) => {
    await send(
      "POST",
      `/fixes/${encodeURIComponent(id)}/review/${action}`,
      body,
    );
  },

  /** 초안 논의: 초대, 댓글, 고른 댓글로 다시 쓰기 */
  fixTalk: {
    get: (id: string, signal?: AbortSignal) =>
      getJson<FixTalk>(`/fixes/${encodeURIComponent(id)}/talk`, {}, signal),
    people: (id: string, q: string, signal?: AbortSignal) =>
      getJson<{ items: { id: string; name: string }[] }>(
        `/fixes/${encodeURIComponent(id)}/people`,
        { q },
        signal,
      ),
    invite: async (id: string, user: string) =>
      void (await send(
        "PUT",
        `/fixes/${encodeURIComponent(id)}/members/${encodeURIComponent(user)}`,
      )),
    uninvite: async (id: string, user: string) =>
      void (await send(
        "DELETE",
        `/fixes/${encodeURIComponent(id)}/members/${encodeURIComponent(user)}`,
      )),
    comment: async (
      id: string,
      body: { body: string; line?: number; draft?: string; parent?: number },
    ) =>
      void (await send(
        "POST",
        `/fixes/${encodeURIComponent(id)}/comments`,
        body,
      )),
    resolve: async (id: string, comment: number, resolved: boolean) =>
      void (await send(
        "PUT",
        `/fixes/${encodeURIComponent(id)}/comments/${comment}/resolved`,
        { resolved },
      )),
    remove: async (id: string, comment: number) =>
      void (await send(
        "DELETE",
        `/fixes/${encodeURIComponent(id)}/comments/${comment}`,
      )),
    news: (signal?: AbortSignal) =>
      getJson<{ fixes: number }>("/fixes/news", {}, signal),
    seen: async (id: string, comment: number, round: number) =>
      void (await send("PUT", `/fixes/${encodeURIComponent(id)}/seen`, {
        comment,
        round,
      })),
    revise: async (id: string, comments: number[]) =>
      void (await send("POST", `/fixes/${encodeURIComponent(id)}/revise`, {
        comments,
      })),
  },

  channelAct: async (id: string, message: number, action: string) => {
    await send(
      "POST",
      `/channels/${encodeURIComponent(id)}/messages/${message}/act`,
      { action },
    );
  },
  channelRead: async (id: string, lastId: number) => {
    await send("POST", `/channels/${encodeURIComponent(id)}/read`, { lastId });
  },

  createChannel: async (body: {
    unit: string;
    name: string;
    description: string;
  }) => {
    const res = await send("POST", "/channels", body);
    return (await res.json()) as { id: string };
  },

  updateChannel: async (
    id: string,
    body: { name: string; description: string; routes: ChannelRoute[] },
  ) => {
    await send("PUT", `/channels/${encodeURIComponent(id)}`, body);
  },

  /** 저장 전에: 이 연결 조건을 지난 7일의 글에 대어 본 수 */
  previewRoutes: async (id: string, routes: ChannelRoute[]) => {
    const res = await send("POST", `/channels/${encodeURIComponent(id)}/routes/preview`, { routes });
    return (await res.json()) as RoutePreview;
  },

  roomAccess: (signal?: AbortSignal) =>
    getJson<{ canAsk: boolean }>("/rooms/access", {}, signal),
  /** 보던 리소스로 묻는다. 그 그래프의 질문방(없으면 만든다)에 질문이 들어간다. */
  roomAsk: async (text: string, about: AskAbout) => {
    const res = await send("POST", "/rooms/ask", { text, about });
    return (await res.json()) as { channel: string; id: number };
  },
  deleteChannel: async (id: string) => {
    await send("DELETE", `/channels/${encodeURIComponent(id)}`);
  },

  /** channel 이 비면 연결 조건으로 나누는 토큰 (최고 관리자). */
  channelHooks: (channel: string, signal?: AbortSignal) =>
    getJson<{ items: ChannelHook[] }>(
      channel
        ? `/channels/${encodeURIComponent(channel)}/hooks`
        : "/channel-hooks",
      {},
      signal,
    ),

  createChannelHook: async (channel: string, name: string, days: number) => {
    const res = await send(
      "POST",
      channel
        ? `/channels/${encodeURIComponent(channel)}/hooks`
        : "/channel-hooks",
      { name, days },
    );
    return (await res.json()) as { token: string; info: ChannelHook };
  },

  revokeChannelHook: async (id: string) => {
    await send("DELETE", `/channel-hooks/${encodeURIComponent(id)}`);
  },

  apiTokens: (user: string, signal?: AbortSignal) =>
    getJson<{ items: ApiToken[] }>(
      `/access/users/${encodeURIComponent(user)}/tokens`,
      {},
      signal,
    ),

  /** 토큰은 이 응답에서 한 번만 받는다. */
  createApiToken: async (user: string, name: string, days: number) => {
    const res = await send(
      "POST",
      `/access/users/${encodeURIComponent(user)}/tokens`,
      { name, days },
    );
    return (await res.json()) as { token: string; info: ApiToken };
  },

  chatLinks: (signal?: AbortSignal) =>
    getJson<{ items: ChatLink[] }>("/chat-links", {}, signal),

  /** 연결 링크가 가리키는 계정. 링크를 쓰지는 않는다. */
  chatLinkCode: (code: string, signal?: AbortSignal) =>
    getJson<ChatLinkCode>("/chat-links/code", { code }, signal),

  /** 연결 링크의 계정을 내 계정에 잇는다. 링크는 이것으로 쓴 것이 된다. */
  claimChatLink: async (code: string) => {
    const res = await send("POST", "/chat-links/claim", { code });
    return (await res.json()) as ChatLink;
  },

  removeChatLink: async (id: string) => {
    await send("DELETE", `/chat-links/${encodeURIComponent(id)}`);
  },

  /** 정책을 주기 전에 하나씩 줄 수 있는지 확인한다. 아무것도 바꾸지 않는다. */
  roleCheck: async (body: {
    id?: string;
    unit: string;
    name: string;
    description: string;
    statements: unknown;
  }) => {
    const res = await send("POST", "/access/roles/check", body);
    return (await res.json()) as RoleCheck;
  },

  assignPreview: async (
    body: { role: string; namespaces: string[]; expires?: string } & (
      { user: string } | { group: string }
    ),
  ) => {
    const res = await send("POST", "/access/assignments", {
      ...body,
      dryRun: true,
    });
    return ((await res.json()) as { items: AccessPreview[] }).items;
  },

  accessPreview: async (
    target: { user: string } | { group: string },
    statements: unknown,
  ) => {
    const res = await send("POST", "/access/policies", {
      ...target,
      statements,
      dryRun: true,
    });
    return ((await res.json()) as { items: AccessPreview[] }).items;
  },

  /** 이 사람이 이 대상에서 무엇을 할 수 있는지 (바꾸는 것은 없다). */
  accessCheck: async (
    user: string,
    scope: {
      namespace: string;
      group: string;
      resource: string;
      name?: string;
      key?: string;
    },
  ) => {
    const res = await send("POST", "/access/check", { user, scope });
    return (await res.json()) as AccessCheck;
  },

  accessRequests: (signal?: AbortSignal) =>
    getJson<{ items: AccessRequest[]; ttlHours: number }>(
      "/access/requests",
      {},
      signal,
    ),

  accessRequestCreate: async (body: {
    permission: string;
    scope: object;
    minutes: number;
    reason: string;
  }) => {
    await send("POST", "/access/requests", body);
  },

  accessRequestDecide: async (id: string, approve: boolean, note: string) => {
    await send(
      "POST",
      `/access/requests/${encodeURIComponent(id)}/${approve ? "approve" : "reject"}`,
      note ? { note } : undefined,
    );
  },

  /** 초대 값은 이때 한 번만 받을 수 있다. */
  accessInvite: async (userId: string) => {
    const res = await send(
      "POST",
      `/access/users/${encodeURIComponent(userId)}/invite`,
    );
    return (await res.json()) as { token: string; expires: string };
  },

  /** 값은 부른 화면에만 둔다. 질의 캐시에 넣지 않는다. */
  configValue: async (
    target: { namespace: string; name: string; key: string },
    signal: AbortSignal,
  ) => {
    const res = await send("POST", "/live/configmaps/value", target, {
      signal,
      cache: "no-store",
    });
    return (await res.json()) as ConfigValue;
  },

  /** Secret 은 목록, 키, 값 모두 부른 화면에만 둔다. 질의 캐시에 넣지 않는다. */
  secretList: async (target: { namespace: string }, signal: AbortSignal) => {
    const res = await send("POST", "/live/secrets/list", target, {
      signal,
      cache: "no-store",
    });
    return (await res.json()) as SecretList;
  },
  secretKeys: async (
    target: { namespace: string; name: string },
    signal: AbortSignal,
  ) => {
    const res = await send("POST", "/live/secrets/keys", target, {
      signal,
      cache: "no-store",
    });
    return (await res.json()) as SecretKeys;
  },
  secretValue: async (
    target: { namespace: string; name: string; key: string },
    signal: AbortSignal,
  ) => {
    const res = await send("POST", "/live/secrets/value", target, {
      signal,
      cache: "no-store",
    });
    return (await res.json()) as ConfigValue;
  },

  editConfig: async (
    edit: {
      namespace: string;
      name: string;
      key: string;
      value: string;
      resourceVersion: string;
      preview?: boolean;
    },
    signal?: AbortSignal,
  ) => {
    const res = await send("POST", "/live/configmaps/edit", edit, {
      ...(signal ? { signal } : {}),
      cache: "no-store",
    });
    return (await res.json()) as ConfigEditResult;
  },

  /** 로그도 부른 화면에만 둔다. */
  podLogs: async (
    target: {
      namespace: string;
      name: string;
      uid: string;
      container: string;
      previous: boolean;
      lines: number;
    },
    signal: AbortSignal,
  ) => {
    const res = await send("POST", "/live/pods/logs", target, {
      signal,
      cache: "no-store",
    });
    return (await res.json()) as PodLogs;
  },

  /** 새 로그를 계속 받는다. 끝나면 이유를 준다. 말없이 끊기면 "lost" 다. */
  followLogs: async (
    target: {
      namespace: string;
      name: string;
      uid: string;
      container: string;
      lines: number;
    },
    onText: (text: string) => void,
    signal: AbortSignal,
  ): Promise<FollowEnd> => {
    const res = await send("POST", "/live/pods/logs/follow", target, {
      signal,
      cache: "no-store",
    });
    const reader = res.body?.pipeThrough(new TextDecoderStream()).getReader();
    if (reader === undefined) return "lost";
    let rest = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return "lost";
        const events = (rest + value).split("\n\n");
        rest = events.pop() ?? "";
        for (const e of events) {
          if (!e.startsWith("data: ")) continue;
          const { text, end } = JSON.parse(e.slice(6)) as {
            text?: string;
            end?: FollowEnd;
          };
          if (text !== undefined) onText(text);
          if (end !== undefined) return end;
        }
      }
    } catch {
      return "lost";
    } finally {
      reader.cancel().catch(() => undefined); // 끊긴 연결이면 할 일이 없다
    }
  },

  /** 객체도 부른 화면에만 둔다. */
  resourceYaml: async (
    target: { kind: string; namespace: string; name: string; uid: string },
    signal: AbortSignal,
  ) => {
    const res = await send("POST", "/live/resources/yaml", target, {
      signal,
      cache: "no-store",
    });
    return (await res.json()) as ResourceYaml;
  },

  createResource: async (
    body: { object: object; preview?: boolean },
    signal?: AbortSignal,
  ) => {
    const res = await send("POST", "/live/resources/create", body, {
      ...(signal ? { signal } : {}),
      cache: "no-store",
    });
    return (await res.json()) as CreateResult;
  },

  editResource: async (
    body: {
      kind: string;
      namespace: string;
      name: string;
      uid: string;
      base: object;
      object: object;
      preview?: boolean;
    },
    signal?: AbortSignal,
  ) => {
    const res = await send("POST", "/live/resources/edit", body, {
      ...(signal ? { signal } : {}),
      cache: "no-store",
    });
    return (await res.json()) as EditResult;
  },

  deleteResource: async (
    target: {
      kind: string;
      namespace: string;
      name: string;
      uid: string;
      preview?: boolean;
    },
    signal?: AbortSignal,
  ) => {
    const res = await send("POST", "/live/resources/delete", target, {
      ...(signal ? { signal } : {}),
      cache: "no-store",
    });
    return (await res.json()) as DeleteResult;
  },

  changeWorkload: async (change: WorkloadChange, signal?: AbortSignal) => {
    const res = await send("POST", "/live/workloads/change", change, {
      ...(signal ? { signal } : {}),
      cache: "no-store",
    });
    return (await res.json()) as WorkloadChangeResult;
  },

  changeNode: async (change: NodeChange, signal?: AbortSignal) => {
    const res = await send("POST", "/live/nodes/change", change, {
      ...(signal ? { signal } : {}),
      cache: "no-store",
    });
    return (await res.json()) as NodeChangeResult;
  },

  drainNode: async (req: DrainRequest, signal?: AbortSignal) => {
    const res = await send("POST", "/live/nodes/drain", req, {
      ...(signal ? { signal } : {}),
      cache: "no-store",
    });
    return (await res.json()) as DrainResponse;
  },

  openTerminal: async () => {
    const res = await send("POST", "/live/terminal", {}, { cache: "no-store" });
    return (await res.json()) as TerminalOpenResult;
  },

  terminalSessions: (signal?: AbortSignal) =>
    getJson<{ sessions: TerminalSession[] }>(
      "/access/terminal/sessions",
      {},
      signal,
    ),

  terminalSessionLines: (session: string, signal?: AbortSignal) =>
    getJson<{ lines: TerminalSessionLine[] }>(
      `/access/terminal/sessions/${encodeURIComponent(session)}`,
      {},
      signal,
    ),

  openNodeShell: async (name: string) => {
    const res = await send(
      "POST",
      "/live/nodes/shell",
      { name },
      { cache: "no-store" },
    );
    return (await res.json()) as NodeShellResult;
  },

  nodeLogs: async (
    req: { name: string; service: string; lines: number },
    signal?: AbortSignal,
  ) => {
    const res = await send("POST", "/live/nodes/logs", req, {
      ...(signal ? { signal } : {}),
      cache: "no-store",
    });
    return (await res.json()) as NodeLogResult;
  },

  meta: (signal?: AbortSignal) => getJson<Meta>("/meta", {}, signal),
  /** 정한 클러스터의 메타 (빈 값 = 자기 클러스터). 고른 클러스터와 관계없다. */
  metaOf: (cluster: string, signal?: AbortSignal) =>
    getJson<Meta>("/meta", { cluster }, signal),
  /** 정한 클러스터의 네임스페이스 요약. */
  namespacesOf: (cluster: string, signal?: AbortSignal) =>
    getJson<NamespacesResponse>("/namespaces", { cluster }, signal),

  nodeUsage: (signal?: AbortSignal) =>
    getJson<{ items: NodeUsage[] }>("/usage/nodes", {}, signal),
  volumeUsage: (namespace: string | null, signal?: AbortSignal) =>
    getJson<{ items: VolumeUsage[]; source: string }>("/usage/volumes", namespace ? { namespace } : {}, signal),
  nodeHistory: (minutes: number, signal?: AbortSignal) =>
    getJson<NodeHistory>("/usage/nodes/history", { minutes }, signal),

  podUsage: (namespace: string | undefined, signal?: AbortSignal) =>
    getJson<UsageResponse>("/usage/pods", { namespace }, signal),

  resourceUsage: (
    uid: string,
    minutes: number,
    at: string | undefined,
    signal?: AbortSignal,
  ) =>
    getJson<UsageResponse>(
      `/resources/${encodeURIComponent(uid)}/usage`,
      { minutes, at },
      signal,
    ),

  catalogKinds: (signal?: AbortSignal) =>
    getJson<{ items: CatalogKind[] }>("/catalog/kinds", {}, signal),

  catalogObjects: (p: CatalogObjectsParams, signal?: AbortSignal) =>
    getJson<CatalogObjectsResponse>(
      "/catalog/objects",
      {
        group: p.group,
        resource: p.resource,
        namespace: p.namespace,
        q: p.q,
        name: p.name,
        owner: p.owner,
        limit: p.limit,
        cursor: p.cursor,
      },
      signal,
    ),

  clusterInfo: (p: { at?: string }, signal?: AbortSignal) =>
    getJson<ClusterInfo>("/cluster/info", { at: p.at }, signal),

  security: (p: { namespace?: string; at?: string }, signal?: AbortSignal) =>
    getJson<SecurityResponse>(
      "/security",
      { namespace: p.namespace, at: p.at },
      signal,
    ),
  reach: (
    p: { namespace?: string; uid?: string; at?: string },
    signal?: AbortSignal,
  ) =>
    getJson<ReachMap>(
      "/security/reach",
      { namespace: p.namespace, uid: p.uid, at: p.at },
      signal,
    ),
  /** 아직 적용하지 않은 정책이 바꿀 통신을 계산한다. 저장하거나 적용하지 않는다. */
  reachPreview: async (yaml: string) =>
    (await (
      await send("POST", withCluster("/security/reach/preview"), { yaml })
    ).json()) as ReachPreview,
  reachMatrix: (p: { namespace?: string; at?: string }, signal?: AbortSignal) =>
    getJson<ReachMatrix>(
      "/security/reach/matrix",
      { namespace: p.namespace, at: p.at },
      signal,
    ),
  /** 주소 여러 개를 워크로드마다 시험한다. yaml 이 있으면 그 정책을 적용한 뒤의 답도 준다. 요청을 보내거나 적용하지 않는다. */
  reachTest: async (
    p: { from: string[]; targets: ReachTarget[]; yaml?: string; at?: string },
    signal?: AbortSignal,
  ) =>
    (await (
      await send(
        "POST",
        withCluster("/security/reach/test", p.at ? { at: p.at } : {}),
        { from: p.from, targets: p.targets, yaml: p.yaml ?? "" },
        signal ? { signal } : undefined,
      )
    ).json()) as ReachTest,
  policyChanges: (
    p: { namespace?: string; at?: string },
    signal?: AbortSignal,
  ) =>
    getJson<PolicyChangesResponse>(
      "/security/policy-changes",
      { namespace: p.namespace, at: p.at },
      signal,
    ),
  policyChangeImpact: (p: { uid: string; at: string }, signal?: AbortSignal) =>
    getJson<ReachImpact>(
      "/security/policy-changes/impact",
      { uid: p.uid, at: p.at },
      signal,
    ),
  reachCheck: (
    p: {
      from: string;
      to: string;
      port?: string;
      protocol: string;
      at?: string;
    },
    signal?: AbortSignal,
  ) =>
    getJson<ReachCheck>(
      "/security/reach/check",
      { from: p.from, to: p.to, port: p.port, protocol: p.protocol, at: p.at },
      signal,
    ),

  quarantine: (p: { namespace?: string; at?: string }, signal?: AbortSignal) =>
    getJson<QuarantineResponse>(
      "/quarantine",
      { namespace: p.namespace, at: p.at },
      signal,
    ),

  runtimeJudged: (
    p: { namespace?: string; from?: string; to?: string },
    signal?: AbortSignal,
  ) =>
    getJson<RuntimeResponse>(
      "/security/runtime",
      { namespace: p.namespace, from: p.from, to: p.to },
      signal,
    ),

  integrations: (signal?: AbortSignal) =>
    getJson<IntegrationList>("/integrations", {}, signal),

  networkFlows: (
    p: { namespace: string; pod: string; from: string; to: string },
    signal?: AbortSignal,
  ) => getJson<FlowList>("/network/flows", p, signal),

  quarantineStory: (uid: string, signal?: AbortSignal) =>
    getJson<QuarantineStory>(
      `/quarantine/${encodeURIComponent(uid)}`,
      {},
      signal,
    ),

  podMessages: (
    p: { namespace: string; pod: string; from: string; to: string },
    signal?: AbortSignal,
  ) => getJson<{ items: PodMessage[] }>("/channel-messages", p, signal),

  proposals: (signal?: AbortSignal) =>
    getJson<{ items: Proposal[] }>("/proposals", {}, signal),

  rbac: (p: { namespace?: string; at?: string }, signal?: AbortSignal) =>
    getJson<RbacResponse>(
      "/security/rbac",
      { namespace: p.namespace, at: p.at },
      signal,
    ),

  /** 화면에서 수정안을 요청한다. 챗봇이 가져가 저장소의 파일을 고친 수정안을 만든다 */
  requestFix: async (body: FixRequestBody) => {
    const res = await send("POST", "/fixes/request", body);
    return (await res.json()) as { id: number; hypothesis: string };
  },

  rbacUsage: (signal?: AbortSignal) =>
    getJson<RbacUsage>("/security/rbac/usage", {}, signal),

  namespaces: (p: { at?: string }, signal?: AbortSignal) =>
    getJson<NamespacesResponse>("/namespaces", { at: p.at }, signal),

  resourceCounts: (p: { namespace?: string; kind: readonly Kind[]; at?: string }, signal?: AbortSignal) =>
    getJson<{ at: string; items: Partial<Record<Kind, { total: number; problems: number }>> }>("/resources/counts", p, signal),
  resources: (p: ResourcesParams, signal?: AbortSignal) =>
    getJson<ResourcesResponse>(
      "/resources",
      {
        ancestors: p.ancestors ? "1" : undefined,
        namespace: p.namespace,
        kind: p.kind,
        status: p.status,
        q: p.q,
        label: p.label,
        annotation: p.annotation,
        image: p.image,
        node: p.node,
        at: p.at,
        limit: p.limit,
        cursor: p.cursor,
      },
      signal,
    ),

  resource: (uid: string, p: { at?: string }, signal?: AbortSignal) =>
    getJson<ResourceDetailResponse>(
      `/resources/${encodeURIComponent(uid)}`,
      { at: p.at },
      signal,
    ),

  problemContext: (
    p: { namespace?: string; at?: string },
    signal?: AbortSignal,
  ) =>
    getJson<ProblemContext>(
      "/problems/context",
      { namespace: p.namespace, at: p.at },
      signal,
    ),

  graph: (p: GraphParams, signal?: AbortSignal) =>
    getJson<GraphResponse>(
      "/graph",
      { namespace: p.namespace, at: p.at, status: p.status, kind: p.kind },
      signal,
    ),

  events: (p: EventsParams, signal?: AbortSignal) =>
    getJson<EventsResponse>(
      "/events",
      {
        namespace: p.namespace,
        uid: p.uid,
        severity: p.severity,
        reason: p.reason,
        q: p.q,
        from: p.from,
        to: p.to,
        limit: p.limit,
        cursor: p.cursor,
      },
      signal,
    ),

  changes: (p: ChangesParams, signal?: AbortSignal) =>
    getJson<ChangesResponse>(
      "/changes",
      {
        namespace: p.namespace,
        uid: p.uid,
        kind: p.kind,
        from: p.from,
        to: p.to,
        onlyStatus: p.onlyStatus,
        limit: p.limit,
        cursor: p.cursor,
      },
      signal,
    ),

  incidents: (
    p: { namespace?: string; from?: string; to?: string },
    signal?: AbortSignal,
  ) =>
    getJson<IncidentsResponse>(
      "/incidents",
      { namespace: p.namespace, from: p.from, to: p.to },
      signal,
    ),

  incidentEvidence: (
    p: { root: string; start: string; end: string | null },
    signal?: AbortSignal,
  ) =>
    getJson<IncidentEvidence>(
      "/incidents/evidence",
      { root: p.root, start: p.start, end: p.end ?? undefined },
      signal,
    ),

  rollouts: (p: RolloutsParams, signal?: AbortSignal) =>
    getJson<RolloutsResponse>(
      "/rollouts",
      { namespace: p.namespace, from: p.from, to: p.to },
      signal,
    ),

  paths: (uid: string, p: { at?: string }, signal?: AbortSignal) =>
    getJson<PathsResponse>(
      `/resources/${encodeURIComponent(uid)}/paths`,
      { at: p.at },
      signal,
    ),
  scheduling: (uid: string, p: { at?: string }, signal?: AbortSignal) =>
    getJson<SchedulingResponse>(
      `/resources/${encodeURIComponent(uid)}/scheduling`,
      { at: p.at },
      signal,
    ),

  story: (
    uid: string,
    p: { from?: string; to?: string },
    signal?: AbortSignal,
  ) =>
    getJson<StoryResponse>(
      `/resources/${encodeURIComponent(uid)}/story`,
      { from: p.from, to: p.to },
      signal,
    ),

  timeline: (p: TimelineParams, signal?: AbortSignal) =>
    getJson<TimelineResponse>(
      "/timeline",
      { namespace: p.namespace, from: p.from, to: p.to, buckets: p.buckets },
      signal,
    ),
};
