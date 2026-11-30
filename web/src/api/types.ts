// docs/api.md (KubeScope HTTP API v1) 를 손으로 옮긴 타입. 계약이 바뀌면 이 파일부터 고친다.

export type Status = "healthy" | "degraded" | "error" | "pending" | "terminating" | "unknown";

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
  | "Node";

export type EdgeType = "owns" | "runsOn" | "binds" | "selects";
export type Severity = "INFO" | "WARN";
export type ChangeType = "Created" | "Updated" | "Deleted";

export interface ResourceRef {
  uid: string;
  kind: Kind;
  /** 클러스터 범위 리소스(Node, PersistentVolume)는 빈 문자열 */
  namespace: string;
  name: string;
}

export interface Resource extends ResourceRef {
  status: Status;
  reason: string;
  observedAt: string;
  firstSeenAt: string;
  owner: ResourceRef | null;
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
  object: ResourceRef;
}

export interface Meta {
  clusterId: string;
  oldest: string | null;
  newest: string | null;
  retentionDays: number;
  kinds: Kind[];
  namespaces: string[];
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
}

export interface GraphNode extends ResourceRef {
  status: Status;
  reason: string;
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
}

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
  namespace?: string;
  kind?: readonly Kind[];
  status?: readonly Status[];
  q?: string;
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
