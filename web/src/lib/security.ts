import type { Coverage, NamespacePSA, NetworkPolicyInfo, PodSecurity, ResourceRef, Violation } from "../api/types";

export const COVERAGE_LABEL: Record<Coverage, string> = {
  covered: "정책 적용",
  none: "정책 없음",
  exempt: "대상 아님",
  unknown: "판단 불가",
};

export const COVERAGE_HINT: Record<Coverage, string> = {
  covered: "이 방향을 다루는 정책이 있습니다. 정책에 따라서는 모두 허용할 수도 있으니 내용을 함께 보세요",
  none: "이 방향을 다루는 정책이 없어 네트워크 정책이 통신을 막지 않습니다",
  exempt: "hostNetwork Pod 는 노드의 네트워크를 쓰므로 Pod 네트워크 정책의 대상이 아닙니다",
  unknown: "정책이나 Pod 설정이 아직 수집되지 않았거나, 정책이 너무 크거나, 수집하지 않는 라벨로 고르는 정책입니다",
};

/** 권한 설정에서 눈에 띄는 점. [이름, 설명] */
const FINDING: Record<string, readonly [string, string]> = {
  privileged: ["특권 컨테이너", "노드의 장치와 커널 기능을 거의 그대로 쓸 수 있습니다"],
  hostNetwork: ["노드 네트워크 사용", "노드의 네트워크를 같이 씁니다. Pod 네트워크 정책이 적용되지 않습니다"],
  hostPID: ["노드 프로세스 공유", "노드의 모든 프로세스가 보입니다"],
  hostIPC: ["노드 IPC 공유", "노드 프로세스와 메모리를 공유할 수 있습니다"],
  hostPath: ["노드 경로 마운트", "노드의 파일을 직접 읽거나 쓸 수 있습니다. 어떤 경로인지는 수집하지 않습니다"],
  hostPort: ["노드 포트 사용", "노드의 포트를 바로 엽니다"],
  capabilities: ["넓은 커널 권한 추가", "기본으로 허용되는 것보다 넓은 capability 를 더했습니다"],
  seccompUnconfined: ["시스템 콜 제한 끔", "seccomp 를 Unconfined 로 두었습니다"],
  mayRunAsRoot: ["root 실행을 막지 않음", "매니페스트가 root 실행을 막지 않거나 root 로 지정했습니다. 이미지에 정해진 사용자는 알 수 없습니다"],
  nonRootNotDeclared: ["runAsNonRoot 를 적지 않음", "root 가 아닌 사용자로 실행하지만 runAsNonRoot: true 가 없습니다"],
  capabilitiesAdded: ["커널 권한 추가", "NET_BIND_SERVICE 밖의 capability 를 더했습니다"],
  privilegeEscalation: ["권한 상승을 막지 않음", "allowPrivilegeEscalation: false 가 없습니다"],
  capabilitiesNotDropped: ["기본 커널 권한 유지", "capabilities.drop 에 ALL 이 없습니다"],
  noSeccomp: ["시스템 콜 제한 없음", "seccomp 프로필을 정하지 않았습니다. 노드 설정에 따라 기본 프로필이 쓰일 수 있습니다"],
};

export const findingText = (code: string): readonly [string, string] => FINDING[code] ?? [code, ""];

export interface PodGroup {
  key: string;
  /** 최상위 소유자. 없으면 Pod 자신 */
  target: ResourceRef;
  /** 묶음의 대표. 묶은 기준은 모두 같다 */
  sample: PodSecurity;
  count: number;
}

/** 같은 워크로드의, 설정이 같은 Pod 를 한 줄로 묶는다. 설정이 다르면 (롤아웃 중 등) 따로 둔다. */
export function groupPods(pods: readonly PodSecurity[], signature: (p: PodSecurity) => unknown): PodGroup[] {
  const out = new Map<string, PodGroup>();
  for (const p of pods) {
    const target = p.owner ?? p.pod;
    const key = `${target.uid}|${JSON.stringify(signature(p))}`;
    const g = out.get(key);
    if (g) g.count += 1;
    else out.set(key, { key, target, sample: p, count: 1 });
  }
  return [...out.values()];
}

const byName = (a: PodGroup, b: PodGroup) => a.target.namespace.localeCompare(b.target.namespace) || a.target.name.localeCompare(b.target.name);

export const highCount = (p: PodSecurity) => p.findings.filter((f) => f.severity === "high").length;

/** 쿠버네티스의 파드 보안 기준. restricted 는 baseline 을 포함한다. */
export type PodStandard = "baseline" | "restricted";

export const blockedBy = (p: PodSecurity, level: PodStandard) => (level === "restricted" ? p.findings : p.findings.filter((f) => f.severity === "high"));

/** 고칠 때 매니페스트에 적을 것 */
export const FINDING_FIX: Record<string, string> = {
  privileged: "privileged: false", hostNetwork: "hostNetwork: false", hostPID: "hostPID: false", hostIPC: "hostIPC: false", hostPath: "hostPath 볼륨 빼기", hostPort: "hostPort 빼기",
  capabilities: "capabilities.add 줄이기", capabilitiesAdded: "capabilities.add 는 NET_BIND_SERVICE 만", seccompUnconfined: "seccompProfile.type: RuntimeDefault", noSeccomp: "seccompProfile.type: RuntimeDefault",
  mayRunAsRoot: "runAsNonRoot: true", nonRootNotDeclared: "runAsNonRoot: true", privilegeEscalation: "allowPrivilegeEscalation: false", capabilitiesNotDropped: "capabilities.drop: [ALL]",
};

/** 노드 권한이 원래 필요한 구성 요소의 이름과 까닭 */
export const ROLE_TEXT: Record<NonNullable<PodSecurity["role"]>, readonly [string, string]> = {
  node: ["노드 에이전트", "노드마다 하나씩 도는 DaemonSet 입니다. 노드의 디스크, 네트워크, 프로세스를 다루려고 이 권한을 씁니다"],
  storage: ["저장소 드라이버", "CSI 드라이버입니다. 노드에 볼륨을 붙이려고 노드 경로와 특권이 필요합니다"],
  system: ["쿠버네티스 시스템", "kube-system 의 구성 요소입니다. 클러스터가 돌아가는 데 이 권한이 필요합니다"],
  component: ["구성 요소가 만든 Pod", "같은 네임스페이스의 노드 에이전트나 저장소 드라이버가 띄운 Pod 입니다"],
};

export interface NamespaceStandard {
  namespace: string;
  workloads: number;
  /** 기준에 걸리는 앱 워크로드 수 (고칠 대상) */
  apps: number;
  /** 기준에 걸리지만 권한이 원래 필요한 구성 요소 수 (예외로 둘 대상) */
  components: number;
  /** 지금 걸린 기준 라벨. 모르면 null */
  psa: NamespacePSA | null;
  blocked: PodGroup[];
  /** 설정을 다 보지 못해 통과한다고 할 수 없는 것 */
  unknown: PodGroup[];
  /** 걸린 항목마다 워크로드 수. 많은 것부터 */
  reasons: { code: string; count: number }[];
}

/** 네임스페이스마다, 기준을 걸면 새 파드가 거절될 워크로드를 모은다. 거절될 것이 많은 곳부터. */
export function namespaceStandards(pods: readonly PodSecurity[], level: PodStandard, labels: readonly NamespacePSA[] = []): NamespaceStandard[] {
  const spaces = new Map<string, PodGroup[]>();
  for (const g of groupPods(pods, (p) => [p.settings, p.partial, blockedBy(p, level)])) spaces.set(g.target.namespace, [...(spaces.get(g.target.namespace) ?? []), g]);
  const names = (list: readonly PodGroup[]) => new Set(list.map((g) => g.target.uid)).size;
  return [...spaces]
    .map(([namespace, groups]) => {
      const blocked = groups.filter((g) => blockedBy(g.sample, level).length > 0).sort((a, b) => blockedBy(b.sample, level).length - blockedBy(a.sample, level).length || byName(a, b));
      const counts = new Map<string, Set<string>>();
      for (const g of blocked) for (const f of blockedBy(g.sample, level)) counts.set(f.code, (counts.get(f.code) ?? new Set()).add(g.target.uid));
      return {
        namespace,
        workloads: names(groups),
        apps: names(blocked.filter((g) => !g.sample.role)),
        components: names(blocked.filter((g) => g.sample.role)),
        psa: labels.find((l) => l.name === namespace) ?? null,
        blocked,
        unknown: groups.filter((g) => !blocked.includes(g) && (!g.sample.settings || g.sample.partial)),
        reasons: [...counts].map(([code, set]) => ({ code, count: set.size })).sort((a, b) => b.count - a.count),
      };
    })
    .sort((a, b) => b.apps - a.apps || b.components - a.components || a.namespace.localeCompare(b.namespace));
}

/** 네임스페이스에 거는 라벨의 뜻 */
export function psaText(psa: NamespacePSA | null): string {
  if (!psa) return "";
  if (!psa.enforce) return psa.warn || psa.audit ? `걸린 기준 없음 (경고만: ${psa.warn || psa.audit})` : "걸린 기준 없음";
  return `${psa.enforce} 기준이 걸려 있음`;
}

/** 네임스페이스 한 줄의 판정: 고칠 앱이 있나, 예외로 둘 구성 요소만 있나, 예외가 이미 지정됐나. */
export function standardVerdict(s: Pick<NamespaceStandard, "apps" | "components" | "psa" | "unknown">): { text: string; tone: "bad" | "note" | "ok" | "muted" } {
  if (s.apps > 0) return { text: `앱 ${s.apps}개 거절될 것${s.components > 0 ? ` · 구성 요소 ${s.components}` : ""}`, tone: "bad" };
  if (s.components > 0) return s.psa?.enforce === "privileged" ? { text: `예외 지정됨 · 구성 요소 ${s.components}`, tone: "muted" } : { text: `예외 필요 · 구성 요소 ${s.components}`, tone: "note" };
  if (s.unknown.length > 0) return { text: "일부 확인 못 함", tone: "muted" };
  return { text: "통과", tone: "ok" };
}

/** 같은 문제가 CronJob, Job, Pod 에 거듭 기록되므로 최상위 소유자로 묶는다. */
export function groupViolations(list: readonly Violation[]) {
  const out = new Map<string, { key: string; policy: string; result: string; target: ResourceRef; exists: boolean; items: Violation[] }>();
  for (const v of list) {
    const target = v.owner ?? v.resource;
    const key = `${v.policy}|${v.result}|${target.uid || `${target.kind}/${target.namespace}/${target.name}`}`;
    const g = out.get(key);
    if (g) g.items.push(v);
    else out.set(key, { key, policy: v.policy, result: v.result, target, exists: v.owner !== null || v.exists, items: [v] });
  }
  return [...out.values()];
}

// ── 정책을 읽기 쉬운 문장으로 ─────────────────────────────────────────────────

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.map((x: unknown) => (isRec(x) ? x : {})) : []);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const text = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : JSON.stringify(v));

export interface PolicyLine {
  peer: string;
  ports: string;
}
export interface PolicySection {
  title: string;
  deny: boolean;
  lines: PolicyLine[];
  /** 줄이 없을 때의 설명 */
  empty: string;
}
export interface PolicyRuleText {
  select: string;
  sections: PolicySection[];
}

/** 라벨 선택자. 비어 있으면 null (모두). */
export function selectorText(sel: unknown): string | null {
  if (!isRec(sel)) return null;
  const parts = isRec(sel.matchLabels) ? Object.entries(sel.matchLabels).map(([k, v]) => `${k}=${text(v)}`) : [];
  for (const e of recs(sel.matchExpressions)) {
    const values = strs(e.values).join(", ");
    const key = text(e.key);
    parts.push(e.operator === "Exists" ? `${key} 있음` : e.operator === "DoesNotExist" ? `${key} 없음` : e.operator === "In" ? `${key} 가 (${values}) 중 하나` : e.operator === "NotIn" ? `${key} 가 (${values}) 이 아님` : `${key} ${text(e.operator)}`);
  }
  return parts.length > 0 ? parts.join(", ") : null;
}

/** 네임스페이스 이름 하나만 고르는 라벨이면 그 이름과 나머지 선택자 */
const NAMESPACE_LABELS = ["kubernetes.io/metadata.name", "k8s:io.kubernetes.pod.namespace", "io.kubernetes.pod.namespace"];
function splitNamespace(sel: unknown): [string, unknown] | null {
  if (!isRec(sel) || !isRec(sel.matchLabels)) return null;
  const key = NAMESPACE_LABELS.find((k) => isRec(sel.matchLabels) && k in sel.matchLabels);
  if (!key) return null;
  return [text(sel.matchLabels[key]), { ...sel, matchLabels: Object.fromEntries(Object.entries(sel.matchLabels).filter(([k]) => k !== key)) }];
}

const podText = (sel: unknown) => {
  const s = selectorText(sel);
  return s ? `Pod(${s})` : "모든 파드";
};

const cidrText = (v: Rec) => {
  const except = strs(v.except);
  const base = v.cidr !== undefined ? text(v.cidr) : `CIDR 묶음 ${text(v.cidrGroupRef ?? v)}`;
  return except.length > 0 ? `${base} (${except.join(", ")} 제외)` : base;
};

const portText = (p: Rec) => {
  const port = p.port === undefined ? "모든 포트" : `${text(p.port)}${p.endPort ? `-${text(p.endPort)}` : ""}`;
  const protocol = p.protocol && p.protocol !== "ANY" ? `/${text(p.protocol)}` : "";
  return `${port}${protocol}`;
};

function k8sPeer(p: Rec): string {
  if (isRec(p.ipBlock)) return cidrText(p.ipBlock);
  if (isRec(p.namespaceSelector)) {
    const named = splitNamespace(p.namespaceSelector);
    if (named && selectorText(named[1]) === null) return `${named[0]} 네임스페이스의 ${podText(p.podSelector)}`;
    const ns = selectorText(p.namespaceSelector);
    return `${ns ? `네임스페이스(${ns})` : "모든 네임스페이스"}의 ${podText(p.podSelector)}`;
  }
  return `같은 네임스페이스의 ${podText(p.podSelector)}`;
}

function k8sLines(rules: unknown, field: "from" | "to"): PolicyLine[] {
  return recs(rules).map((r) => {
    const peers = recs(r[field]);
    const ports = recs(r.ports);
    return {
      peer: peers.length > 0 ? peers.map(k8sPeer).join(" 또는 ") : "모든 곳",
      ports: ports.length > 0 ? ports.map(portText).join(", ") : "모든 포트",
    };
  });
}

const LIST_FIELDS: Record<string, (v: unknown, cluster: boolean) => string> = {
  Endpoints: (v, cluster) => {
    const named = splitNamespace(v);
    if (named) return `${named[0]} 네임스페이스의 ${podText(named[1])}`;
    const scoped = cluster || /namespace/.test(JSON.stringify(v));
    return `${scoped ? "" : "같은 네임스페이스의 "}${podText(v)}`;
  },
  Entities: text,
  CIDR: text,
  CIDRSet: (v) => cidrText(isRec(v) ? v : {}),
  FQDNs: (v) => (isRec(v) ? text(v.matchName ?? v.matchPattern ?? v) : text(v)),
  Services: (v) => `Service ${text(v)}`,
  Nodes: (v) => `노드(${selectorText(v) ?? "모두"})`,
};

function ciliumLine(e: Rec, dir: "from" | "to", cluster: boolean): PolicyLine {
  const peers: string[] = [];
  let limited = false;
  for (const [suffix, describe] of Object.entries(LIST_FIELDS)) {
    const list = e[`${dir}${suffix}`];
    if (!Array.isArray(list)) continue;
    limited = true;
    peers.push(...list.map((v: unknown) => describe(v, cluster)));
  }
  const other = strs(e.other);
  let peer = peers.length > 0 ? peers.join(" 또는 ") : limited ? "해당 없음 (빈 목록)" : "모든 곳";
  if (other.length > 0) peer = `${limited ? `${peer}, ` : ""}해석하지 않는 조건: ${other.join(", ")}`;
  const ports = recs(e.toPorts).map((tp) => {
    const list = recs(tp.ports).map(portText).join(", ") || "모든 포트";
    const l7 = strs(tp.l7);
    return l7.length > 0 ? `${list} (${l7.join(", ")} 규칙으로 더 제한)` : list;
  });
  if (Array.isArray(e.icmps)) ports.push("ICMP");
  return { peer, ports: ports.length > 0 ? ports.join(", ") : "모든 포트" };
}

const IN = "들어오는 통신";
const OUT = "나가는 통신";

export function describePolicy(p: Pick<NetworkPolicyInfo, "kind" | "detail">): PolicyRuleText[] {
  if (p.kind === "NetworkPolicy") {
    const spec = isRec(p.detail.spec) ? p.detail.spec : {};
    const listed = strs(spec.policyTypes);
    const types = listed.length > 0 ? listed : ["Ingress", ...(recs(spec.egress).length > 0 ? ["Egress"] : [])];
    const empty = "이 정책이 허용하는 통신은 없습니다 (다른 정책이 허용할 수는 있습니다)";
    const sections: PolicySection[] = [];
    if (types.includes("Ingress")) sections.push({ title: `${IN} 허용`, deny: false, lines: k8sLines(spec.ingress, "from"), empty });
    if (types.includes("Egress")) sections.push({ title: `${OUT} 허용`, deny: false, lines: k8sLines(spec.egress, "to"), empty });
    return [{ select: podText(spec.podSelector), sections }];
  }
  const cluster = p.kind === "CiliumClusterwideNetworkPolicy";
  return recs(p.detail.rules).map((r) => {
    const sections: PolicySection[] = [];
    const add = (key: string, title: string, dir: "from" | "to", deny: boolean) => {
      const entries = recs(r[key]);
      if (entries.length > 0) sections.push({ title: `${title} ${deny ? "차단" : "허용"}`, deny, lines: entries.map((e) => ciliumLine(e, dir, cluster)), empty: "" });
    };
    add("ingress", IN, "from", false);
    add("ingressDeny", IN, "from", true);
    add("egress", OUT, "to", false);
    add("egressDeny", OUT, "to", true);
    return { select: r.endpointSelector === undefined ? `노드(${selectorText(r.nodeSelector) ?? "모두"})` : podText(r.endpointSelector), sections };
  });
}
