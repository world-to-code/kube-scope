import type { Kind, Resource, Summary } from "../api/types";
import { LENS_KINDS, LENSES, lensKind, lensOf, lensRecord, ROLE } from "./lens";
import { STATUS_LABEL, isCompleted, statusRank } from "./status";
import { formatFull, formatRelative, parseTime } from "./time";
import { formatUsage, latest, METRIC_LABEL, pointsOf, type UsageIndex, type UsageMetric, type UsagePoint } from "./usage";
import { nameMatches, parseSearch } from "./search";

// ---------- 묶음 ----------

export type GroupKey = "workloads" | "network" | "config" | "storage" | "operators" | "cluster";

export interface ResourceGroup {
  key: GroupKey;
  label: string;
  kinds: readonly Kind[];
}

/** 역할이 이 묶음인 렌즈 종류 (생태계 프로젝트의 리소스) */
const lensIn = (group: GroupKey) => LENS_KINDS.filter((k) => ROLE[lensOf(k)?.role ?? "observe"].group === group);

/** 왼쪽 메뉴의 "리소스" 묶음과 그 안의 종류. 순서가 곧 탭 순서다. */
export const RESOURCE_GROUPS: readonly ResourceGroup[] = [
  { key: "workloads", label: "워크로드", kinds: ["Pod", "Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "CronJob", ...lensIn("workloads")] },
  { key: "network", label: "네트워크", kinds: ["Service", "EndpointSlice", "Ingress", "Gateway", "HTTPRoute", "GRPCRoute", "IngressClass", "GatewayClass", ...lensIn("network")] },
    // 구성: 앱이 읽는 설정(ConfigMap, Secret 은 화면의 따로 된 탭)과, 워크로드에 거는 규칙(자동 확장, 중단 한도, 할당량, 기본 한도, 우선순위).
  { key: "config", label: "구성", kinds: ["ConfigMap", "HorizontalPodAutoscaler", "PodDisruptionBudget", "ResourceQuota", "LimitRange", "PriorityClass", ...lensIn("config")] },
  { key: "storage", label: "저장소", kinds: ["PersistentVolumeClaim", "PersistentVolume", "StorageClass", "VolumeAttachment", ...lensIn("storage")] },
  // 설치한 프로그램과 그것이 더한 종류. kinds 는 상태까지 수집해 표가 따로 있는 종류다.
  { key: "operators", label: "애드온", kinds: ["Cluster", "InferenceService", "Workflow", "Certificate", ...lensIn("operators")] },
  { key: "cluster", label: "클러스터", kinds: ["Node", "Namespace", "ServiceAccount", "Application", ...lensIn("cluster")] },
];

/** 하나도 없으면 탭을 숨기는 종류. */
export const HIDE_WHEN_EMPTY: ReadonlySet<Kind> = new Set<Kind>([
  "Application", "HorizontalPodAutoscaler", "Gateway", "HTTPRoute", "Namespace", "ServiceAccount", "PodDisruptionBudget", "ResourceQuota", "LimitRange",
  "PriorityClass", "StorageClass", "VolumeAttachment", "IngressClass", "GatewayClass", "GRPCRoute", "Cluster", "InferenceService", "Certificate", "Workflow",
  ...LENS_KINDS,
]);

/** 그룹 종류 탭의 개수 조회 범위. 탭과 메뉴의 미리 불러오기가 같은 키를 쓰도록 한곳에서 만든다. */
export function groupCountScopes(group: ResourceGroup, namespace: string | null): Array<{ kinds: Kind[]; namespace: string | null }> {
  const namespaced = group.kinds.filter((k) => !isClusterScoped(k));
  const cluster = group.kinds.filter((k) => isClusterScoped(k));
  return [
    { kinds: namespaced, namespace },
    { kinds: cluster, namespace: null },
  ].filter((v) => v.kinds.length > 0);
}

export function findGroup(key: string | undefined): ResourceGroup | null {
  return RESOURCE_GROUPS.find((g) => g.key === key) ?? null;
}

export function groupOfKind(kind: string): ResourceGroup | null {
  return RESOURCE_GROUPS.find((g) => g.kinds.some((k) => k === kind)) ?? null;
}

const CLUSTER_SCOPED: ReadonlySet<Kind> = new Set<Kind>(["Node", "PersistentVolume", "Namespace", "StorageClass", "VolumeAttachment", "PriorityClass", "IngressClass", "GatewayClass", ...LENSES.filter((l) => l.cluster).map(lensKind)]);
/** 네임스페이스가 없는 종류. 네임스페이스 필터를 적용하지 않는다. */
export function isClusterScoped(kind: Kind): boolean {
  return CLUSTER_SCOPED.has(kind);
}

// ---------- 수량과 나이 ----------

const BINARY: Record<string, number> = { Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, Pi: 2 ** 50, Ei: 2 ** 60 };
const DECIMAL: Record<string, number> = { n: 1e-9, u: 1e-6, m: 1e-3, "": 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18 };

/** 쿠버네티스 수량 표기("8", "500m", "29336340Ki", "64Gi")를 기본 단위의 수로. 읽을 수 없으면 null. */
export function parseQuantity(q: string | undefined | null): number | null {
  if (typeof q !== "string") return null;
  const m = /^([+-]?\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|Pi|Ei|n|u|m|k|M|G|T|P|E)?$/.exec(q.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] ?? "";
  const mult = BINARY[unit] ?? DECIMAL[unit];
  return mult === undefined || !Number.isFinite(n) ? null : n * mult;
}

/**
 * Pod 전체의 요청량 (스케줄러와 같은 방식으로 에이전트가 계산한 값).
 * 제한은 쓰지 않는다: 사이드카의 제한을 수집하지 않아 합계가 실제보다 작을 수 있다.
 */
export function podRequest(detail: unknown, metric: UsageMetric): number | null {
  const at = (v: unknown, k: string): unknown => (typeof v === "object" && v !== null ? (v as Record<string, unknown>)[k] : undefined);
  const v = at(at(at(at(detail, "spec"), "scheduling"), "requests"), metric);
  return typeof v === "string" ? parseQuantity(v) : null;
}

/** 메모리 수량을 사람이 읽는 단위로: "29336340Ki" → "28.0Gi". */
export function formatMemory(q: string | undefined | null): string {
  const bytes = parseQuantity(q);
  if (bytes === null) return q ? q : "—";
  for (const unit of ["Ti", "Gi", "Mi", "Ki"] as const) {
    const size = BINARY[unit] as number;
    if (bytes >= size) return `${(bytes / size).toFixed(1)}${unit}`;
  }
  return `${Math.round(bytes)}B`;
}

/** CPU 수량을 코어 수로: "8" → "8", "11800m" → "11.8", "500m" → "0.5". */
export function formatCpu(q: string | undefined | null): string {
  const cores = parseQuantity(q);
  if (cores === null) return q ? q : "—";
  return Number.isInteger(cores) ? String(cores) : String(Number(cores.toFixed(2)));
}

/** 만들어진 시각 (ms). summary.createdAt 이 없으면(옛 백엔드, 옛 관측) 처음 본 시각으로 대신한다. */
export function createdAtOf(r: Pick<Resource, "summary" | "firstSeenAt">): number | null {
  return parseTime(r.summary?.createdAt) ?? parseTime(r.firstSeenAt);
}

/** 나이: "40초", "12분", "5시간", "45일". */
export function formatAge(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}초`;
  if (s < 3600) return `${Math.floor(s / 60)}분`;
  if (s < 86_400) return `${Math.floor(s / 3600)}시간`;
  return `${Math.floor(s / 86_400)}일`;
}

// ---------- 열 ----------

export const DASH = "—";

export interface Cell {
  text: string;
  /** 정렬 값. null 은 방향과 상관없이 맨 아래로 간다. */
  sort: number | string | null;
  /** warn·error 면 굵은 글씨와 아이콘으로 강조한다 (색에만 기대지 않는다). */
  tone?: "warn" | "error";
  title?: string;
  /** 0~1. 있으면 글자 옆에 채움 막대를 그린다 (사용률) */
  meter?: number;
  /** 있으면 글자 앞에 작은 추이를 그린다 */
  trend?: { points: readonly UsagePoint[]; from: number; to: number; step: number };
}

export interface TableContext {
  /** 나이와 상대 시간의 기준 (과거 시점을 보는 중이면 그 시점) */
  refTime: number;
  /** 노드 이름 → 현재 사용량. 없으면(과거 시점, 수집 안 함) 사용률 열은 비어 있다 */
  podUsage?: UsageIndex;
  nodeUsage?: ReadonlyMap<string, { cpuMilli: number; memoryBytes: number }>;
  /** "네임스페이스/이름" → PVC 쓴 양과 크기. 없으면 사용 칸이 빈다 */
  volumeUsage?: ReadonlyMap<string, { usedBytes: number; capacityBytes: number }>;
  /** 격리된 채 남아 있는 파드의 uid (보안 탐지로 격리) */
  jailed?: ReadonlySet<string>;
}

/** 사용률이 이 이상이면 강조한다. */
export const USAGE_WARN = 0.85;

/** "쓴 양 / 전체 (비율)" 칸. 전체를 모르면 쓴 양만, 쓴 양을 모르면 빈칸. */
export function usageCell(used: number | undefined, capacity: number | null, fmt: (n: number) => string): Cell {
  if (used === undefined) return { text: DASH, sort: null, title: "현재 사용량이 없습니다 (과거 시점이거나, 사용량을 수집하지 않거나, 붙은 Pod 이 없습니다)" };
  if (capacity === null || capacity <= 0) return { text: fmt(used), sort: used };
  const ratio = used / capacity;
  return {
    text: `${fmt(used)} / ${fmt(capacity)} · ${Math.round(ratio * 100)}%`,
    sort: ratio,
    meter: Math.min(1, Math.max(0, ratio)),
    title: `사용 ${fmt(used)} / 할당 가능 ${fmt(capacity)}`,
    ...(ratio >= USAGE_WARN ? { tone: "warn" as const } : {}),
  };
}

export const coresText = (n: number) => (n >= 10 ? n.toFixed(1) : n.toFixed(2));
export function bytesText(bytes: number): string {
  for (const unit of ["Ti", "Gi", "Mi", "Ki"] as const) {
    const size = BINARY[unit] as number;
    if (bytes >= size) return `${(bytes / size).toFixed(1)}${unit}`;
  }
  return `${Math.round(bytes)}B`;
}

export interface Column {
  id: string;
  label: string;
  /** CSS grid 트랙 */
  track: string;
  align?: "right";
  /** 글자만으로 그리지 않는 열 */
  special?: "status" | "name" | "owner";
  cell: (r: Resource, ctx: TableContext) => Cell;
}

const text = (v: string | undefined | null): Cell => (v ? { text: v, sort: v } : { text: DASH, sort: null });
const count = (v: number | undefined | null): Cell => (typeof v === "number" ? { text: String(v), sort: v } : { text: DASH, sort: null });

/** "준비 1/2". 다 준비되지 않았으면 강조한다 (끝난 Pod 은 빼고). 정렬은 준비 비율, 같으면 원하는 수. */
export function readyCell(s: Summary | null | undefined): Cell {
  if (!s || typeof s.ready !== "number" || typeof s.desired !== "number") return { text: DASH, sort: null };
  // 끝난 Pod(Job 의 Pod 등)은 준비된 컨테이너가 없는 것이 정상이다.
  const short = s.ready < s.desired && s.phase !== "Succeeded";
  return {
    text: `${s.ready}/${s.desired}`,
    sort: (s.desired === 0 ? 1 : s.ready / s.desired) * 1e6 + Math.min(s.desired, 99_999),
    ...(short ? { tone: "warn" as const, title: `${s.desired}개 중 ${s.ready}개만 준비됨` } : {}),
  };
}

/** Service 엔드포인트: 0 이면 오류와 까닭, 일부면 경고. 선택자가 없으면 빈칸 */
export function endpointsCell(s: Summary | null | undefined): Cell {
  if (!s || typeof s.ready !== "number" || typeof s.desired !== "number") return { text: DASH, sort: null, title: "선택자가 없어 엔드포인트를 세지 않습니다" };
  const sort = s.desired === 0 ? -1 : s.ready / s.desired;
  if (s.desired === 0) return { text: "0 · 맞는 Pod 없음", sort, tone: "error", title: "선택자에 맞는 Pod 이 없어 요청을 받을 곳이 없습니다" };
  if (s.ready === 0) return { text: `0/${s.desired} · 준비된 Pod 없음`, sort, tone: "error", title: "맞는 Pod 이 모두 준비되지 않았습니다" };
  if (s.ready < s.desired) return { text: `${s.ready}/${s.desired}`, sort, tone: "warn", title: `${s.desired}개 중 ${s.ready}개만 준비됨` };
  return { text: `${s.ready}/${s.desired}`, sort };
}

/** HPA 개수: 최소~최대 사이 지금 위치를 막대로. 최대에 닿으면 경고 */
export function scaleCell(s: Summary | null | undefined): Cell {
  if (!s || typeof s.ready !== "number" || typeof s.max !== "number") return { text: DASH, sort: null };
  const min = s.min ?? 1;
  const span = Math.max(1, s.max - min);
  const atMax = s.ready >= s.max;
  return {
    text: `${s.ready} · ${min}~${s.max}${atMax ? " · 최대" : ""}`,
    sort: s.ready / s.max,
    meter: Math.min(1, Math.max(0, (s.ready - min) / span)),
    title: `지금 ${s.ready}개 (최소 ${min}, 최대 ${s.max}${typeof s.desired === "number" ? `, 원하는 수 ${s.desired}` : ""})`,
    ...(atMax ? { tone: "warn" as const } : {}),
  };
}

function timeCell(iso: string | undefined, ctx: TableContext): Cell {
  const t = parseTime(iso);
  return t === null ? { text: DASH, sort: null } : { text: formatRelative(t, ctx.refTime), sort: t, title: formatFull(t) };
}

const COL = {
  status: {
    id: "status",
    label: "상태",
    track: "minmax(168px, 1fr)",
    special: "status",
    cell: (r) =>
      isCompleted(r.status, r.reason)
        ? { text: "완료", sort: statusRank(r.status) * 1000 - 1, title: "정상적으로 실행을 마쳤습니다" }
        : { text: r.reason || STATUS_LABEL[r.status], sort: statusRank(r.status) * 1000, title: `${STATUS_LABEL[r.status]}${r.reason ? ` (${r.reason})` : ""}` },
  },
  name: { id: "name", label: "이름", track: "minmax(190px, 2.4fr)", special: "name", cell: (r) => ({ text: r.name, sort: r.name }) },
  namespace: { id: "namespace", label: "네임스페이스", track: "minmax(100px, 0.8fr)", cell: (r) => text(r.namespace) },
  ready: { id: "ready", label: "준비", track: "64px", align: "right", cell: (r) => readyCell(r.summary) },
  owner: {
    id: "owner",
    label: "소유자",
    track: "minmax(150px, 1.3fr)",
    special: "owner",
    cell: (r) => (r.owner ? { text: r.owner.name, sort: `${r.owner.kind}/${r.owner.name}`, title: `${r.owner.kind} ${r.owner.name}` } : { text: DASH, sort: null }),
  },
  phase: { id: "phase", label: "단계", track: "96px", cell: (r) => text(r.summary?.phase) },
  storageClass: { id: "storageClass", label: "StorageClass", track: "minmax(110px, 0.8fr)", cell: (r) => text(r.summary?.storageClass) },
  age: {
    id: "age",
    label: "나이",
    track: "72px",
    align: "right",
    cell: (r, ctx) => {
      const created = createdAtOf(r);
      if (created === null) return { text: DASH, sort: null };
      const known = parseTime(r.summary?.createdAt) !== null;
      return { text: formatAge(ctx.refTime - created), sort: ctx.refTime - created, title: `${formatFull(created)} ${known ? "생성" : "에 처음 관측 (생성 시각 모름)"}` };
    },
  },
} satisfies Record<string, Column>;

const extra = (id: string, label: string, track = "minmax(110px, 0.8fr)"): Column => ({ id, label, track, cell: (r) => text(r.summary?.extra?.[id]) });
const extraNumber = (id: string, label: string, track: string, unit = ""): Column => ({
  id,
  label,
  track,
  align: "right",
  cell: (r) => {
    const v = r.summary?.extra?.[id];
    return v === undefined ? { text: DASH, sort: null } : { text: `${v}${unit}`, sort: Number(v) };
  },
});
const isDefault: Column = { id: "default", label: "기본", track: "72px", cell: (r) => text(r.summary?.extra?.default ? "기본" : undefined) };
const typeColumn = (label: string): Column => ({ id: "type", label, track: "minmax(180px, 1.4fr)", cell: (r) => text(r.summary?.type) });
const hosts: Column = { id: "hosts", label: "호스트", track: "minmax(180px, 1.6fr)", cell: (r) => text(r.summary?.hosts?.join(", ")) };
const gateways: Column = { id: "gateways", label: "Gateway", track: "minmax(160px, 1.2fr)", cell: (r) => text(r.summary?.gateways?.join(", ")) };
/** 경로가 보내는 Service. 비어 있으면 받을 곳이 없다는 뜻이라 경고로. */
const backends: Column = {
  id: "backends",
  label: "가는 곳",
  track: "minmax(180px, 1.4fr)",
  cell: (r) =>
    !r.summary
      ? text(undefined)
      : r.summary.backends?.length
        ? text(r.summary.backends.join(", "))
        : { text: "Service 없음", sort: null, tone: "warn", title: "규칙에 Service 백엔드가 없어 요청을 보낼 곳이 없습니다" },
};

/** 인증서 만료: 앞으로 남은 날. 두 주가 안 남았으면 강조한다. */
export function expiryCell(iso: string | undefined, refTime: number): Cell {
  const t = parseTime(iso);
  if (t === null) return { text: DASH, sort: null };
  const days = Math.floor((t - refTime) / 86_400_000);
  return { text: t <= refTime ? "만료됨" : days === 0 ? "하루 안에" : `${days}일 뒤`, sort: t, title: formatFull(t), ...(days < 14 ? { tone: "warn" as const } : {}) };
}

function podUsageColumn(metric: UsageMetric): Column {
  return {
    id: metric,
    label: METRIC_LABEL[metric],
    track: metric === "cpu" ? "112px" : "116px",
    cell: (r, ctx) => {
      const u = ctx.podUsage;
      const points = pointsOf(u?.pods.get(r.uid), metric);
      if (!u || points.length === 0) return { text: DASH, sort: null, title: "보여 줄 측정값이 없습니다 (과거 시점, 새 Pod, 끝난 Pod 이거나 사용량 보기 권한이 없음)" };
      const now = latest(points, u.to);
      const peak = Math.max(...points.map((p) => p.v));
      return {
        text: now ? formatUsage(now.v, metric) : DASH,
        sort: now ? now.v : null,
        title: `${METRIC_LABEL[metric]}: ${now ? `지금 ${formatUsage(now.v, metric)}` : "최근 3분 동안 측정값 없음"}, 최근 15분 최고 ${formatUsage(peak, metric)}. 그래프의 높이는 Pod 마다 다릅니다`,
        trend: { points, from: u.from, to: u.to, step: u.step },
      };
    },
  };
}

/** 이미지 이름을 짧게: 레지스트리와 앞 경로를 빼고 "마지막 경로:태그". digest 는 앞 7자 */
export function shortImage(image: string): string {
  const at = image.indexOf("@");
  const base = at >= 0 ? image.slice(0, at) : image;
  const digest = at >= 0 ? image.slice(at + 1).replace(/^sha256:/, "").slice(0, 7) : "";
  const name = base.split("/").slice(-2).join("/");
  return digest ? `${name}@${digest}` : name;
}

/** Deployment 준비 칸: 준비/원하는 수, 툴팁에 최신·가용. 새 버전으로 바꾸는 중이면 "1/3 새 버전" */
function rolloutReadyCell(s: Summary | null | undefined): Cell {
  const base = readyCell(s);
  if (!s || typeof s.desired !== "number") return base;
  const extra = `최신 ${s.upToDate ?? 0} · 가용 ${s.available ?? 0}`;
  const rolling = typeof s.upToDate === "number" && s.upToDate < s.desired && s.desired > 0;
  return {
    ...base,
    ...(rolling ? { text: `${base.text} · ${s.upToDate}/${s.desired} 새 버전`, tone: "warn" as const } : {}),
    title: [base.title, extra].filter(Boolean).join(" · "),
  };
}

const deploymentReady: Column = { id: "ready", label: "준비", track: "minmax(64px, auto)", align: "right", cell: (r) => rolloutReadyCell(r.summary) };
const imageColumn: Column = {
  id: "image",
  label: "이미지",
  track: "minmax(180px, 1.6fr)",
  cell: (r) => {
    const all = r.summary?.images ?? [];
    const first = all[0];
    if (!first) return { text: DASH, sort: null };
    return { text: all.length > 1 ? `${shortImage(first)} 외 ${all.length - 1}` : shortImage(first), sort: shortImage(first), title: all.join("\n") };
  },
};
const rolledColumn: Column = { id: "rolledAt", label: "마지막 배포", track: "minmax(96px, 0.6fr)", cell: (r, ctx) => timeCell(r.summary?.rolledAt, ctx) };

const upToDate: Column = { id: "upToDate", label: "최신", track: "64px", align: "right", cell: (r) => count(r.summary?.upToDate) };
const available: Column = { id: "available", label: "가용", track: "64px", align: "right", cell: (r) => count(r.summary?.available) };

const COLUMNS: Record<Kind, readonly Column[]> = {
  Pod: [
    COL.status,
    COL.name,
    COL.namespace,
    COL.ready,
    {
      id: "restarts",
      label: "재시작",
      track: "68px",
      align: "right",
      cell: (r) => {
        const n = r.summary?.restarts;
        if (typeof n !== "number") return { text: DASH, sort: null };
        return n > 0 ? { text: String(n), sort: n, tone: "warn", title: `컨테이너가 ${n}번 다시 시작됐습니다` } : { text: "0", sort: 0 };
      },
    },
    podUsageColumn("cpu"),
    podUsageColumn("memory"),
    { id: "node", label: "노드", track: "minmax(88px, 0.8fr)", cell: (r) => text(r.summary?.node) },
    // IP 와 소유자는 옆 상자에서 본다 (요약의 IP, 관계 탭의 소유 사슬)
    COL.age,
  ],
  Deployment: [COL.status, COL.name, COL.namespace, deploymentReady, imageColumn, rolledColumn, COL.age],
  DaemonSet: [COL.status, COL.name, COL.namespace, COL.ready, upToDate, available, COL.age],
  StatefulSet: [COL.status, COL.name, COL.namespace, COL.ready, COL.age],
  ReplicaSet: [COL.status, COL.name, COL.namespace, COL.ready, COL.owner, COL.age],
  Job: [
    COL.status,
    COL.name,
    COL.namespace,
    {
      id: "result",
      label: "성공/실패",
      track: "96px",
      align: "right",
      cell: (r) => {
        const s = r.summary;
        if (!s || (typeof s.succeeded !== "number" && typeof s.failed !== "number")) return { text: DASH, sort: null };
        const ok = s.succeeded ?? 0;
        const bad = s.failed ?? 0;
        return { text: `${ok}/${bad}`, sort: bad * 1e6 - ok, ...(bad > 0 ? { tone: "warn" as const, title: `${bad}번 실패` } : {}) };
      },
    },
    { id: "completedAt", label: "완료 시각", track: "112px", cell: (r, ctx) => timeCell(r.summary?.completedAt, ctx) },
    COL.owner,
    COL.age,
  ],
  CronJob: [COL.name, COL.namespace, { id: "lastSchedule", label: "마지막 실행", track: "120px", cell: (r, ctx) => timeCell(r.summary?.lastSchedule, ctx) }, COL.age],
  Service: [
    COL.name,
    COL.namespace,
    { id: "endpoints", label: "엔드포인트", track: "minmax(150px, 1fr)", cell: (r) => endpointsCell(r.summary) },
    { id: "type", label: "종류", track: "minmax(104px, 0.6fr)", cell: (r) => text(r.summary?.type) },
    { id: "clusterIP", label: "ClusterIP", track: "minmax(120px, 0.7fr)", cell: (r) => text(r.summary?.clusterIP) },
    { id: "ports", label: "포트", track: "minmax(110px, 0.8fr)", cell: (r) => text(r.summary?.ports?.join(", ")) },
    COL.age,
  ],
  Endpoints: [COL.name, COL.namespace, COL.age],
  EndpointSlice: [COL.name, COL.namespace, { ...COL.ready, label: "준비된 엔드포인트", track: "148px" }, COL.age],
  Ingress: [COL.name, COL.namespace, typeColumn("IngressClass"), hosts, { id: "ip", label: "주소", track: "minmax(120px, 0.8fr)", cell: (r) => text(r.summary?.ip) }, COL.age],
  ConfigMap: [COL.name, COL.namespace, { id: "keys", label: "키 수", track: "80px", align: "right", cell: (r) => count(r.summary?.keys) }, COL.age],
  PersistentVolumeClaim: [
    COL.status,
    COL.name,
    COL.namespace,
    {
      id: "used",
      label: "사용",
      track: "minmax(260px, 1.5fr)",
      cell: (r, ctx) => {
        const u = ctx.volumeUsage?.get(`${r.namespace}/${r.name}`);
        return usageCell(u?.usedBytes, u ? u.capacityBytes : null, bytesText);
      },
    },
    {
      id: "pods",
      label: "쓰는 Pod",
      track: "96px",
      align: "right",
      cell: (r) =>
        typeof r.summary?.pods !== "number"
          ? { text: DASH, sort: null }
          : r.summary.pods === 0
            ? { text: "없음", sort: 0, tone: "warn", title: "이 PVC 를 쓰는 Pod 이 없습니다. 비용의 버려진 저장소와 같은 근거입니다" }
            : { text: String(r.summary.pods), sort: r.summary.pods },
    },
    { id: "volume", label: "볼륨", track: "minmax(160px, 1.6fr)", cell: (r) => text(r.summary?.volume) },
    COL.storageClass,
    COL.age,
  ],
  PersistentVolume: [COL.status, COL.name, COL.phase, { id: "claim", label: "클레임", track: "minmax(160px, 1.4fr)", cell: (r) => text(r.summary?.claim) }, COL.storageClass, COL.age],
  Application: [COL.status, COL.name, COL.namespace, COL.age],
  HorizontalPodAutoscaler: [
    COL.status,
    COL.name,
    COL.namespace,
    { id: "target", label: "대상", track: "minmax(160px, 1.4fr)", cell: (r) => text(r.summary?.target) },
    { id: "scale", label: "개수 (최소~최대)", track: "minmax(190px, 1.2fr)", cell: (r) => scaleCell(r.summary) },
    { id: "metric", label: "목표", track: "minmax(110px, 0.8fr)", cell: (r) => text(r.summary?.metric) },
  ],
  Gateway: [
    COL.status,
    COL.name,
    COL.namespace,
    { id: "class", label: "GatewayClass", track: "minmax(110px, 0.8fr)", cell: (r) => text(r.summary?.type) },
    { id: "ip", label: "주소", track: "minmax(120px, 0.8fr)", cell: (r) => text(r.summary?.ip) },
    { id: "routes", label: "경로 수", track: "80px", align: "right", cell: (r) => count(r.summary?.routes) },
    COL.age,
  ],
  HTTPRoute: [COL.status, COL.name, COL.namespace, hosts, backends, gateways, COL.age],
  GRPCRoute: [COL.status, COL.name, COL.namespace, hosts, backends, gateways, COL.age],
  IngressClass: [COL.name, typeColumn("컨트롤러"), isDefault, COL.age],
  GatewayClass: [COL.status, COL.name, typeColumn("컨트롤러"), COL.age],
  PodDisruptionBudget: [
    COL.status,
    COL.name,
    COL.namespace,
    { ...COL.ready, label: "정상/필요" },
    extraNumber("allowed", "지금 뺄 수 있는 수", "148px"),
    extra("minAvailable", "최소 가용", "96px"),
    extra("maxUnavailable", "최대 중단", "96px"),
    COL.age,
  ],
  ResourceQuota: [COL.name, COL.namespace, extra("tightest", "가장 많이 찬 항목", "minmax(160px, 1.2fr)"), extraNumber("percent", "사용률", "88px", "%"), COL.age],
  LimitRange: [COL.name, COL.namespace, COL.age],
  PriorityClass: [COL.name, extraNumber("value", "우선순위", "120px"), extra("preemption", "선점"), isDefault, COL.age],
  StorageClass: [COL.name, typeColumn("프로비저너"), extra("reclaim", "회수 정책"), extra("binding", "볼륨 연결 시점", "minmax(150px, 1fr)"), isDefault, COL.age],
  VolumeAttachment: [
    COL.status,
    COL.name,
    { id: "volume", label: "볼륨", track: "minmax(160px, 1.4fr)", cell: (r) => text(r.summary?.volume) },
    { id: "node", label: "노드", track: "minmax(96px, 0.8fr)", cell: (r) => text(r.summary?.node) },
    COL.age,
  ],
  Cluster: [COL.status, COL.name, COL.namespace, COL.ready, extra("primary", "주 인스턴스", "minmax(160px, 1.2fr)"), COL.age],
  InferenceService: [COL.status, COL.name, COL.namespace, COL.age],
  Certificate: [COL.status, COL.name, COL.namespace, { id: "notAfter", label: "만료", track: "96px", cell: (r, ctx) => expiryCell(r.summary?.extra?.notAfter, ctx.refTime) }, COL.age],
  Workflow: [COL.status, COL.name, COL.namespace, COL.phase, extra("progress", "진행", "80px"), COL.age],
  // 렌즈: 표에 적은 칸 (백엔드가 summary.extra 에 같은 키로 싣는다)
  ...lensRecord((l) => [COL.status, COL.name, ...(l.cluster ? [] : [COL.namespace]), ...(l.columns ?? []).map((c) => extra(c.key, c.label, "minmax(110px, 1fr)")), COL.age]),
  Namespace: [COL.status, COL.name, COL.phase, COL.age],
  ServiceAccount: [COL.name, COL.namespace, COL.age],
  Node: [
    COL.status,
    COL.name,
    {
      id: "cpuUsage",
      label: "CPU 사용 (코어)",
      track: "minmax(200px,1.2fr)",
      cell: (r, ctx) => {
        const u = ctx.nodeUsage?.get(r.name);
        return usageCell(u ? u.cpuMilli / 1000 : undefined, parseQuantity(r.summary?.cpu), coresText);
      },
    },
    {
      id: "memoryUsage",
      label: "메모리 사용",
      track: "minmax(220px,1.2fr)",
      cell: (r, ctx) => usageCell(ctx.nodeUsage?.get(r.name)?.memoryBytes, parseQuantity(r.summary?.memory), bytesText),
    },
    { id: "cpu", label: "CPU (코어)", track: "104px", align: "right", cell: (r) => ({ text: formatCpu(r.summary?.cpu), sort: parseQuantity(r.summary?.cpu), title: r.summary?.cpu ? `할당 가능 · 쿠버네티스 표기 ${r.summary.cpu}` : undefined }) },
    { id: "memory", label: "메모리", track: "104px", align: "right", cell: (r) => ({ text: formatMemory(r.summary?.memory), sort: parseQuantity(r.summary?.memory), title: r.summary?.memory ? `할당 가능 · 쿠버네티스 표기 ${r.summary.memory}` : undefined }) },
    COL.age,
  ],
};

/** 표가 모르는 종류(사용자 리소스, Argo CD Application 등)도 온다. 그때는 공통 열만 쓴다. */
const GENERIC: readonly Column[] = [COL.status, COL.name, COL.namespace, COL.age];

export function columnsFor(kind: Kind): readonly Column[] {
  return (COLUMNS as Partial<Record<string, readonly Column[]>>)[kind] ?? GENERIC;
}

export function gridTemplate(columns: readonly Column[]): string {
  return columns.map((c) => c.track).join(" ");
}

// ---------- 정렬 ----------

function compareValues(a: number | string | null, b: number | string | null, dir: 1 | -1): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1; // 값이 없는 행은 항상 아래
  if (typeof a === "number" && typeof b === "number") return (a - b) * dir;
  return String(a).localeCompare(String(b), "en", { numeric: true }) * dir;
}

/**
 * 열을 고르지 않았으면(sort 가 빈 문자열이거나 모르는 열) 문제 먼저, 그다음 이름.
 * 고른 열의 값이 같으면 이름으로 가른다.
 */
export function sortResources(rows: readonly Resource[], columns: readonly Column[], sort: string, dir: "asc" | "desc", ctx: TableContext): Resource[] {
  const byName = (a: Resource, b: Resource) => a.name.localeCompare(b.name, "en", { numeric: true }) || a.namespace.localeCompare(b.namespace);
  const column = columns.find((c) => c.id === sort);
  if (!column) return [...rows].sort((a, b) => statusRank(a.status) - statusRank(b.status) || byName(a, b));
  const sign = dir === "desc" ? -1 : 1;
  const keyed = rows.map((r) => ({ r, v: column.cell(r, ctx).sort }));
  keyed.sort((a, b) => compareValues(a.v, b.v, sign) || byName(a.r, b.r));
  return keyed.map((k) => k.r);
}

export function filterRows(rows: readonly Resource[], q: string, statuses: readonly string[]): Resource[] {
  const names = parseSearch(q).names;
  if (names.length === 0 && statuses.length === 0) return [...rows];
  const set = new Set(statuses);
  return rows.filter((r) => (set.size === 0 || set.has(r.status)) && nameMatches(r.name, names));
}

// ---------- 상세 패널의 요약 ----------

export interface Fact {
  label: string;
  value: string;
  tone?: "warn" | "error";
  title?: string;
}

/** 상세 패널에 보여 줄 종류별 사실들. 표의 열과 같은 값을 같은 표기로 쓴다. 없는 값은 줄 자체를 뺀다. */
export function summaryFacts(r: Resource, ctx: TableContext): Fact[] {
  const skip = new Set(["status", "name", "namespace", "owner", "age"]);
  const out: Fact[] = [];
  for (const c of columnsFor(r.kind)) {
    if (skip.has(c.id)) continue;
    const cell = c.cell(r, ctx);
    if (cell.sort === null && cell.text === DASH) continue;
    out.push({ label: c.label, value: cell.text, ...(cell.tone ? { tone: cell.tone } : {}), ...(cell.title ? { title: cell.title } : {}) });
  }
  if (r.kind === "Pod" && r.summary?.phase) out.unshift({ label: "단계", value: r.summary.phase });
  if (r.kind === "Pod" && r.summary?.ip) out.push({ label: "IP", value: r.summary.ip });
  return out;
}

/** 표가 찌그러지지 않는 최소 너비 (px): 각 트랙의 최소 폭 + 열 간격 + 좌우 여백. */
export function tableMinWidth(columns: readonly Column[], gap = 12, padding = 40): number {
  let w = padding + gap * Math.max(0, columns.length - 1);
  for (const c of columns) w += Number(/(\d+)px/.exec(c.track)?.[1] ?? 80);
  return w;
}

/** 열 머리글을 눌렀을 때의 다음 정렬: 오름차순 → 내림차순 → 기본(문제 먼저). */
export function nextSort(current: { sort: string; dir: "asc" | "desc" }, columnId: string): { sort: string; dir: "asc" | "desc" } {
  if (current.sort !== columnId) return { sort: columnId, dir: "asc" };
  if (current.dir === "asc") return { sort: columnId, dir: "desc" };
  return { sort: "", dir: "asc" };
}
