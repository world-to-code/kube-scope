import type {
  ProblemContext,
  ResourceRef,
  StoryResponse,
  StoryStep,
} from "../api/types";
import { explainReason } from "./problems";
import { parseTime } from "./time";

/**
 * 문제 하나의 앞뒤: 기록된 관계로 이어진 일들을 시간 순서로 놓는다.
 * 앞에 일어났다고 원인이라는 뜻은 아니다. 관계가 기록되지 않은 것(같은 노드에 있지 않은 다른 서비스 등)은 잇지 않는다.
 */
export type ChainKind =
  | "deploy"
  | "edit"
  | "config"
  | "rollout"
  | "shared"
  | "warning"
  | "start"
  | "spread";

export interface ChainItem {
  key: string;
  at: number;
  kind: ChainKind;
  /** 이 워크로드와 어떻게 이어졌나 */
  via: string;
  title: string;
  detail?: string;
  object: ResourceRef;
}

export interface Chain {
  before: ChainItem[];
  start: ChainItem;
  after: ChainItem[];
  /** 기록이 이 시각부터라 그 앞은 모른다 (ms) */
  recordedFrom: number | null;
  /** 재연의 단계가 너무 많아 앞부분이 잘렸다 */
  truncated: boolean;
}

/** 문제가 시작되기 전 이만큼과, 시작된 뒤 이만큼을 본다. */
export const CHAIN_BEFORE_MS = 60 * 60_000;
export const CHAIN_AFTER_MS = 30 * 60_000;
/** 서로 다른 이유의 첫 경고는 이만큼까지 */
const MAX_WARNINGS = 3;

const ORDER: Record<ChainKind, number> = {
  deploy: 0,
  edit: 1,
  rollout: 2,
  config: 3,
  shared: 4,
  start: 5,
  warning: 6,
  spread: 7,
};

function viaOf(kind: string, workload: ResourceRef): string {
  if (kind === "Node") return "Pod 가 있는 노드";
  if (kind === "PersistentVolumeClaim" || kind === "PersistentVolume")
    return "Pod 가 쓰는 볼륨";
  if (kind === "ConfigMap") return "쓰는 ConfigMap";
  if (kind === "Application")
    return "이 워크로드를 배포하는 Argo CD Application";
  if (kind === workload.kind) return "이 워크로드";
  return `이 워크로드의 ${kind}`;
}

function keysText(s: {
  keys?: string[];
  keysMore?: boolean;
  keysHidden?: boolean;
}): string | undefined {
  const keys = s.keys ?? [];
  const extra = [
    s.keysMore ? "더 있음" : "",
    s.keysHidden ? "볼 권한이 없는 키 있음" : "",
  ]
    .filter(Boolean)
    .join(", ");
  if (keys.length === 0 && !extra) return undefined;
  return `바뀐 키: ${keys.length > 0 ? keys.join(", ") : "볼 수 있는 키 없음"}${extra ? ` (${extra})` : ""}`;
}

function fromStep(s: StoryStep, workload: ResourceRef): ChainItem | null {
  const at = parseTime(s.at);
  if (at === null) return null;
  const base = {
    key: `${s.type}:${s.object.uid}:${s.at}:${s.reason}`,
    at,
    object: s.object,
    via: viaOf(s.object.kind, workload),
  };
  switch (s.type) {
    case "deploy":
      return {
        ...base,
        kind: "deploy",
        title: "Argo CD 가 배포했습니다",
        detail: s.message ? `커밋 ${s.message.slice(0, 7)}` : undefined,
      };
    case "edit":
      return {
        ...base,
        kind: "edit",
        title: "워크로드의 내용이 바뀌었습니다",
        detail: s.source ? `바꾼 도구: ${s.source}` : undefined,
      };
    case "config":
      return {
        ...base,
        kind: "config",
        title: `ConfigMap ${s.object.name} 의 값이 바뀌었습니다`,
        detail: keysText(s),
      };
    case "change":
      if (s.object.kind === "ReplicaSet" && s.change === "Created")
        return {
          ...base,
          kind: "rollout",
          title: `새 ReplicaSet ${s.object.name} 이 만들어졌습니다 (롤아웃)`,
        };
      return null;
    default:
      return null;
  }
}

/**
 * story 는 문제 시작 앞뒤의 재연, context 는 개요의 문제 맥락이다. since 는 이 워크로드의 문제가 시작된 시각(ms)이다.
 * 둘 다 사용자가 볼 수 있는 것만 담고 있으므로 여기서 더 걸러 낼 것은 없다.
 */
export function buildChain(p: {
  workload: ResourceRef;
  since: number;
  reason: string;
  story: StoryResponse | undefined;
  context: ProblemContext | undefined;
}): Chain {
  const { workload, since } = p;
  const lo = since - CHAIN_BEFORE_MS;
  const hi = since + CHAIN_AFTER_MS;
  const items: ChainItem[] = [];
  const seen = new Set<string>();
  const push = (it: ChainItem | null) => {
    if (!it || it.at < lo || it.at > hi || seen.has(it.key)) return;
    seen.add(it.key);
    items.push(it);
  };

  const warned = new Set<string>();
  for (const s of p.story?.steps ?? []) {
    if (s.type === "event") {
      // 이유마다 첫 경고만. 문제가 시작되기 전 10분부터 센다 (앞서 쌓인 경고가 문제의 시작일 수 있다).
      const at = parseTime(s.at);
      if (
        s.severity !== "WARN" ||
        at === null ||
        at < since - 10 * 60_000 ||
        warned.has(s.reason) ||
        warned.size >= MAX_WARNINGS
      )
        continue;
      warned.add(s.reason);
      push({
        key: `warn:${s.reason}`,
        at,
        kind: "warning",
        via: viaOf(s.object.kind, workload),
        title: `첫 경고: ${explainReason(s.reason) ?? s.reason}`,
        detail: s.message,
        object: s.object,
      });
      continue;
    }
    push(fromStep(s, workload));
  }

  for (const sh of p.context?.shared ?? []) {
    const mine = sh.affected.find((a) => a.root.uid === workload.uid);
    if (!mine) continue;
    const at = parseTime(sh.since);
    const via = viaOf(sh.resource.kind, workload);
    if (at !== null)
      push({
        key: `shared:${sh.resource.uid}`,
        at,
        kind: "shared",
        via,
        title: `${sh.resource.kind} ${sh.resource.name} 에 문제가 있습니다`,
        detail: sh.resource.reason || undefined,
        object: sh.resource,
      });
    for (const other of sh.affected) {
      const t = parseTime(other.since);
      if (other.root.uid === workload.uid || t === null || t < since) continue;
      push({
        key: `spread:${other.root.uid}`,
        at: t,
        kind: "spread",
        via: `같은 ${sh.resource.kind === "Node" ? "노드" : "볼륨"}(${sh.resource.name})를 쓰는 워크로드`,
        title: `${other.root.name} 도 문제가 시작됐습니다`,
        detail: `Pod ${other.pods}개`,
        object: other.root,
      });
    }
  }

  for (const c of p.context?.changed ?? []) {
    if (!c.affected.some((a) => a.root.uid === workload.uid)) continue;
    const at = parseTime(c.at);
    // 재연에 같은 변경이 있으면 그것을 쓴다 (같은 ConfigMap, 1분 안).
    const dup = items.some(
      (it) =>
        it.kind === "config" &&
        it.object.uid === c.resource.uid &&
        at !== null &&
        Math.abs(it.at - at) < 60_000,
    );
    if (at !== null && !dup)
      push({
        key: `config:${c.resource.uid}:${c.at}`,
        at,
        kind: "config",
        via: "쓰는 ConfigMap",
        title: `ConfigMap ${c.resource.name} 의 값이 바뀌었습니다`,
        detail: keysText(c),
        object: c.resource,
      });
    for (const other of c.affected) {
      const t = parseTime(other.since);
      if (other.root.uid === workload.uid || t === null) continue;
      push({
        key: `spread:${other.root.uid}`,
        at: t,
        kind: "spread",
        via: `같은 ConfigMap(${c.resource.name})을 쓰는 워크로드`,
        title: `${other.root.name} 도 문제가 시작됐습니다`,
        detail: `Pod ${other.pods}개`,
        object: other.root,
      });
    }
  }

  const start: ChainItem = {
    key: "start",
    at: since,
    kind: "start",
    via: "이 워크로드",
    title: "이 워크로드의 문제가 시작됐습니다",
    detail: explainReason(p.reason) ?? (p.reason || undefined),
    object: workload,
  };
  const sorted = items.sort(
    (a, b) => a.at - b.at || ORDER[a.kind] - ORDER[b.kind],
  );
  // 같은 시각이면 문제 시작보다 앞에 두는 것: 배포, 내용 수정, 롤아웃, 설정, 공용 리소스의 문제.
  const isBefore = (it: ChainItem) =>
    it.at < since || (it.at === since && ORDER[it.kind] < ORDER.start);
  return {
    before: sorted.filter(isBefore),
    start,
    after: sorted.filter((it) => !isBefore(it)),
    recordedFrom: parseTime(p.story?.recordedFrom ?? null),
    truncated: p.story?.truncated ?? false,
  };
}
