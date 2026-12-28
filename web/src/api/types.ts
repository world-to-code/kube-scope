// docs/api.md (KubeScope HTTP API v1) 를 손으로 옮긴 타입. 계약이 바뀌면 이 파일부터 고친다.

export type Status =
  "healthy" | "degraded" | "error" | "pending" | "terminating" | "unknown";

export type Kind =
  | "Pod"
  | "Deployment"
  | "ReplicaSet"
  | "StatefulSet"
  | "DaemonSet"
  | "Job"
  | "CronJob"
  | "Service"
  | "Endpoints"
  | "EndpointSlice"
  | "Ingress"
  | "ConfigMap"
  | "PersistentVolumeClaim"
  | "PersistentVolume"
  | "Node"
  // 아래는 에이전트에서 켠 클러스터에서만 온다
  | "Application"
  | "HorizontalPodAutoscaler"
  | "Gateway"
  | "HTTPRoute"
  | "Namespace"
  | "ServiceAccount"
  | "PodDisruptionBudget"
  | "ResourceQuota"
  | "LimitRange"
  | "PriorityClass"
  | "StorageClass"
  | "VolumeAttachment"
  | "IngressClass"
  | "GatewayClass"
  | "GRPCRoute"
  | "Cluster"
  | "InferenceService"
  | "Certificate"
  | "Workflow"
  | LensKind;

/** 생태계 프로젝트의 종류 (렌즈 표 web/src/lib/lenses.json 의 저장 이름). 표를 바꾸면 같이 고친다 (lens.test.ts 가 확인). */
export type LensKind =
  | "VirtualService"
  | "DestinationRule"
  | "Gateway.networking.istio.io"
  | "ServiceEntry"
  | "AuthorizationPolicy.security.istio.io"
  | "PeerAuthentication"
  | "Server"
  | "AuthorizationPolicy.policy.linkerd.io"
  | "HTTPRoute.policy.linkerd.io"
  | "ServiceProfile"
  | "Kustomization"
  | "HelmRelease"
  | "GitRepository"
  | "HelmRepository"
  | "OCIRepository"
  | "Rollout"
  | "AnalysisRun"
  | "Canary"
  | "ScaledObject"
  | "ScaledJob"
  | "TriggerAuthentication"
  | "NodePool"
  | "NodeClaim"
  | "Issuer"
  | "ClusterIssuer"
  | "ExternalSecret"
  | "SecretStore"
  | "ClusterSecretStore"
  | "ServiceMonitor"
  | "PodMonitor"
  | "PrometheusRule"
  | "Backup"
  | "Schedule"
  | "Kafka"
  | "KafkaTopic"
  | "Service.serving.knative.dev"
  | "Revision"
  | "Route"
  | "IngressRoute"
  | "HTTPProxy";

export type EdgeType =
  | "owns"
  | "runsOn"
  | "binds"
  | "selects"
  | "uses"
  | "scales"
  | "routes"
  | "protects"
  | "refers";
export type Severity = "INFO" | "WARN";
export type ChangeType = "Created" | "Updated" | "Deleted";

export interface ResourceRef {
  uid: string;
  kind: Kind;
  /** 클러스터 범위 리소스(Node, PersistentVolume)는 빈 문자열 */
  namespace: string;
  name: string;
}

/**
 * 표의 열로 쓰는 종류별 요약. 해당하는 필드만 온다.
 * 예전에 수집된 관측에는 createdAt, images 가 없을 수 있다.
 */
export interface Summary {
  /** 쿠버네티스가 만든 시각. 없으면 firstSeenAt 을 대신 쓴다 */
  createdAt?: string;
  /** Pod: 준비된 컨테이너 / 전체. 워크로드: 준비된 파드 / 원하는 파드. EndpointSlice: 준비된 엔드포인트 / 전체 */
  ready?: number;
  desired?: number;
  upToDate?: number;
  available?: number;
  restarts?: number;
  /** Deployment: 마지막 배포 (가장 늦게 만든 ReplicaSet) */
  rolledAt?: string;
  node?: string;
  ip?: string;
  images?: string[];
  phase?: string;
  succeeded?: number;
  failed?: number;
  completedAt?: string;
  lastSchedule?: string;
  type?: string;
  clusterIP?: string;
  /** Service 포트 ("80→8080", "80:30080", "53/UDP"). 선택자가 있는 Service 는 ready / desired = 준비된 엔드포인트 / 전체 */
  ports?: string[];
  storageClass?: string;
  volume?: string;
  /** PersistentVolume: "네임스페이스/PVC 이름" */
  claim?: string;
  /** PersistentVolumeClaim 을 쓰는 Pod 수 */
  pods?: number;
  /** Node allocatable. 쿠버네티스 수량 표기 그대로 ("8", "29336340Ki") */
  cpu?: string;
  memory?: string;
  /** Node: 새 Pod 배치를 멈췄나 (cordon) */
  unschedulable?: boolean;
  keys?: number;
  /** HorizontalPodAutoscaler (ready = 지금 개수, desired = 원하는 개수) */
  min?: number;
  max?: number;
  /** "종류/이름" */
  target?: string;
  /** HorizontalPodAutoscaler 첫 목표 ("cpu 70%") */
  metric?: string;
  /** Gateway 에 붙은 경로 수 (type = GatewayClass, ip = 주소) */
  routes?: number;
  hosts?: string[];
  /** HTTPRoute 가 붙은 Gateway: "네임스페이스/이름" */
  gateways?: string[];
  /** HTTPRoute·GRPCRoute 가 보내는 Service: "이름:포트 비율%" */
  backends?: string[];
  /** 한 종류에만 쓰는 값 (키는 docs/api.md) */
  extra?: Record<string, string>;
}

export interface Resource extends ResourceRef {
  status: Status;
  reason: string;
  observedAt: string;
  firstSeenAt: string;
  owner: ResourceRef | null;
  /** 요약이 없는 종류면 null. 이 필드가 생기기 전의 백엔드는 키 자체를 보내지 않는다. */
  summary?: Summary | null;
}

export interface KubeEvent {
  id: string;
  ts: string;
  firstTs: string | null;
  count: number;
  severity: Severity;
  reason: string;
  message: string;
  component: string;
  /** 배포 중의 정상적인 실패다. 시작하는 동안(starting)이나 종료하는 동안(stopping)의 readiness 실패. 그러면 severity 는 INFO 다 */
  expected?: "starting" | "stopping";
  object: ResourceRef;
  /** 소유 사슬의 맨 위. 목록(/events)에서만 오고, 자신이 맨 위거나 모르면 없다 */
  root?: ResourceRef;
}

export interface Meta {
  clusterId: string;
  oldest: string | null;
  newest: string | null;
  retentionDays: number;
  kinds: Kind[];
  namespaces: string[];
  /** 사용량을 볼 수 있는 가장 긴 기간 (분). Prometheus 를 연결하면 보존 기간까지 */
  usageMaxMinutes?: number;
  /** 노드 사용 추이를 볼 수 있다 (Prometheus 연결) */
  nodeHistory?: boolean;
  /** 이 KubeScope 가 설치된 클러스터인지. 아니면 지금 값, 바꾸기, 터미널을 쓸 수 없다 */
  local?: boolean;
}

/** 등록한 클러스터. local 은 이 KubeScope 가 설치된 클러스터다. */
/** GitHub App 연결 상태 (최고 관리자만). 개인 키는 오지 않는다. */
/** 연결한 GitHub App 하나와 그 상태 */
export interface GitHubApp {
  id: number;
  slug: string;
  name: string;
  owner: string;
  url: string;
  installUrl: string;
  /** 앱의 권한을 바꾸는 GitHub 화면 */
  permissionsUrl?: string;
  createdAt: string;
  createdBy: string;
  /** 앱은 있는데 GitHub 에 물을 수 없다 (열쇠가 바뀜, 앱이 지워짐 등) */
  problem?: string;
  installations: Array<{
    id: number;
    account: string;
    selection: "all" | "selected";
    url: string;
    suspended: boolean;
    repos: string[];
    permissions?: Record<string, string>;
  }>;
  /** 설치가 아직 받지 못한 권한 이름 (예전에 만든 앱에는 나중에 더해진 issues 가 없다) */
  missing: string[];
  /** GitHub 에 묻는 중이다. 설치 목록은 앞서 받은 것이거나 아직 비어 있다 */
  checking?: boolean;
  /** 사람마다 GitHub 계정을 이을 수 있는가 (client secret 이 있다) */
  userLink: boolean;
}

/** 내가 이을 수 있는 GitHub App 과 이은 계정. 토큰은 오지 않는다. */
export interface GitHubMeApp {
  id: number;
  slug: string;
  owner: string;
  /** 관리자가 client secret 을 넣어 이을 수 있다 */
  ready: boolean;
  login?: string;
  linkedAt?: string;
  /** 갱신 토큰이 끝나는 때. 지나면 다시 이어야 한다 */
  expiresAt?: string;
}

export interface GitHubMe {
  available: boolean;
  apps: GitHubMeApp[];
  /** 앱 설정의 Callback URL 에 넣을 주소 */
  callback: string;
}

export interface GitHubStatus {
  /** 연결할 수 있는가. 아니면 reason 에 이유(SECRET_KEY·PUBLIC_URL 미설정) */
  available: boolean;
  reason: string;
  /** 연결한 앱들. 계정·조직마다 하나씩 둘 수 있다 */
  apps: GitHubApp[];
  /** 앱이 요청하는 권한 (이름 → read) */
  permissions: Record<string, string>;
}

export interface ClusterEntry {
  id: string;
  local: boolean;
  createdAt?: string;
  createdBy?: string;
  /** agent 가 마지막으로 연결한 때 */
  lastSeen?: string;
}

export interface NamespaceSummary {
  namespace: string;
  total: number;
  byStatus: Record<Status, number>;
  worst: Status;
  warnings: number;
}

export interface NamespacesResponse {
  at: string;
  items: NamespaceSummary[];
}

export interface ResourcesResponse {
  at: string;
  items: Resource[];
  nextCursor: string | null;
  total: number;
  /** ancestors 를 물었을 때: 목록에 없는 직속 소유자 uid 마다 그 위의 소유자들 (직속부터) */
  ancestors?: Record<string, ResourceRef[]>;
}

export interface ResourceDetail extends Resource {
  resourceVersion: string;
  deleted: boolean;
  truncated: boolean;
  detail: unknown;
}

export interface RelatedResource {
  type: EdgeType;
  direction: "out" | "in";
  resource: Resource;
}

export interface HistoryEntry {
  observedAt: string;
  change: ChangeType;
  status: Status;
  reason: string;
}

export interface ResourceDetailResponse {
  at: string;
  resource: ResourceDetail;
  owners: Resource[];
  children: Resource[];
  related: RelatedResource[];
  history: HistoryEntry[];
  events: KubeEvent[];
  /** 만들어질 때 적용돼 있던 Argo CD 배포. 관리하는 Application 이 없거나 이력이 거기까지 닿지 않으면 없다 */
  origin?: ResourceOrigin;
  /** 커밋 설명을 아직 받는 중이면 true. 곧 다시 묻는다 */
  describing?: boolean;
}

/** 리소스가 어느 배포(커밋)에서 왔나 */
export interface ResourceOrigin extends StoryDeploy {
  /** Application 이 직접 관리하는 리소스 (파드라면 그 위의 Deployment). 자기 자신이면 없다 */
  via?: ResourceRef;
  /** 배포를 고른 기준 시각과 그 시각의 주인 (ReplicaSet 또는 자기 자신) */
  anchoredAt: string;
  anchor: ResourceRef;
}

export interface GraphNode extends ResourceRef {
  status: Status;
  reason: string;
  /** ResourceQuota 만: 가장 많이 찬 항목과 사용률(%) */
  quota?: { item: string; percent: number };
}

export interface GraphEdge {
  source: string;
  target: string;
  type: EdgeType;
}

export interface GraphResponse {
  at: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
}

export interface SharedWorkload {
  root: ResourceRef;
  status: Status;
  /** 문제가 있는 Pod 수 */
  pods: number;
  since: string | null;
}

export interface SharedProblem {
  resource: Resource;
  since: string | null;
  affected: SharedWorkload[];
}

/** 값이 바뀐 ConfigMap 과, 그 뒤 1시간 안에 문제가 시작된 워크로드 */
export interface ChangedConfig {
  resource: ResourceRef;
  at: string;
  /** 볼 수 있는 바뀐 키의 이름 */
  keys: string[];
  keysMore: boolean;
  keysHidden: boolean;
  affected: SharedWorkload[];
}

export interface ProblemContext {
  at: string;
  /** uid → 끊기지 않고 이어진 문제가 시작된 시각. 이력을 볼 수 없는 리소스는 없다 */
  since: Record<string, string>;
  shared: SharedProblem[];
  /** 이 필드를 주지 않는 이전 백엔드도 있다 */
  changed?: ChangedConfig[];
}

export interface EventsResponse {
  items: KubeEvent[];
  nextCursor: string | null;
}

export interface Change {
  id: string;
  observedAt: string;
  change: ChangeType;
  resource: ResourceRef;
  status: Status;
  reason: string;
  prevStatus: Status | null;
  /** 소유 사슬의 맨 위 (이미 지워진 리소스도). 자신이 맨 위거나 모르면 없다 */
  root?: ResourceRef;
  /** 장애가 아닌 상태 전환. 갈래는 phase */
  transient?: boolean;
  phase?: ChangePhase;
}

/** rollout = 배포로 새 Pod 가 뜨고 예전 Pod 가 빠지는 과정, brief = 배포와 상관없이 잠깐 흔들렸다 회복함 */
export type ChangePhase = "rollout" | "brief";

export interface ChangesResponse {
  items: Change[];
  nextCursor: string | null;
}

export interface TimelineBucket {
  t: string;
  warnings: number;
  events: number;
  changes: number;
  bad: number;
}

export interface TimelineResponse {
  from: string;
  to: string;
  bucketSeconds: number;
  buckets: TimelineBucket[];
}

// ---- 질의 파라미터 ----

export interface ResourcesParams {
  /** 목록에 없는 직속 소유자들의 조상도 함께 */
  ancestors?: boolean;
  namespace?: string;
  kind?: readonly Kind[];
  status?: readonly Status[];
  q?: string;
  /** 라벨 선택자 (kubectl -l) */
  label?: string;
  /** 어노테이션 조건, 쉼표로: key, !key, key=value, key!=value. 값의 * 는 아무 글자 */
  annotation?: string;
  image?: string;
  node?: string;
  at?: string;
  limit?: number;
  cursor?: string;
}

export interface GraphParams {
  namespace?: string;
  at?: string;
  status?: readonly Status[];
  kind?: readonly Kind[];
}

export interface EventsParams {
  namespace?: string;
  uid?: string;
  severity?: Severity;
  reason?: string;
  q?: string;
  from?: string;
  to?: string;
  limit?: number;
  cursor?: string;
}

export interface ChangesParams {
  namespace?: string;
  uid?: string;
  kind?: readonly Kind[];
  from?: string;
  to?: string;
  onlyStatus?: boolean;
  limit?: number;
  cursor?: string;
}

export interface TimelineParams {
  namespace?: string;
  from?: string;
  to?: string;
  buckets?: number;
}

// ---- 배포 기록과 재연 ----

export interface RolloutChange {
  /** image | container | requests.memory | limits.cpu … */
  what: string;
  container?: string;
  from: string;
  to: string;
}

export interface Rollout {
  /** Deployment */
  workload: ResourceRef;
  /** 새로 만들어진 ReplicaSet */
  replicaSet: ResourceRef;
  startedAt: string;
  /** Deployment 가 다시 안정된 시각. 아직이거나 알 수 없으면 null */
  finishedAt: string | null;
  /** 그 ReplicaSet 아래 구간 안에서 만들어진 Pod 수 */
  pods: number;
  /** 이 배포를 일으킨 Argo CD 배포(커밋). Argo CD 가 관리하지 않으면 없다 */
  origin?: ResourceOrigin;
  /** 앞 템플릿과 견줘 바뀐 이미지·요청·제한. 비교할 앞 기록이 없으면 null, 옛 백엔드는 보내지 않는다 */
  changes?: RolloutChange[] | null;
}

/** 새 ReplicaSet 없이 끝난 Argo CD 동기화 한 번과 그때 바뀐 리소스 (CronJob·ConfigMap·Service·NetworkPolicy, 파드 틀을 안 바꾼 Deployment 등) */
export interface RolloutSync extends StoryDeploy {
  changed: (ResourceRef & { change: "Created" | "Updated" })[];
}

export interface RolloutsResponse {
  from: string;
  to: string;
  truncated: boolean;
  items: Rollout[];
  /** 옛 백엔드는 보내지 않는다 */
  syncs?: RolloutSync[];
  /** 커밋 설명을 아직 다 받지 못했다. 곧 다시 물으면 붙는다 */
  describing?: boolean;
}

export interface RolloutsParams {
  namespace?: string;
  from?: string;
  to?: string;
}

/** 상태나 파드 수가 바뀐 시점. 파드 수는 워크로드·ReplicaSet 만 온다. */
export interface StoryPoint {
  at: string;
  status: Status;
  reason: string;
  desired?: number;
  ready?: number;
  upToDate?: number;
  available?: number;
}

export type PhaseName =
  | "scheduled"
  | "pulling"
  | "pulled"
  | "created"
  | "started"
  | "ready"
  | "killing";

export interface StoryMember extends ResourceRef {
  /** 직속 소유자 uid. 워크로드 자신은 "" */
  owner: string;
  /** 구간 안에서 만들어졌으면 그 시각. 그 전부터 있었으면 null */
  createdAt: string | null;
  /** 구간 안에서 지워졌으면 그 시각 */
  deletedAt: string | null;
  /** 그 전부터 있었지만 기록이 구간 중간에 시작됐으면 그 시각. 언제 만들어졌는지는 모른다 */
  seenAt?: string;
  /** 지켜보지 않는 사이에 사라졌다. deletedAt 은 없어진 것을 확인한 때다 */
  deletedApprox?: boolean;
  /** 종료의 시작을 상태가 아니라 Killing 이벤트로 판단했다 */
  terminationInferred?: boolean;
  node?: string;
  images?: string[];
  /** Pod 의 생애. 단계마다 처음 일어난 시각, 시간순 */
  phases: Array<{ name: PhaseName; at: string; playAt?: string }>;
  points: StoryPoint[];
}

/** 한 방향의 통신을 다루는 네트워크 정책이 있는지. unknown 은 "없음" 이 아니다. */
export type Coverage = "covered" | "none" | "exempt" | "unknown";

/** 정책처럼 일반 목록에는 없는 종류도 가리킨다. */
export interface AnyRef {
  uid: string;
  kind: string;
  namespace: string;
  name: string;
}

export interface SecurityFinding {
  code: string;
  severity: "high" | "low";
  /** Pod 전체의 설정이면 비어 있다 */
  containers: string[];
}

export interface PodSecurity {
  pod: ResourceRef;
  /** 최상위 소유자 */
  owner: ResourceRef | null;
  ingress: Coverage;
  egress: Coverage;
  policies: AnyRef[];
  findings: SecurityFinding[];
  /** 권한 설정이 수집됐나 */
  settings: boolean;
  /** 컨테이너가 많아 일부만 봤다 */
  partial: boolean;
  /** 노드 권한이 원래 필요한 구성 요소. node: DaemonSet 노드 에이전트, storage: CSI 저장소 드라이버, system: kube-system, component: 그런 구성 요소가 있는 곳에서 오퍼레이터가 만든 Pod */
  role?: "node" | "storage" | "system" | "component";
}

/** 네임스페이스에 지금 걸린 Pod 보안 기준 (pod-security.kubernetes.io/*). 없으면 "" */
export interface NamespacePSA {
  name: string;
  enforce: string;
  warn: string;
  audit: string;
}

export interface NetworkPolicyInfo extends AnyRef {
  /** 고르는 Pod 의 uid */
  pods: string[];
  readable: boolean;
  detail: Record<string, unknown>;
}

export interface AdmissionPolicy extends AnyRef {
  actions: string[];
  resources: string[];
}

export interface Violation {
  policy: string;
  rule: string;
  result: string;
  severity: string;
  resource: ResourceRef;
  exists: boolean;
  owner: ResourceRef | null;
}

/** 챗봇이 보안 탐지로 격리한 파드 (읽기만). held: 격리 중, gone: 지워짐, released: 격리가 풀림. */
export interface Quarantine {
  pod: ResourceRef;
  workload: ResourceRef | null;
  app: string;
  reason: string;
  quarantinedAt: string | null;
  state: "held" | "gone" | "released";
  stateAt: string;
  phase: string;
  node: string;
  /** 지운 쪽이 지우기 직전에 남긴 이름 (어노테이션 …/deleted-by). 없으면 누가 지웠는지 모른다 */
  deletedBy?: string;
  /** 사람이 격리했으면 그 사람 (어노테이션 …/quarantined-by, 격리 도구가 남김). 자동 격리면 없다 */
  quarantinedBy?: string;
}

/** Tetragon 이 그 파드에서 잡은 실행 시도 하나 (같은 시도에 걸린 정책은 합친다). */
export interface SecurityEvent {
  at: string;
  policies: string[] | null;
  /** SIGKILL: 프로세스를 죽였다, OVERRIDE: 그 호출만 실패, POST: 기록만 */
  action: string;
  hook: string;
  process: string;
  parent: string;
  target: string;
  container: string;
  uid: number | null;
  /** 기록한 곳. 없으면 tetragon, kubescope 면 KubeScope 터미널의 감사 기록 (parent 는 "kubescope-terminal") */
  source?: string;
  /** source=kubescope: 명령을 친 사람 */
  user?: string;
}

export interface QuarantineStory {
  quarantine: Quarantine;
  life: {
    at: string;
    kind:
      | "created"
      | "quarantined"
      | "replaced"
      | "restarted"
      | "deleted"
      | "released";
    ref?: ResourceRef;
    /** quarantined: 격리 라벨을 붙인 도구 (managedFields 의 manager, 예: n8n) */
    by?: string;
    /** quarantined: 사람이 격리했으면 그 사람 (어노테이션 …/quarantined-by). 자동 격리면 없다 */
    person?: string;
    /** restarted: 격리 뒤 재시작 수와 마지막 종료, 지금 기다리는 이유, 상태 검사 실패 경고 수와 그 첫 줄 */
    count?: number;
    reason?: string;
    exitCode?: number | null;
    waiting?: string;
    unhealthy?: number;
    probe?: string;
  }[];
  security: {
    /** Tetragon 의 상태 (KubeScope 터미널 명령은 늘 읽는다) */
    state: "ok" | "not_configured" | "forbidden" | "unavailable";
    /** 읽은 출처: kubescope, tetragon */
    sources?: string[];
    events: SecurityEvent[];
    truncated: boolean;
    from: string;
    to: string;
  };
}

/** 질문할 때 보고 있던 리소스와 시각. 챗봇에 맥락으로 가고, 질문에 그 리소스로 돌아가는 링크가 붙는다. */
export interface AskAbout {
  uid: string;
  kind: string;
  namespace: string;
  name: string;
  at?: string;
}

/** 파드 하나를 가리키는 채널 글 (알림, 챗봇 조사·조치) */
export interface PodMessage extends ChannelMessage {
  channel: string;
  channelName: string;
}

/** 제안 번호를 이름에 담은, 지금 클러스터에 있는 오브젝트 (승인한 제안이 적용됐는지) */
export interface ProposalObject {
  group: string;
  resource: string;
  namespace?: string;
  name: string;
  uid?: string;
}

/** 챗봇이 올린 제안 글(라벨 proposal) 하나. 번호마다 최근 것. */
export interface Proposal extends PodMessage {
  proposal: string;
  applied: ProposalObject[];
}

export interface QuarantineResponse {
  items: Quarantine[];
  /** 이 설치가 격리로 보는 라벨 (backend 의 QUARANTINE_LABEL). 예전 backend 는 주지 않는다 */
  label?: string;
  /** 격리 도구가 남기는 어노테이션 이름 */
  annotations?: {
    reason: string;
    quarantinedAt: string;
    originalLabels: string;
  };
  from: string;
  to: string;
}

export type ReachVerdict = "allow" | "limited" | "deny" | "mixed" | "unknown";
export interface ReachWorkload {
  target: ResourceRef;
  pods: number;
  ingress: Coverage;
  egress: Coverage;
  /** 모든 Pod 가 같이 가진 라벨 */
  labels: Record<string, string>;
  /** Multus 로 더 붙은 보조 네트워크. 통신 확인은 주 네트워크만 계산한다 */
  networks?: string[];
}
export interface ReachPeer {
  target: ResourceRef;
  pods: number;
  verdict: ReachVerdict;
  /** limited 일 때 통하는 포트 */
  ports: string[];
  except: string[];
  /** 막은 쪽 */
  blocked: "" | "egress" | "ingress" | "both";
}
/** 클러스터 밖과의 통신. limited 면 items 만 허용한다. 주소 * 는 모든 곳 */
export interface ReachOutside {
  verdict: ReachVerdict;
  items: { address: string; ports: string[] }[];
}
/** 정책으로 계산한 통신 가능 여부 (GET /security/reach) */
export interface ReachMap {
  at: string;
  collected: boolean;
  /** 도메인으로 허용하는 정책을 쓸 수 있다 */
  cilium: boolean;
  /** 정책을 실제로 지키는 것. 없으면 결과는 정책 설정으로 계산한 것일 뿐이다 */
  enforcement: ReachEnforcement;
  /** 지키는 것이 모르는 정책이라 계산에서 뺀 것 (예: Cilium 만 있는 클러스터의 AdminNetworkPolicy) */
  unenforced?: AnyRef[];
  workloads: ReachWorkload[];
  subject: ReachWorkload | null;
  in: ReachPeer[];
  out: ReachPeer[];
  outsideIn: ReachOutside | null;
  outsideOut: ReachOutside | null;
}
export interface ReachEnforcement {
  /** found: 찾음, none: 돌고 있는 Pod 를 봤지만 못 찾음, unknown: 판단할 Pod 가 없음 */
  state: "found" | "none" | "unknown";
  enforcers: Array<{
    name: string;
    knows: string[];
    source: ResourceRef | null;
    note?: string;
  }>;
  /** 망만 맡고 정책은 지키지 않는 CNI (Flannel 등) */
  networkOnly: string[];
  looked: string[];
}
export interface ReachStep {
  kind: "dns" | "egress" | "service" | "ingress";
  verdict: ReachVerdict;
  reason: string;
  policies: AnyRef[];
  ports: string[];
  except: string[];
  l7: string[];
  /** 결과를 정한 관리자 층: admin(AdminNetworkPolicy), baseline(BaselineAdminNetworkPolicy). NetworkPolicy 층이면 없다 */
  tier?: "admin" | "baseline" | "calico" | "antrea" | "istio";
  /** 결과를 정한 규칙. Calico·Antrea 면 "<계층> 계층 N번째 규칙", Calico 계층 끝에서 막혔으면 "<계층> 계층" */
  rule?: string;
}
/** 요청 하나의 판정 (GET /security/reach/check) */
export interface ReachCheck {
  at: string;
  from: ResourceRef;
  to: {
    kind: "workload" | "service" | "ip" | "name";
    target: ResourceRef | null;
    host: string;
    pods: number;
  };
  /** 0: 정하지 않음 */
  port: number;
  /** Service 가 Pod 로 넘기는 포트 */
  targetPort: string;
  protocol: string;
  verdict: ReachVerdict;
  steps: ReachStep[];
}

/** 두 묶음 사이의 워크로드 쌍을 판정마다 센 것. 나머지는 막힌 것이다 */
export interface ReachCell {
  pairs: number;
  open: number;
  limited: number;
  unknown: number;
}
export interface ReachRow {
  target: ResourceRef;
  workloads: number;
  /** namespaces 와 차례가 같다 */
  out: ReachCell[];
  in: ReachCell[];
  outsideOut: ReachOutside;
  outsideIn: ReachOutside;
}
/** 네임스페이스, 또는 한 네임스페이스의 워크로드마다 어느 네임스페이스와 통하는지 (GET /security/reach/matrix) */
export interface ReachMatrix {
  at: string;
  collected: boolean;
  namespaces: string[];
  rows: ReachRow[];
}
export interface ReachTestCell {
  verdict: ReachVerdict;
  /** 판정을 정한 관문 */
  stop: ReachStep | null;
}
/** 주소 여러 개를 워크로드마다 시험한 결과 (POST /security/reach/test) */
export interface ReachTest {
  at: string;
  targets: ReachCheck["to"][];
  rows: {
    from: ResourceRef;
    pods: number;
    before: ReachTestCell[];
    after: ReachTestCell[] | null;
  }[];
  omitted: number;
  policies: ReachPreview["policies"] | null;
  impact: ReachImpact | null;
}

/** 클러스터 밖이면 ports 는 허용한 주소다 */
export interface ReachState {
  verdict: ReachVerdict;
  ports: string[];
  except: string[];
}
/** 정책이 바뀌어 판정이 달라진 통신. from 이나 to 가 null 이면 클러스터 밖 */
export interface ReachChange {
  from: ResourceRef | null;
  to: ResourceRef | null;
  before: ReachState;
  after: ReachState;
}
export interface ReachImpact {
  /** 바뀐 정책이 고르는 워크로드 수 */
  workloads: number;
  changes: ReachChange[];
  omitted: number;
}
export interface ReachPreview {
  at: string;
  policies: {
    kind: string;
    namespace: string;
    name: string;
    replaces: boolean;
  }[];
  impact: ReachImpact;
}
export interface PolicyChange {
  at: string;
  change: "Created" | "Updated" | "Deleted";
  policy: AnyRef;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}
export interface PolicyChangesResponse {
  from: string;
  to: string;
  items: PolicyChange[];
  truncated: boolean;
}

export interface SecurityResponse {
  at: string;
  /** false 는 "없다" 가 아니라 "모른다" */
  collected: {
    networkPolicies: boolean;
    podSettings: boolean;
    reports: boolean;
  };
  pods: PodSecurity[];
  policies: NetworkPolicyInfo[];
  admission: AdmissionPolicy[];
  results: { policy: string; counts: Record<string, number> }[];
  resultsOmitted: number;
  violations: Violation[];
  /** 보는 네임스페이스에 지금 걸린 Pod 보안 기준. 예전 백엔드면 없다 */
  namespaces?: NamespacePSA[];
}

export interface PodUsage {
  uid: string;
  namespace: string;
  name: string;
  deleted: boolean;
  /** [유닉스 초, CPU(100만분의 1 코어), 메모리(바이트)] */
  points: [number, number, number][];
}

export interface UsageResponse {
  from: string;
  to: string;
  /** 점 하나가 나타내는 시간. 그 안에서 가장 큰 값이다 */
  stepSeconds: number;
  truncated: boolean;
  items: PodUsage[];
  /** kubescope: 에이전트가 모은 값 (구간의 가장 큰 값). prometheus: Prometheus 에서 읽은 값 */
  source?: "kubescope" | "prometheus";
}

export interface NodeHistory {
  from: string;
  to: string;
  stepSeconds: number;
  /** points 는 [유닉스 초, CPU(마이크로코어), 메모리(바이트)] */
  items: { node: string; points: [number, number, number][] }[];
}

export interface VolumeUsage {
  namespace: string;
  name: string;
  usedBytes: number;
  capacityBytes: number;
}

export interface NodeUsage {
  node: string;
  cpuMilli: number;
  memoryBytes: number;
  at: string;
}

export interface StoryStep {
  at: string;
  /** 재생에 쓰는 시각. at 이 초 단위이면 그 초 안에서 일어난 순서대로 놓은 값이다 */
  playAt?: string;
  /** config = 이어진 ConfigMap 의 값이 바뀜, edit = 워크로드의 내용을 바꾼 도구(source), deploy = Argo CD 동기화(object = Application, message = 커밋) */
  type: "event" | "change" | "edit" | "deploy" | "config" | "security";
  object: ResourceRef;
  reason: string;
  /** deployment-controller, replicaset-controller, default-scheduler, kubelet … ("" 일 수 있다) */
  source: string;
  message?: string;
  severity?: Severity;
  count?: number;
  change?: ChangeType;
  status?: Status;
  prevStatus?: Status | null;
  /** config: 바뀐 ConfigMap 키 중 볼 수 있는 것 */
  keys?: string[];
  keysMore?: boolean;
  keysHidden?: boolean;
  /** security: Tetragon 이 잡은 실행·차단. reason 은 조치(SIGKILL·OVERRIDE·POST·EXEC), message 는 명령줄 */
  target?: string;
  parent?: string;
  hook?: string;
  policies?: string[];
  /** 같은 시도를 잇달아 했으면 마지막 시각 */
  until?: string;
  /** 묶은 기록의 대상이 여럿이다 (target 은 처음 것) */
  targetsMore?: boolean;
  userId?: number | null;
}

/** 관계와 그것이 이어져 있던 시간 */
export interface StoryLink extends GraphEdge {
  /** fromApprox: from 은 이어진 때가 아니라 이어진 것을 처음 안 때다 */
  spans: Array<{ from: string; to: string | null; fromApprox?: boolean }>;
}

export interface StoryResponse {
  from: string;
  to: string;
  truncated: boolean;
  /** 기록이 구간 중간에 시작됐으면 그 시각. from 도 이 값이 된다 */
  recordedFrom?: string | null;
  workload: StoryMember;
  members: StoryMember[];
  steps: StoryStep[];
  /** 구간 안의 Argo CD 배포, 시간순. Application 을 수집하지 않는 클러스터에서는 비어 있다 */
  deploys?: StoryDeploy[];
  /** 워크로드 둘레의 리소스 (Service, Node, ConfigMap …). 이전 백엔드의 응답에는 없다 */
  related?: StoryMember[];
  links?: StoryLink[];
  /** 관계의 시간이 어림값이다 */
  linksApprox?: boolean;
  relatedTruncated?: boolean;
  /** 격리된 파드의 Tetragon 기록을 읽었는지. 격리된 파드가 없으면 state 가 없다 */
  security?: {
    state?: "ok" | "not_configured" | "forbidden" | "unavailable";
    truncated?: boolean;
  };
}

export interface StoryDeploy {
  application: ResourceRef;
  revision: string;
  deployedAt: string;
  repoURL?: string;
  path?: string;
  /** 자동 동기화였나. 모르면 null */
  automated: boolean | null;
  username?: string;
  /** 그 커밋의 제목·작성자와 넣은 PR. 저장소 연결(GitHub App)이 그 저장소를 읽을 수 있을 때만 온다 */
  commit?: GitCommit;
  /** 그 시점에 앱 경로(path)를 마지막으로 바꾼 커밋. 배포 커밋과 다를 때만 (Argo CD 는 저장소의 아무 커밋에나 동기화한다) */
  change?: GitCommit;
}

/** GitHub 에서 읽은 커밋 하나 */
export interface GitCommit {
  /** owner/name */
  repo: string;
  sha: string;
  /** 커밋 메시지의 첫 줄 */
  title: string;
  author: string;
  at: string;
  url: string;
  pulls: Array<{
    number: number;
    title: string;
    url: string;
    author: string;
    mergedAt?: string;
  }>;
  /** 커밋 메시지에 적힌 이슈(#12)와 PR 이 닫는 이슈. 앱에 이슈 읽기 권한이 있을 때만 */
  issues?: Array<{
    number: number;
    title: string;
    url: string;
    state: string;
    author: string;
  }>;
  /** 제목이 가리키는 다른 커밋: 배포 저장소의 "이미지 갱신 a2b1ea0" 이 가리키는 앱 저장소의 커밋. 앱이 읽을 수 있는 저장소에서 찾았을 때만 */
  source?: GitCommit;
}

/** API 서버가 제공하는 종류 하나 (GET /catalog/kinds) */
export interface CatalogKind {
  /** 기본 그룹은 빈 문자열 */
  group: string;
  version: string;
  /** 복수형 이름 (pods) */
  resource: string;
  kind: string;
  namespaced: boolean;
  access: "allowed" | "denied" | "excluded" | "forbidden";
  columns: string[];
  /** 아직 끝까지 읽은 적이 없으면 null */
  count: number | null;
  truncated: boolean;
  listedAt: string | null;
}

export interface CatalogObject {
  group: string;
  resource: string;
  namespace: string;
  name: string;
  uid: string;
  createdAt: string | null;
  cells: Record<string, string>;
  /** CRD 만: 설치한 것. argo:<앱> 또는 helm:<네임스페이스>/<릴리스> */
  installer?: string;
}

export interface ClusterComponent {
  role: "control" | "network" | "storage" | "addon";
  name: string;
  versions: string[];
  pods: number;
}

export interface ClusterChart {
  chart: string;
  /** 워크로드의 라벨. 없으면 빈 문자열 */
  version: string;
  appVersion: string;
  namespace: string;
  release: string;
  workloads: number;
  oldest: string | null;
  app:
    | (ResourceRef & {
        chart: string;
        version: string;
        sync: string;
        health: string;
        syncedAt: string | null;
      })
    | null;
  /** 이 차트를 설치한 것 (ClusterInstall.id) */
  install: string;
}

/** Argo CD 앱이나 Helm 릴리스 하나가 설치한 워크로드 */
export interface ClusterInstall {
  /** argo:<앱> 또는 helm:<네임스페이스>/<릴리스> */
  id: string;
  app: (ResourceRef & { sync: string; health: string }) | null;
  workloads: Array<ResourceRef & { status: Status; reason: string }>;
}

export interface ClusterInfo {
  at: string;
  nodes: Array<{
    node: ResourceRef;
    kubelet: string;
    runtime: string;
    os: string;
    kernel: string;
    arch: string;
    /** 배정된 Pod 의 요청 합과 할당 가능량 (CPU 코어, 메모리 바이트). partial 이면 볼 수 없는 Pod 가 있어 더 클 수 있다 */
    reserved?: { cpu: number; cpuMax: number; memory: number; memoryMax: number; pods: number; podsMax: number; partial: boolean };
  }>;
  components: ClusterComponent[];
  charts: ClusterChart[];
  installs: ClusterInstall[];
}

export interface CatalogObjectsParams {
  group?: string;
  resource?: string;
  namespace?: string;
  q?: string;
  /** 권한의 이름 칸과 같은 뜻 (web-*) */
  name?: string;
  /** 권한의 워크로드 칸과 같은 뜻 */
  owner?: string;
  limit?: number;
  cursor?: string;
}

export interface AuditFilter {
  q: string;
  type: string;
  outcome: string;
  /** 이 시각부터 (RFC 3339). 빈 문자열이면 전체 */
  from: string;
  /** 한 사람이 한 일만 (사용자 ID) */
  actor?: string;
  /** 한 터미널의 열고 닫음과 명령만 */
  session?: string;
}

export interface CatalogObjectsResponse {
  items: CatalogObject[];
  nextCursor: string | null;
}

/** GET /auth/me */
export interface Me {
  /** 로그인을 쓰는 설치인가 */
  enabled: boolean;
  /** 로그인 방식. 둘 중 하나만 쓴다. */
  method?: "" | "oidc" | "local";
  user: { name: string; groups: string[]; expiresAt: string } | null;
}

/* ---------- 권한 관리 (/access/*) ---------- */

/** 관리 권한이면 unit 만, 리소스 권한이면 나머지를 쓴다. "*" 는 모든 값, namespace 의 "" 는 클러스터 범위 리소스. */
export interface AccessScope {
  unit?: string;
  /** 채널 하나 (channel.* 권한). namespace, severity, source 로 볼 수 있는 알림을 좁힌다 (빈 값은 모두) */
  channel?: string;
  severity?: string;
  source?: string;
  namespace: string;
  group: string;
  resource: string;
  /** name 과 owner 는 하나만 쓴다. owner 를 쓰면 빈 문자열 */
  name: string;
  /** 이 워크로드가 만든 것 ("그룹/리소스/이름") */
  owner?: string;
  key?: string;
}

/** 동작 × 대상의 짝마다 권한 하나가 된다. */
export interface AccessStatement {
  actions: string[];
  resources: AccessScope[];
  delegable: boolean;
  expires?: string;
  /** 아직 동작을 고르지 않은 쿠버네티스 권한 묶음. 화면에서만 쓰고 보내지 않는다 */
  cluster?: boolean;
}

/** 미리 확인한 권한 하나. */
export interface AccessPreview {
  permission: string;
  scope: AccessScope;
  statement: number;
  result: "ok" | "forbidden" | "invalid";
}

/** 권한 요청. 다른 사람이 승인하면 정한 시간만큼의 권한이 생긴다. */
export interface AccessRequest {
  id: string;
  user: string;
  userName: string;
  permission: string;
  scope: AccessScope;
  minutes: number;
  reason: string;
  status: "pending" | "approved" | "rejected" | "cancelled" | "expired";
  createdAt: string;
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
  grant?: string;
  /** 내가 승인하거나 거절할 수 있다 */
  canDecide: boolean;
}

/** 권한 확인(dry-run)의 동작 하나. */
export interface AccessCheckItem {
  permission: string;
  allowed: boolean;
  /** 키를 정하지 않고 물었을 때 일부 키만 된다 */
  partial?: boolean;
  /** 이렇게 할 수 있게 해 주는 권한 (내가 볼 수 있는 것만) */
  via: AccessGrant[];
  /** 근거 가운데 내가 볼 수 없는 권한의 수 */
  hidden?: number;
  /** 쿠버네티스 권한(RBAC)이 필요한 동작이면 연결 상태 */
  kubernetes?: ClusterState | "none";
}

export interface AccessCheck {
  root: boolean;
  items: AccessCheckItem[];
}

/** 워크로드를 바꾸는 요청. preview 면 서버가 확인만 하고 바꾸지 않는다. */
export interface WorkloadChange {
  action: "restart" | "scale";
  kind: string;
  namespace: string;
  name: string;
  uid: string;
  replicas?: number;
  /** 확인했을 때의 크기. 그 뒤에 바뀌었으면 서버가 거부한다 */
  from?: number;
  preview?: boolean;
}

/** 만들거나 고치면 어디에 영향이 가는지. 미리보기에서만, 내 권한으로 읽은 만큼만 온다. */
export interface ChangeImpact {
  /** 새로 만들거나 바꿀 Pod 수 */
  pods?: number;
  strategy?: string;
  /** 이 Pod 들로 통신을 보낼 Service */
  services?: string[];
  /** 고치면 더는 보내지 않는 Service */
  lost?: string[];
  /** Service 가 고를 Pod */
  selected?: string[];
  more?: number;
  noPods?: boolean;
  /** 볼 권한이 없어 이름을 빼고 센 것 */
  hidden?: number;
  /** 권한이 없어 확인하지 못한 것 */
  unknown?: string[];
}

export interface CreateResult {
  kind: string;
  namespace: string;
  name: string;
  impact?: ChangeImpact;
  applied: boolean;
  at: string;
}

export interface EditResult {
  /** 바뀌는 곳. 가린 값의 원래 값은 들어 있지 않다 */
  changes: { path: string; before?: unknown; after?: unknown }[];
  more: number;
  /** Pod 템플릿이 바뀐다 */
  rolls: boolean;
  argocd: boolean;
  impact?: ChangeImpact;
  applied: boolean;
  at: string;
}

export interface DeleteResult {
  /** 다시 만들 수 있는 컨트롤러 */
  owner?: string;
  /** Pod 와 함께 사라지는 볼륨이 있다 */
  volatile: boolean;
  argocd: boolean;
  applied: boolean;
  at: string;
}

/** 노드의 배치를 멈추거나(cordon) 다시 연다(uncordon). preview 면 서버가 확인만 한다. */
export interface NodeChange {
  action: "cordon" | "uncordon";
  name: string;
  uid: string;
  preview?: boolean;
}

export interface NodeChangeResult {
  /** 바꾸기 전에 배치가 멈춰 있었나 */
  unschedulable: boolean;
  applied: boolean;
  at: string;
}

export interface DrainRequest {
  name: string;
  uid: string;
  preview?: boolean;
  /** 관리자 없는 Pod 도 쫓아낸다 (다시 생기지 않는다) */
  unmanaged?: boolean;
  /** 로컬 데이터(emptyDir)가 있는 Pod 도 쫓아낸다 (데이터가 사라진다) */
  localData?: boolean;
}

export type DrainResult =
  | "ok"
  | "blocked"
  | "forbidden"
  | "policy"
  | "gone"
  | "error"
  | "left"
  | "skipped";

export interface DrainPod {
  uid: string;
  namespace: string;
  name: string;
  owner?: string;
  /** move: 쫓아낼 것, daemonset·static·finished: 노드에 남는다 */
  group: "move" | "daemonset" | "static" | "finished";
  unmanaged?: boolean;
  localData?: boolean;
  result?: DrainResult;
}

export interface DrainResponse {
  unschedulable: boolean;
  pods: DrainPod[];
  /** 볼 권한이 없는 Pod 의 결과별 수 */
  hidden: Partial<Record<DrainResult, number>>;
  omitted: number;
  applied: boolean;
  at: string;
}

/** kubectl 터미널의 작업 Pod. 셸은 이 Pod 의 터미널(WebSocket)로 연다. */
export interface TerminalOpenResult {
  namespace: string;
  pod: string;
  uid: string;
  container: string;
  expires: string;
}

/** 내 kubectl 터미널 하나의 요약. */
export interface TerminalSession {
  session: string;
  /** kubectl 터미널, 노드 셸, Pod 터미널 */
  kind: "kubectl" | "node" | "pod";
  /** 노드 이름이나 "네임스페이스/Pod" (kubectl 은 없음) */
  target?: string;
  container?: string;
  started: string;
  ended?: string;
  /** 마지막으로 기록이 남은 때 */
  last: string;
  reason?: string;
  commands: number;
  changes: number;
  denied: number;
}

/** 내 터미널 세션 안의 한 줄: 친 명령, 바꾸는 요청, 막힌 요청 */
export interface TerminalSessionLine {
  at: string;
  type: "command" | "change" | "denied";
  text: string;
  approx?: boolean;
  cancelled?: boolean;
  reason?: string;
}

export interface NodeShellResult {
  namespace: string;
  pod: string;
  uid: string;
  container: string;
  expires: string;
}

export interface NodeLogResult {
  text: string;
  truncated: boolean;
  readAt: string;
}

export interface WorkloadChangeResult {
  /** 바꾸기 전의 크기. DaemonSet 은 없다 */
  replicas?: number;
  argocd: boolean;
  onDelete: boolean;
  applied: boolean;
  at: string;
}

export interface AccessPermission {
  id: string;
  label: string;
  management: boolean;
  keyed: boolean;
  /** 쿠버네티스 RBAC 으로 연결하는 권한. 범위는 네임스페이스 하나다 */
  cluster?: boolean;
  /** 클러스터를 바꾸는 권한. 만료(최대 30일)를 꼭 정한다. 최고 관리자는 받지 않아도 쓸 수 있다 */
  change?: boolean;
  /** false 면 아직 없는 기능이라 줄 수 없다 */
  ready: boolean;
  /** 최고 관리자도 따로 받아야 쓸 수 있다 (Secret) */
  explicit?: boolean;
  /** 쓸 수 있는 "그룹/리소스". 비어 있으면 모두 */
  resources: string[];
  implies: string[];
  /** 요청과 다른 사람의 승인으로만 받는다 (긴급 노드 셸) */
  requestOnly?: boolean;
  /** 요청할 수 있는 가장 긴 시간(분) */
  maxMinutes?: number;
  /** 이 권한으로 되는 일 */
  help?: string;
  /** 사람을 관리하지 않는, 기능을 쓰는 권한 (채널, 감사 기록, 보안 관제, 설정) */
  use?: boolean;
  /** 맨 위 관리 영역에만 준다 */
  top?: boolean;
  /** 채널 하나에 줄 수 있다 */
  channel?: boolean;
  /** 채널에서 볼 수 있는 알림을 좁힐 수 있다 */
  alerts?: boolean;
}

/** 쿠버네티스 권한을 실제로 연결한 상태. none 은 받을 사람이 없는 것이다. */
export type ClusterState =
  "applied" | "pending" | "none" | "denied" | "missing" | "conflict" | "error";

export interface AccessGrant {
  id?: string;
  user?: string;
  group?: string;
  permission: string;
  scope: AccessScope;
  delegable: boolean;
  parent?: string;
  expires?: string;
  cluster?: ClusterState;
  /** 역할의 할당으로 받았으면 그 할당. 따로 거둘 수 없고 할당을 거둔다 */
  assignment?: string;
  /** 채널 하나에 준 권한이면 그 채널의 이름 */
  channelName?: string;
}

/** 역할: 미리 만든 권한 묶음. 관리 영역 하나에 속한다. 네임스페이스가 "{namespace}" 인 대상은 할당할 때 정한다. */
export interface AccessRole {
  id: string;
  unit: string;
  name: string;
  description: string;
  statements: AccessStatement[];
  /** {namespace} 자리가 있다 */
  placeholder: boolean;
  /** 내가 볼 수 있는 할당의 수 */
  assigned: number;
  canManage: boolean;
}

/** 역할을 사용자나 그룹에 준 것. */
export interface AccessAssignment {
  id: string;
  role: string;
  user?: string;
  group?: string;
  namespaces: string[];
  expires?: string;
}

/** 역할을 저장하기 전의 확인. sync 는 고칠 때 받은 사람들에게 생길 변화다. */
export interface RoleCheck {
  items: AccessPreview[];
  sync?: { add: number; remove: number } | { denied: true };
}

export interface RbacRule {
  apiGroups?: string[];
  resources?: string[];
  verbs?: string[];
  nonResourceURLs?: string[];
  /** 역할, ServiceAccount 등 정해 둔 리소스의 이름만 온다 */
  resourceNames?: string[];
  nameCount?: number;
}
export interface RbacRisk {
  code:
    | "all"
    | "rbac"
    | "impersonate"
    | "tokens"
    | "secrets"
    | "exec"
    | "nodes"
    | "workloads";
  named: boolean;
}
export interface RbacRole {
  uid: string;
  kind: string;
  namespace: string;
  name: string;
  aggregated: boolean;
  rules: RbacRule[];
  risks: RbacRisk[];
}
export interface RbacSubject {
  kind: string;
  name: string;
  namespace?: string;
}
export interface RbacBinding {
  uid: string;
  kind: string;
  namespace: string;
  name: string;
  roleKind: string;
  roleName: string;
  /** roles 의 uid. 빈 값이면 역할이 없다 */
  role: string;
  subjects: RbacSubject[];
}
/** 강한 권한을 받은 사용자·ServiceAccount 가 마지막으로 바꾼(또는 Secret 을 읽은) 때 */
export interface RbacUsage {
  /** false 면 API 서버 감사 기록이 없다 */
  collected: boolean;
  since: string;
  days: number;
  /** "User:kim", "ServiceAccount:ns/name" 마다 마지막 기록. 없으면 그 기간에 기록이 없다 */
  last: Record<string, string>;
}
export interface RbacResponse {
  at: string;
  collected: boolean;
  roles: RbacRole[];
  bindings: RbacBinding[];
}

/** 쿠버네티스 권한을 맞추는 관리기의 상태. 기록이 없으면 triedAt 이 null 이다. */
export interface BinderStatus {
  triedAt: string | null;
  /** 마지막으로 모두 성공한 시각 */
  okAt: string | null;
  stopped: boolean;
  problem: "" | "read" | "db" | "revoke";
  unrevoked: number;
  applied: number;
  failed: number;
}

export interface AccessMe {
  id: string;
  name: string;
  root: boolean;
  grants: AccessGrant[];
  catalog: AccessPermission[];
  /** 실시간 조회를 함께 배포했는지 */
  live?: boolean;
  /** 지금 쓸 수 있는 기능 권한 (감사 기록, 보안 관제, 설정). 메뉴와 단추를 정하는 데 쓴다 */
  features?: string[];
}

/** 누른 순간에 읽은 ConfigMap 키 하나의 값. binary 면 value 는 base64. */
export interface PodLogs {
  text: string;
  truncated: boolean;
  readAt: string;
}

/** 로그 이어보기가 끝난 이유. lost 는 서버가 이유를 알리지 못하고 끊긴 것이다. */
export type FollowEnd =
  | "ended"
  | "gone"
  | "denied"
  | "logs_unavailable"
  | "unavailable"
  | "timeout"
  | "limit"
  | "shutdown"
  | "lost";

/** 비밀이 있을 수 있는 값은 서버가 가렸다. */
export interface ResourceYaml {
  object: Record<string, unknown>;
  masked: number;
  readAt: string;
}

/** 고친 값은 요청에만 싣고, 답에는 값이 없다. */
export interface ConfigEditResult {
  argocd: boolean;
  applied: boolean;
  at: string;
}

export interface ConfigValue {
  value: string;
  binary: boolean;
  resourceVersion: string;
  readAt: string;
}

/** Secret 은 수집하지 않는다. 화면이 열 때 사용자의 권한으로 읽은 것이다. */
export interface SecretRow {
  name: string;
  type: string;
  keys: number;
  created: string;
}
export interface SecretList {
  items: SecretRow[];
  more: boolean;
  readAt: string;
}
/** 값 보기 권한이 있는 키만 온다. hidden 은 권한이 없어 뺀 키의 수다. */
export interface SecretKeys {
  type: string;
  keys: Array<{ name: string; bytes: number }>;
  hidden: number;
  readAt: string;
}

export interface AccessUnit {
  id: string;
  parent: string;
  /** 맨 위 영역 */
  top?: boolean;
  name: string;
  can: string[];
}
export interface AccessUser {
  id: string;
  unit: string;
  name: string;
  root: boolean;
  disabled: boolean;
  linked: boolean;
  /** 살아 있는 로그인 세션 수 */
  sessions?: number;
  /** 마지막으로 요청한 때 (세션이 있을 때만) */
  seenAt?: string;
}
export interface AccessGroup {
  id: string;
  unit: string;
  name: string;
}

export interface AccessDirectory {
  units: AccessUnit[];
  users: AccessUser[];
  groups: AccessGroup[];
  members: { group: string; user: string }[];
  grants: AccessGrant[];
  /** 예전 서버에는 없다 */
  roles?: AccessRole[];
  assignments?: AccessAssignment[];
}

export interface AuditEntry {
  seq: number;
  at: string;
  /** 사용자 UUID (바뀌지 않음). 예전 로그인 기록은 "login:<계정>" */
  actorId: string;
  /** 그때의 표시 이름. 사용자가 바꿀 수 있다 */
  actor: string;
  /** 로그인 아이디. 12-03 전 기록에는 없다 */
  actorLogin?: string;
  /** 지금의 표시 이름. 사용자가 지워졌으면 "" */
  actorNow?: string;
  action: string;
  target: string;
  outcome: "allowed" | "denied";
  detail: Record<string, unknown>;
  /** 그때의 이름. 예전 기록에는 없다 */
  names?: Record<string, { kind: "user" | "group" | "unit"; name: string }>;
  client?: {
    id?: string;
    ip?: string;
    agent?: string;
    method?: string;
    path?: string;
  };
  reason?: string;
}

export type SchedulingResult = "excluded" | "unknown" | "passed";

/** 고른 시각의 상태로 다시 계산한 배정 조건. passed 는 "확인한 조건에서는 제외할 이유가 없다" 는 뜻이다. */
/** GET /resources/{uid}/paths: Service 로 들어오는 경로와 나눔, 대상 규칙, 지표를 모으는 것 */
export interface PathsResponse {
  at: string;
  service: ResourceRef;
  /** Service 가 고른 돌고 있는 Pod */
  pods: number;
  entries: PathEntry[];
  rules: PathRule[];
  watchers: ResourceRef[];
}
export interface PathEntry {
  /** 입구 (Gateway 등). 비면 메시 안이나 클러스터 안의 요청 */
  via: ResourceRef[];
  route: ResourceRef;
  hosts: string[];
  match: string[];
  timeout?: string;
  retries?: string;
  splits: PathSplit[];
}
export interface PathSplit {
  subset?: string;
  weight?: number;
  /** 판의 라벨을 아는 경우만 */
  pods?: number;
}
export interface PathRule {
  ref: ResourceRef;
  tls?: string;
  outlier?: string;
  subsets: Array<{
    name: string;
    labels: Record<string, string>;
    pods: number;
  }>;
}

export interface SchedulingResponse {
  at: string;
  nodes: {
    node: ResourceRef;
    current: boolean;
    result: SchedulingResult;
    checks: { code: string; result: SchedulingResult; detail: string }[];
  }[];
  partial: boolean;
  notChecked: string[];
}

/** API 토큰 (MCP 등 프로그램이 그 사용자의 권한으로 읽는다). 토큰 값은 만들 때만 받는다. */
export interface ApiToken {
  id: string;
  user: string;
  name: string;
  createdAt: string;
  createdBy: string;
  expiresAt: string;
  lastUsedAt?: string;
}

/** 대화 도구(Slack 등)의 계정. provider 는 도구 이름(slack), team·user 는 그 도구 안의 ID 다. */
export interface ChatAccount {
  provider: string;
  team: string;
  user: string;
}

/** 내 KubeScope 계정에 이어진 대화 도구 계정. 그 계정으로 물으면 챗봇이 내 권한으로 조회한다. */
export interface ChatLink extends ChatAccount {
  id: string;
  createdAt: string;
}

/** 연결 링크가 가리키는 계정 (확인 화면). */
export interface ChatLinkCode extends ChatAccount {
  expiresAt: string;
}

/** 채널의 라벨 조건. Alertmanager 와 같은 뜻 (=~ 는 값 전체가 맞아야 한다). */
export interface ChannelMatcher {
  label: string;
  op: "=" | "!=" | "=~" | "!~";
  value: string;
}

/** 연결 조건을 지난 days 일의 알림·챗봇 글에 대어 본 수 (같은 알림은 한 번) */
export interface RoutePreview {
  days: number;
  total: number;
  match: number;
  /** match 가운데 지금 "기타 알림"에 있는 수 */
  unsorted: number;
  partial?: boolean;
}

export interface ChannelRoute {
  /** any: Alertmanager 알림과 챗봇 글 모두 */
  source: "any" | "alertmanager" | "chatops" | "siem";
  matchers: ChannelMatcher[];
}

/** 채널 (알림함). unsorted 는 어느 조건에도 맞지 않은 알림을 모은 자리 (최고 관리자만). */
/** 챗봇(질문·버튼을 가져가 처리하는 쪽)의 연결 상태. GET /channels 와 함께 온다. */
export interface BotState {
  /** 질문을 가져갈 수 있는 토큰(채널에 묶이지 않은 받는 토큰)이 있다 */
  configured: boolean;
  /** 챗봇이 마지막으로 질문을 가져간 때 */
  seenAt: string | null;
  /** 3분 안에 가져갔다 */
  online: boolean;
}

export interface Channel {
  id: string;
  unit: string;
  name: string;
  description: string;
  /** 관리할 수 있을 때만 온다 */
  routes: ChannelRoute[] | null;
  unread: number;
  firing: number;
  /** 채널을 지울 수 있다 */
  canManage: boolean;
  /** 이름과 연결 조건을 바꿀 수 있다 */
  canEdit?: boolean;
  /** 받는 토큰을 만들고 지울 수 있다 */
  canHook?: boolean;
  canAsk: boolean;
  /** 챗봇 글의 버튼(조치 승인)을 누를 수 있다 */
  canAct?: boolean;
  /** 있으면 이 범위에 맞는 알림만 보인다 (좁힌 권한을 받은 사람) */
  alerts?: { namespace: string; severity: string; source: string }[];
  /** 있으면 질문방: 나만 보고, 챗봇은 내 권한으로 이 그래프의 네임스페이스 안에서만 답한다 */
  room?: RoomTarget;
}

/** 질문방이 가리키는 그래프의 맨 위 리소스 */
export interface RoomTarget {
  uid: string;
  kind: string;
  namespace: string;
  name: string;
}

/** 챗봇 글의 버튼. 누르면 챗봇이 Slack 에서 누른 것처럼 처리한다. */
/** 누른 버튼을 챗봇이 처리하는 중이라는 표시 (asked: 챗봇에게 보내는 중, taken: 챗봇이 받음) */
export interface ChannelActing {
  action: string;
  by: string;
  status: "asked" | "taken" | string;
  at: string;
}

export interface ChannelAction {
  id: string;
  value: string;
  label: string;
  style?: "primary" | "danger" | string;
  confirm?: { title: string; text: string; ok: string };
}

export interface ChannelMessage {
  id: number;
  source: "alertmanager" | "chatops" | "siem" | string;
  kind: "alert" | "bot" | "question" | "answer" | string;
  thread?: string;
  fingerprint?: string;
  /** 챗봇 글의 스레드 답글이면 위 글의 fingerprint (Slack 스레드에 단 상세 조사, 수정안 진행, 바뀌는 줄) */
  parent?: string;
  status?: "firing" | "resolved" | string;
  severity?: string;
  title: string;
  body?: string;
  labels: Record<string, string> | null;
  links: { label: string; url: string }[];
  /** 질문한 사람 (질문만) */
  author?: string;
  authorName?: string;
  actions?: ChannelAction[];
  /** 버튼을 누른 뒤 챗봇이 카드를 고치기 전까지 */
  acting?: ChannelActing;
  startsAt?: string;
  endsAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** 챗봇이 낸 수정안 (설정·코드). 진행 글이 들어간 채널을 볼 수 있으면 보인다. */
export interface FixTarget {
  kind: string;
  namespace: string;
  name: string;
}
/** GET /manifest-hints: YAML 추천이 쓰는 지금 클러스터의 값 (보는 사람이 볼 수 있는 노드·Pod 에서 모은 것) */
/** API 서버 스키마로 만든 필드 표 (`GET /live/schema`). t: o 객체, a 객체 목록, l 값 목록, s 문자열, n 숫자, b 참/거짓 */
export interface ResourceSchemaField {
  t: "o" | "a" | "l" | "s" | "n" | "b";
  d?: string;
  f?: Record<string, ResourceSchemaField>;
  v?: string[];
  r?: string[];
}

export interface ResourceSchema {
  apiVersion: string;
  kind: string;
  fields: ResourceSchemaField;
}

export interface ManifestFacts {
  nodeLabels: Record<string, string[]>;
  taints: { key: string; value?: string; effect: string }[];
  /** namespace 를 줬을 때 그 네임스페이스 Pod 의 라벨 */
  podLabels: Record<string, string[]>;
  /** 네임스페이스의 라벨 (namespaceSelector 추천). 예전 서버는 주지 않는다 */
  namespaceLabels?: Record<string, string[]>;
  images: string[];
}

/** 수정안 PR 의 지금 상태 (연결한 GitHub App 으로 읽는다). */
export interface PullStatus {
  repo: string;
  number: number;
  title: string;
  url: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
  author: string;
  mergedAt?: string;
  mergedBy?: string;
  reviews: { author: string; state: string }[];
  checks: { name: string; status: string; conclusion: string; url: string }[];
  noChecks?: boolean;
  readAt: string;
}
/** pull 이 없으면 reason: no_pr(아직 PR 없음), not_linked(GitHub App 미연결), unreadable(앱이 그 저장소를 못 읽음). */
export interface FixPull {
  pull: PullStatus | null;
  reason?: "no_pr" | "not_linked" | "unreadable";
}
export interface FixStep {
  at: string;
  from: string;
  to: string;
  note?: string;
  /** 누른 사람 (사람이 읽는 이름) */
  by?: string;
}
export interface Fix {
  id: string;
  state: string;
  label: string;
  terminal: boolean;
  kind: "config" | "code" | string;
  incident?: number;
  title: string;
  reason?: string;
  hypothesis?: string;
  repo?: string;
  path?: string;
  branch?: string;
  pr?: number;
  attempts: number;
  error?: string;
  targets: FixTarget[];
  changes: string[];
  impact: string[];
  /** 상세에만 */
  diff?: string;
  history: FixStep[];
  createdBy: string;
  createdVia: "kubescope" | "slack" | "";
  createdAt: string;
  updatedAt: string;
  channel?: string;
  channelName?: string;
  /** 지금 누를 수 있는 버튼 (챗봇이 상태마다 정한다). 수정안이 보이는 채널의 ‘챗봇 조치 승인’ 이 있으면 누른다. */
  actions?: ChannelAction[];
  /** 버튼을 누른 뒤 챗봇이 새 상태를 보내기 전까지 */
  acting?: ChannelActing;
  /** 초안 논의에 초대받았다. channel 이 없으면 이 수정안만 볼 수 있다 */
  invited?: boolean;
  /** 초안 논의의 새 글 수 (논의에 든 사람에게만) */
  news?: number;
  /** 상세에만: 진행 글 (볼 수 있는 채널에 있을 때) */
  message?: ChannelMessage;
  /** 상세에만: 근거인 조사. 진행 글이 달린 스레드의 첫 글(보고서 카드)과, 수정안을 만들기 전에 달린 답글(상세 조사) */
  investigation?: ChannelMessage[];
  /** 반영했는데 나아지지 않았을 때 챗봇이 쓴 원인 분석 */
  retro?: FixRetro;
  /** 조사 근거, 챗봇이 PR 전에 돌린 검사, 반영 확인 기준과 값 (옛 수정안에는 없다) */
  report?: FixReport;
  /** 다시 고치기로 이어진 앞 수정안들 (처음부터 차례로) */
  previous?: string[];
  /** 이 수정안을 다시 고친 새 수정안 */
  next?: string;
}

/** 초안 논의: PR 을 올리기 전 함께 보는 사람과 댓글 */
export interface FixTalk {
  /** 지금 초안의 표시. 줄 댓글을 달 때 함께 보낸다 */
  draft: string;
  /** 댓글을 달 수 있다 (PR 전) */
  open: boolean;
  /** 초대하고 다시 쓰게 할 수 있다 */
  manage: boolean;
  members: { id: string; name: string; by: string; me?: boolean; at: string }[];
  comments: FixComment[];
}

export interface FixComment {
  id: number;
  parent?: number;
  /** 지금 초안의 몇 번째 줄 (0부터). 지난 초안의 줄이거나 전체 댓글이면 없다 */
  line?: number;
  path?: string;
  quote?: string;
  body: string;
  author: string;
  mine: boolean;
  createdAt: string;
  resolved: boolean;
  /** 다시 쓴 챗봇의 답 */
  reply?: { done: boolean; text: string; round: number; at: string };
}

export interface FixReport {
  subject: string;
  category: string;
  /** 수정안을 만들 때 본 조사 근거: 도구 이름(k8s__get_events 등), 요약, KST 시각 */
  evidence: { source: string; summary: string; at?: string }[];
  /** 코드 수정안이면 스택 추적에서 본 파일:줄 함수 */
  frames: string[];
  /** 챗봇이 PR 전에 돌린 검사: pass · running · wait · fail */
  checks: {
    name: string;
    detail: string;
    result: "pass" | "running" | "wait" | "fail" | string;
  }[];
  verify?: {
    query: string;
    op: string;
    threshold: number;
    window: string;
    /** 반영이 끝난 뒤 판정까지 기다리는 분 (창 + 질의 안 범위) */
    waitMinutes: number;
    /** 지켜보기 시작한 때 */
    from?: string;
    /** 수정안을 만들 때의 같은 판정 값, 반영 뒤 판정 값 (예: "15분 동안 최댓값 3 (기준 < 1)") */
    before?: string;
    after?: string;
  };
}

/** 나아지지 않은 수정안의 원인 분석. cause 는 hypothesis_wrong · change_too_small · not_effective · measure_wrong · other */
export interface FixRetro {
  cause: string;
  causeLabel: string;
  summary: string;
  evidence: { source: string; summary: string }[];
  /** build_on(더 고치기) · undo(물리고 다르게) · revert(되돌리기만) */
  recommend: string;
  recommendLabel: string;
  nextHypothesis?: string;
  before?: string;
  after?: string;
  canRework: boolean;
  reworkLeft: number;
}

/** 채널에 글을 넣는 받는 토큰. 토큰 값은 만들 때만 받는다. channel 이 비면 연결 조건으로 나눈다. */
export interface ChannelHook {
  id: string;
  channel: string;
  name: string;
  createdAt: string;
  createdBy: string;
  expiresAt: string;
  lastUsedAt?: string;
}

/** 챗봇이 질문 하나에 답하려고 한 일 (마지막 답과 함께 온다). 도구가 돌려준 내용은 없다. */
export interface ChatbotRun {
  result: string;
  seconds: number;
  costUsd: number;
  llmCalls: number;
  toolCalls: number;
  model?: string;
  stoppedBy?: string;
  tools: {
    tool: string;
    args: Record<string, unknown>;
    status: string;
    ms: number;
  }[];
  /** 묻는 사람의 권한 밖이라 부르지 않은 도구 */
  denied: string[];
}

/** 챗봇에게 한 질문 하나의 감사 기록 */
export interface QuestionAudit {
  seq: number;
  at: string;
  /** 질문 번호. 예전 기록은 0 */
  question: number;
  actorId: string;
  actor: string;
  actorLogin: string;
  actorNow: string;
  /** 채널 ID ("" 은 기타 알림) */
  channel: string;
  /** 지금 이름. 지워졌으면 "" */
  channelName: string;
  room: boolean;
  text: string;
  about: Record<string, string> | null;
  outcome: "allowed" | "denied";
  reason: string;
  answeredAt: string | null;
  run: ChatbotRun | null;
  /** 이 질문의 토큰으로 KubeScope 에 부른 도구 수 (KubeScope 가 직접 센 것) */
  mcpCalls: number;
}

/** 장애 하나: 워크로드 하나에서 가까이 붙어 일어난 문제 구간들. */
export interface IncidentMember {
  resource: ResourceRef;
  start: string;
  /** 아직 이어지면 null */
  end: string | null;
  reasons: string[];
  restarts: number;
  oomKills: number;
}

export interface IncidentWarning {
  resource: ResourceRef;
  reason: string;
  /** Unhealthy 의 검사 종류 */
  probe?: "liveness" | "readiness" | "startup";
  message: string;
  count: number;
  last: string;
}

export interface Incident {
  id: string;
  root: ResourceRef;
  start: string;
  /** 아직 이어지면 null */
  end: string | null;
  /** 짧아도 장애인 이유(크래시, OOM, 이미지 등)나 재시작이 있었다. 아니면 오래 이어진 저하 */
  severe: boolean;
  /** 이유마다 나온 리소스 수. 원인에 가까운 것이 먼저 */
  reasons: { reason: string; resources: number }[];
  restarts: number;
  oomKills: number;
  members: IncidentMember[];
  memberCount: number;
  warnings: IncidentWarning[] | null;
}

export interface IncidentsResponse {
  from: string;
  to: string;
  items: Incident[];
  more: boolean;
}

/** 장애의 근거. level: cause = 기록으로 확인됨, likely = 시간이 맞는 후보, context = 참고 */
export interface IncidentFinding {
  code:
    | "oom"
    | "crash"
    | "capacity"
    | "scheduling"
    | "quota"
    | "limitrange"
    | "volume"
    | "image"
    | "config"
    | "evicted"
    | "liveness"
    | "readiness"
    | "startup"
    | "throttle"
    | "exit"
    | "security"
    | "node"
    | "cpu"
    | "spec"
    | "manual"
    | "rollout"
    | "deploy"
    | "configmap"
    | string;
  level: "cause" | "likely" | "context";
  at?: string;
  resource?: ResourceRef;
  container?: string;
  data: Record<string, unknown>;
}

export interface IncidentRestart {
  at: string;
  pod: ResourceRef;
  container: string;
  reason: string;
  exitCode: number | null;
  count: number;
}

export interface IncidentContainer {
  pod?: ResourceRef;
  name: string;
  image: string;
  requests?: Record<string, string>;
  limits?: Record<string, string>;
  memoryLimitBytes?: number;
  cpuLimitMicro?: number;
}

export interface IncidentEvidence {
  from: string;
  to: string;
  findings: IncidentFinding[];
  restarts: IncidentRestart[];
  containers: IncidentContainer[];
  /** Prometheus 가 있을 때: 장애 30분 전부터 10분 뒤까지 CPU 한도에 막힌 비율(0~1)의 최대 */
  throttle?: { pod: ResourceRef; ratio: number }[];
  usage: UsageResponse | null;
  truncated: boolean;
}

/** 런타임 이상 판단기가 세션 단계를 올린 근거 하나 (GET /security/runtime) */
export interface RuntimeReason {
  code: string;
  score: number;
  text: string;
  match: string;
}

/** 파드 안 세션 하나의 마지막 판단. entry: exec = 밖에서 들어온 셸, rce = 웹 서버가 띄운 셸 */
export interface RuntimeJudgement {
  session: string;
  namespace: string;
  pod: string;
  workload: string;
  entry: string;
  level: "anomalous" | "critical" | string;
  score: number;
  firstAt: string;
  /** 지금 단계로 오른 시각 */
  flaggedAt: string;
  /** 가장 최근 줄 (판단 뒤 신호·명령이 더 쌓이면 갱신) */
  at: string;
  started: string;
  last: string;
  securityTest: boolean;
  reasons: RuntimeReason[];
  commands: string[];
  ref?: ResourceRef;
}

export interface RuntimeResponse {
  state: "ok" | "not_configured" | "unavailable";
  from: string;
  to: string;
  items: RuntimeJudgement[];
  hidden: number;
  truncated: boolean;
  more: boolean;
}

/** 선택 연동 하나 (Helm 값 integrations). available 은 클러스터에 설치돼 있지만 KubeScope 에서 켜지 않은 것. */
export interface Integration {
  id: "tetragon" | "runtimeJudge" | "hubble" | "istio" | "prometheus" | string;
  name: string;
  state: "on" | "off" | "available";
  detected: boolean;
  adds: string;
  setup: string;
  detail?: string;
}

export interface IntegrationList {
  items: Integration[];
  builtin: string[];
}

export interface FlowPeer {
  namespace?: string;
  pod?: string;
  workload?: string;
  ip?: string;
  names?: string[];
  identity?: number;
}

/** Hubble 흐름 묶음: 같은 방향·상대·포트·판정이면 한 줄. HTTP·DNS 는 요청마다. */
export interface FlowSummary {
  first: string;
  last: string;
  count: number;
  verdict: string;
  reason?: string;
  direction: "in" | "out";
  protocol?: string;
  peer: FlowPeer;
  port?: number;
  http?: { method?: string; url?: string; code?: number; protocol?: string };
  dns?: { query: string; ips?: string[]; rcode: number };
  deniedBy?: string[];
}

export interface FlowList {
  state: "ok" | "not_configured" | "forbidden" | "unavailable";
  from: string;
  to: string;
  items: FlowSummary[];
  truncated: boolean;
  /** export: Loki 에 모인 흐름 내보내기(지난 사건), relay: Relay 의 메모리(최근 것만) */
  source?: "export" | "relay";
}

/** PR 의 바뀐 파일 하나. patch 가 없고 truncated 면 GitHub 이 diff 를 주지 않았다 (너무 크거나 이진 파일). */
export interface PullFile {
  path: string;
  prevPath?: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
  truncated?: boolean;
}

export interface PullComment {
  id: number;
  author: string;
  body: string;
  at: string;
  url: string;
}

/** 줄 댓글 스레드. line 이 0 이면 지금 diff 에서 그 줄을 찾을 수 없다 (낡음). side 는 LEFT(지운 쪽)·RIGHT(새 쪽). */
export interface PullThread {
  id: string;
  path: string;
  line: number;
  startLine?: number;
  side: "LEFT" | "RIGHT";
  resolved: boolean;
  outdated: boolean;
  comments: PullComment[];
}

/** PR 에서 일어난 일 하나. */
export interface PullEvent {
  kind:
    | "opened"
    | "committed"
    | "reviewed"
    | "commented"
    | "merged"
    | "closed"
    | "reopened"
    | "ready"
    | "draft"
    | "force_pushed"
    | "review_requested";
  actor?: string;
  at: string;
  state?: string;
  text?: string;
  sha?: string;
  target?: string;
  url?: string;
}

export interface PullReview {
  repo: string;
  number: number;
  headSha: string;
  files: PullFile[];
  threads: PullThread[];
  events: PullEvent[];
  noThreads?: boolean;
  readAt: string;
}

/** 수정안 PR 의 파일·스레드·차례 (`GET /fixes/{id}/review`). reason 은 FixPull 과 같다. */
export interface FixReview {
  review: PullReview | null;
  reason?: "no_pr" | "not_linked" | "unreadable";
}

/** 줄 댓글 하나. line 은 그 쪽(side) 파일의 줄 번호, startLine 이 있으면 여러 줄 */
export interface NewLineComment {
  path: string;
  line: number;
  side: "LEFT" | "RIGHT";
  startLine?: number;
  body: string;
}

export type FixReviewAction =
  "comment" | "reply" | "resolve" | "unresolve" | "submit" | "note";

/** 수정안 PR 에 쓰는 것. action 마다 쓰는 칸이 다르다 */
export interface FixReviewWrite {
  head?: string;
  body?: string;
  comment?: NewLineComment;
  replyTo?: number;
  thread?: string;
  event?: "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
  comments?: NewLineComment[];
}

/** 보안 관제: 심각도 (낮은 것부터) */
export type SIEMSeverity = "info" | "low" | "medium" | "high" | "critical";

/** 보안 관제 경보. 같은 규칙과 열쇠로 열린 경보는 하나다. */
export interface SIEMAlert {
  id: number;
  rule: string;
  key: string;
  severity: SIEMSeverity;
  title: string;
  status: "open" | "ack" | "closed";
  firstAt: string;
  lastAt: string;
  count: number;
  actor?: string;
  namespace?: string;
  note?: string;
  handledBy?: string;
  handledAt?: string;
}

/** 보안 이벤트: 감사 기록, API 서버 감사, Warning 이벤트를 한 형식으로 옮긴 것 */
export interface SIEMEvent {
  seq: number;
  at: string;
  cluster?: string;
  source: "kubescope" | "k8s-audit" | "k8s-event" | string;
  ref: string;
  category: "auth" | "access" | "read" | "change" | "exec" | "runtime" | string;
  action: string;
  actor: string;
  actorId?: string;
  actorKind: "user" | "serviceaccount" | "system" | "chatbot" | string;
  sourceIp?: string;
  namespace?: string;
  kind?: string;
  name?: string;
  node?: string;
  outcome: "allowed" | "denied" | "failed" | string;
  severity: SIEMSeverity;
  summary: string;
  detail: Record<string, unknown>;
}

/** 보안 관제 설정. notifyMin 이 비면 default(SIEM_NOTIFY_SEVERITY)를 쓴다 */
export interface SIEMSettings {
  notifyMin: SIEMSeverity | "";
  default: SIEMSeverity;
  updatedBy?: string;
  updatedAt?: string;
}

/** 경보를 알린 채널 글 */
export interface SIEMAlertPost {
  channel: string;
  channelName: string;
  message: number;
  status: string;
  at: string;
}

/** 탐지 규칙과 켜짐, 최근 7일 경보 수. severity 가 비면 근거 이벤트의 심각도를 따른다. */
export interface SIEMRule {
  id: string;
  title: string;
  description: string;
  severity: SIEMSeverity | "";
  threshold: number;
  windowSeconds: number;
  enabled: boolean;
  recent: number;
  /** 관리자가 화면에서 만든 규칙 */
  custom?: boolean;
  def?: SIEMRuleDef;
  /** 기본 규칙의 기준을 바꿨으면 처음 값 */
  changed?: boolean;
  base?: SIEMRuleLimits;
  updatedBy?: string;
  updatedAt?: string;
}

/** 규칙의 조건. 같은 칸은 "또는", 칸끼리는 "그리고". 행동은 끝이 * 면 앞부분이 같은 것. */
export interface SIEMRuleDef {
  title: string;
  description?: string;
  sources?: string[];
  categories?: string[];
  outcomes?: string[];
  actorKinds?: string[];
  actions?: string[];
  namespaces?: string[];
  kinds?: string[];
  actors?: string[];
  minSeverity?: SIEMSeverity | "";
  groupBy: SIEMGroupBy;
}

export type SIEMGroupBy =
  | "actor"
  | "source_ip"
  | "namespace"
  | "resource"
  | "node"
  | "action";

/** 규칙의 기준: 시간 창 안에 몇 번이면 어느 심각도로 경보 */
export interface SIEMRuleLimits {
  threshold: number;
  windowSeconds: number;
  severity: SIEMSeverity | "";
}

/** 조건을 지난 7일에 대 본 결과 */
export interface SIEMRulePreview {
  events: number;
  keys: number;
  alerts: number;
  sample: string[];
}

/** 조건 칸에 제안할 값 (지난 30일 보안 이벤트에 있던 것) */
export interface SIEMRuleFields {
  actions: string[];
  namespaces: string[];
  kinds: string[];
}

/** 보안 관제 첫 줄의 숫자 */
export interface SIEMSummary {
  /** 아무도 손대지 않은 경보 */
  open: number;
  /** 확인만 한 경보 */
  acked: number;
  /** 닫히지 않은 높음·치명 경보 */
  high: number;
  /** 최근 24시간 보안 이벤트 */
  events: number;
  /** 그 가운데 거부된 것 */
  denied: number;
}

export interface SIEMAlertFilter {
  status: string;
  severity: string;
}

export interface SIEMEventFilter {
  q: string;
  actor: string;
  namespace: string;
  source: string;
  category: string;
  outcome: string;
  severity: string;
  /** 이 시각부터 (RFC 3339). 빈 문자열이면 전체 */
  from: string;
}

/** 비용 단가. mode 가 node 면 노드 한 대의 월 비용(nodeMonth)에서 CPU·메모리 단가를 나눈다 */
export interface CostPrice {
  mode: "rate" | "node";
  currency: "USD" | "KRW";
  cpuHour: number;
  memoryGbHour: number;
  storageGbMonth: number;
  nodeMonth: number;
  /** 단가를 정하지 않아 기본 단가(AWS 일반)를 쓰는 중 */
  default: boolean;
  updatedBy?: string;
  updatedAt?: string;
}

/** 비용 화면. 금액은 모두 한 달 기준, CPU 는 코어, 메모리·저장소는 바이트 */
export interface CostReport {
  /** 요청량만으로 만든 것: 줄일 곳, 놀고 있는 몫, 효율은 아직 모른다 */
  partial?: boolean;
  /** 최대 사용량을 아직 읽는 중이라 24시간 p95 로 먼저 추천했다 */
  refining?: boolean;
  price: CostPrice;
  /** 추천의 기준: peak 는 since 부터(14일까지)의 가장 큰 사용량, p95 는 24시간 p95 (Prometheus 가 없을 때) */
  basis?: { kind: "peak" | "p95"; since?: string };
  rates: { cpuHour: number; memoryGbHour: number; storageGbMonth: number };
  summary: {
    monthly: number;
    compute: number;
    storage: number;
    savings: number;
    idle: number;
    /** 사용 ÷ 요청 (0~1). 사용량을 아는 Pod 가 없으면 null */
    efficiency: number | null;
    measured: number;
    unmeasured: number;
    unknownSize: number;
  };
  /** 줄일 곳. 요청·사용·추천은 Pod 하나 기준 */
  workloads: {
    namespace: string;
    kind: string;
    name: string;
    pods: number;
    cpu: number;
    memory: number;
    cpuUsed: number;
    memoryUsed: number;
    cpuWant: number;
    memoryWant: number;
    monthly: number;
    savings: number;
    /** 요청이 사용보다 작다 */
    under: boolean;
  }[];
  namespaces: {
    namespace: string;
    cpu: number;
    memory: number;
    storage: number;
    total: number;
    efficiency: number | null;
  }[];
  orphans: {
    kind: "PersistentVolumeClaim" | "PersistentVolume";
    namespace?: string;
    name: string;
    phase: string;
    bytes: number;
    monthly: number | null;
  }[];
  /** 남는 노드. 범위가 없는 사람(최고 관리자)에게만 온다 */
  nodes:
    | {
        name: string;
        cpuShare: number;
        memoryShare: number;
        pods: number;
        monthly: number;
      }[]
    | null;
}

/** 화면에서 시작하는 수정안 요청 (비용의 요청 바꾸기, 네트워크 정책 바꾸기, YAML 수정, 만들기). 인계서는 서버가 만든다 */
export interface FixRequestBody {
  kind: "cost" | "policy" | "edit" | "create";
  target: { kind: string; namespace: string; name: string };
  pods?: number;
  cpu?: number;
  cpuWant?: number;
  memory?: number;
  memoryWant?: number;
  cpuUsed?: number;
  memoryUsed?: number;
  /** 비용: 사용량이 며칠 최대인지 (없거나 0 이면 24시간 p95) */
  peakDays?: number;
  summary?: string;
  lines?: string[];
  ingress?: [number, number];
  egress?: [number, number];
  hasIngress?: boolean;
  hasEgress?: boolean;
  /** 만들기: 쓴 YAML (리소스 하나, 5000바이트까지) */
  manifest?: string;
}


/** 감사 기록 요약: 기간 안의 수를 종류·시간·사람으로 나눈 것 */
export interface AuditSummary {
  from: string;
  bucketSeconds: number;
  total: number;
  denied: number;
  people: number;
  types: { key: string; total: number; denied: number }[];
  buckets: { at: string; total: number; denied: number }[];
  actors: {
    id: string;
    name: string;
    login?: string;
    total: number;
    denied: number;
    last: string;
  }[];
  notable: AuditEntry[];
}
