import type { Coverage, NetworkPolicyInfo, PodSecurity, ResourceRef } from "../api/types";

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

/** 적용되는 정책 이름. 모르는 것을 "없음" 이라고 하지 않는다. */
export function policyNames(p: PodSecurity): string {
  if (p.ingress === "exempt") return "해당 없음";
  const names = p.policies.map((x) => x.name);
  if (p.ingress === "unknown" || p.egress === "unknown") return names.length > 0 ? `${names.join(", ")} (더 있을 수 있음)` : "알 수 없음";
  return names.join(", ") || "없음";
}

const COVERAGE_RANK: Record<Coverage, number> = { none: 0, unknown: 1, exempt: 2, covered: 3 };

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

export function coverageGroups(pods: readonly PodSecurity[]): PodGroup[] {
  const rank = (g: PodGroup) => Math.min(COVERAGE_RANK[g.sample.ingress], COVERAGE_RANK[g.sample.egress]);
  return groupPods(pods, (p) => [p.ingress, p.egress, p.policies.map((x) => x.uid)]).sort((a, b) => rank(a) - rank(b) || byName(a, b));
}

export const highCount = (p: PodSecurity) => p.findings.filter((f) => f.severity === "high").length;

export function findingGroups(pods: readonly PodSecurity[]): PodGroup[] {
  return groupPods(pods, (p) => [p.settings, p.partial, p.findings]).sort(
    (a, b) => highCount(b.sample) - highCount(a.sample) || b.sample.findings.length - a.sample.findings.length || byName(a, b),
  );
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

const podText = (sel: unknown) => {
  const s = selectorText(sel);
  return s ? `Pod(${s})` : "모든 Pod";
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
