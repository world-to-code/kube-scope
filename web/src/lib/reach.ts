import type { ReachTarget } from "../api/client";
import type { ReachCell, ReachChange, ReachOutside, ReachPeer, ReachState, ReachStep, ReachVerdict, ResourceRef, ReachWorkload } from "../api/types";

export const VERDICT_LABEL: Record<ReachVerdict, string> = {
  allow: "허용",
  limited: "일부 포트만",
  deny: "막힘",
  mixed: "파드마다 다름",
  unknown: "알 수 없음",
};

export const STROKE: Record<ReachVerdict, string> = { allow: "text-st-healthy", limited: "text-st-degraded", mixed: "text-st-degraded", unknown: "text-ink-3", deny: "text-st-error" };

/** 정책으로 본 결론. 상대가 듣고 있는지는 보지 않으므로 "보낼 수 있다" 까지만 말한다. */
export const VERDICT_SENTENCE: Record<ReachVerdict, string> = {
  allow: "보낼 수 있음",
  limited: "정해진 포트로만 보낼 수 있음",
  deny: "보낼 수 없음",
  mixed: "파드마다 다름",
  unknown: "판단할 수 없음",
};

export const STEP_LABEL: Record<ReachStep["kind"], string> = { dns: "DNS 조회", egress: "나가는 정책", service: "Service", ingress: "들어오는 정책" };

const REASON: Record<string, string> = {
  no_policy: "적용되는 정책 없음",
  allowed: "정책이 허용",
  not_listed: "허용 목록에 없음",
  denied: "차단 규칙에 걸림",
  host_network: "노드 네트워크라 정책 대상 아님",
  unclear: "정책만으로는 판단 불가",
  served: "받는 파드로 연결",
  port_not_served: "Service 가 열지 않은 포트",
  no_backend: "받을 파드 없음",
  no_selector: "연결된 파드를 알 수 없음",
};

/** 관문 하나의 까닭. 포트 제한이 있으면 포트를 적는다. */
/** 한 관문에서 왜 그렇게 되는지. from 과 to 는 보내는 곳과 받는 곳의 이름이다. */
export function explainStep(s: ReachStep, from: string, to: string): string {
  const other = s.kind === "ingress" ? from : to;
  const way = s.kind === "ingress" ? "들어오는" : "나가는";
  const names = s.policies.map((p) => p.name).join(", ");
  if (s.kind === "dns") return s.verdict === "deny" ? `${from}에서 DNS 서버로 나갈 수 없어 이름을 주소로 바꾸지 못합니다.` : "이름을 주소로 바꿀 수 있습니다.";
  if (s.kind === "service") return `${stepText(s)}.`;
  if (s.tier === "calico" && s.reason === "not_listed") return `Calico ${s.rule ?? ""}에서 이 파드를 고른 정책(${names})에 맞는 규칙이 없어 막힙니다.`;
  if (s.tier) {
    // 앞 층이 정하면 NetworkPolicy 는 보지 않는다
    const layer = { admin: "관리자 정책", baseline: "기준선 정책", calico: "Calico 정책", antrea: "Antrea 정책", istio: "Istio 정책" }[s.tier];
    const tiered = s.tier !== "admin" && s.tier !== "baseline";
    const by = `${layer} ${names}${s.rule ? ` (${tiered ? s.rule : `규칙 ${s.rule}`})` : ""}`;
    if (s.verdict === "deny") return `${by} 에서 막습니다.`;
    if (s.verdict === "unknown") return `${by} 이 걸리는지 알 수 없습니다.`;
    if (s.verdict === "limited") return `${by} 에서 ${portText(s.ports, s.except)}만 허용합니다.`;
    return `${by} 에서 허용합니다.`;
  }
  if (s.reason === "no_policy") return `${way} 통신을 제한하는 정책이 없습니다.`;
  if (s.reason === "host_network") return "노드 네트워크를 쓰는 파드라 네트워크 정책이 걸리지 않습니다.";
  if (s.reason === "not_listed") return `${names}의 허용 목록에 ${other} 쪽 규칙이 없습니다.`;
  if (s.reason === "denied") return `${names}의 차단 규칙에 걸립니다.`;
  if (s.reason === "unclear") return `${names || "정책"}만 보고는 알 수 없습니다. 실제 주소나 포트에 따라 달라집니다.`;
  return s.verdict === "limited" ? `${names}에서 ${portText(s.ports, s.except)}만 허용합니다.` : `${names}에서 허용합니다.`;
}

export function stepText(s: ReachStep): string {
  if (s.verdict === "limited") return portText(s.ports, s.except);
  if (s.kind === "dns" && s.verdict === "deny") return "이름을 조회할 수 없음";
  return REASON[s.reason] ?? s.reason;
}

const onePort = (p: string) => {
  const [port = "", proto = ""] = p.split("/");
  const name = port === "*" ? "모든" : port;
  return proto === "" || proto === "TCP" ? name : `${name} ${proto}`;
};

export function portText(ports: readonly string[], except: readonly string[] = []): string {
  const base = ports.length > 0 ? `${ports.map(onePort).join(", ")} 포트` : "모든 포트";
  return except.length > 0 ? `${base} (${except.map(onePort).join(", ")} 제외)` : base;
}

export interface ReachGroup {
  namespace: string;
  peers: ReachPeer[];
  /** 통하는 상대 수 (일부 포트만인 것도 센다) */
  open: number;
  /** 모두 같으면 그 판정, 섞여 있으면 null */
  verdict: ReachVerdict | null;
}

const RANK: Record<ReachVerdict, number> = { allow: 0, limited: 1, mixed: 2, unknown: 3, deny: 4 };
export const isOpen = (v: ReachVerdict) => v === "allow" || v === "limited" || v === "mixed";

/** 네임스페이스로 묶는다. 고른 워크로드와 같은 곳이 맨 위, 그다음은 통하는 곳. */
export function groupPeers(peers: readonly ReachPeer[], own: string): ReachGroup[] {
  const by = new Map<string, ReachPeer[]>();
  for (const p of peers) by.set(p.target.namespace, [...(by.get(p.target.namespace) ?? []), p]);
  return [...by.entries()]
    .map(([namespace, list]) => ({
      namespace,
      peers: list.sort((a, b) => RANK[a.verdict] - RANK[b.verdict] || a.target.name.localeCompare(b.target.name)),
      open: list.filter((p) => isOpen(p.verdict)).length,
      verdict: list.every((p) => p.verdict === list[0]?.verdict) ? (list[0]?.verdict ?? null) : null,
    }))
    .sort((a, b) => Number(b.namespace === own) - Number(a.namespace === own) || Number(b.open > 0) - Number(a.open > 0) || a.namespace.localeCompare(b.namespace));
}

export function outsideText(o: ReachOutside): string {
  if (o.verdict !== "limited") return VERDICT_LABEL[o.verdict];
  return `${o.items.length}곳만 허용`;
}

/** 판정이 달라진 통신의 한쪽 글. 클러스터 밖과의 통신이면 포트 자리에 허용한 주소가 온다. */
export function stateText(s: ReachState, outside: boolean): string {
  if (s.verdict !== "limited") return VERDICT_LABEL[s.verdict];
  return outside ? `${s.ports.map((p) => p.replaceAll("/TCP", "").replace(/^\*(?= |$)/, "모든 주소")).join(", ")}만` : portText(s.ports, s.except);
}

export type ImpactKey = "blocked" | "opened" | "narrowed" | "other";
export const IMPACT_LABEL: Record<ImpactKey, string> = { blocked: "새로 막힘", opened: "새로 열림", narrowed: "범위가 바뀜", other: "판단이 바뀜" };

export function impactKey(c: ReachChange): ImpactKey {
  if (c.after.verdict === "deny") return "blocked";
  if (c.before.verdict === "deny") return "opened";
  return isOpen(c.before.verdict) && isOpen(c.after.verdict) ? "narrowed" : "other";
}

/** 정책 YAML 인지. 통신 영향을 볼 수 있는 종류만. */
export const isNetworkPolicyText = (yaml: string) => /^kind:\s*["']?(NetworkPolicy|CiliumNetworkPolicy|CiliumClusterwideNetworkPolicy)["']?\s*(#.*)?$/m.test(yaml);

const HEAD = (name: string, ns: string) => `apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata:\n  name: ${name}\n  namespace: ${ns}\nspec:\n  podSelector: {}\n`;
/** 미리 보기의 시작 글 */
export const TEMPLATES: { label: string; text: (ns: string) => string }[] = [
  { label: "같은 네임스페이스만 받기", text: (ns) => `${HEAD("allow-same-namespace", ns)}  policyTypes: [Ingress]\n  ingress:\n    - from:\n        - podSelector: {}\n` },
  { label: "들어오는 통신 모두 막기", text: (ns) => `${HEAD("default-deny-ingress", ns)}  policyTypes: [Ingress]\n` },
  {
    label: "나가는 통신은 DNS만",
    text: (ns) => `${HEAD("egress-dns-only", ns)}  policyTypes: [Egress]\n  egress:\n    - to:\n        - namespaceSelector:\n            matchLabels:\n              kubernetes.io/metadata.name: kube-system\n      ports:\n        - protocol: UDP\n          port: 53\n        - protocol: TCP\n          port: 53\n`,
  },
];

export interface ImpactRow {
  from: (ResourceRef | null)[];
  to: (ResourceRef | null)[];
  before: ReachState;
  after: ReachState;
}

const uidOf = (r: ResourceRef | null) => r?.uid ?? "";

/** 같은 방향으로 똑같이 달라진 통신을 한 줄로 묶는다. 정책이 고른 쪽(가장 자주 나오는 쪽)을 기준으로 상대가 같은 것끼리 합친다. */
export function impactRows(changes: readonly ReachChange[]): ImpactRow[] {
  const seen = new Map<string, number>();
  for (const c of changes) for (const e of [c.from, c.to]) if (e) seen.set(e.uid, (seen.get(e.uid) ?? 0) + 1);
  const count = (r: ResourceRef | null) => (r ? (seen.get(r.uid) ?? 0) : 0);

  type Part = { inbound: boolean; mine: (ResourceRef | null)[]; peers: (ResourceRef | null)[]; before: ReachState; after: ReachState; what: string };
  const parts = new Map<string, Part>();
  for (const c of changes) {
    const inbound = count(c.to) >= count(c.from);
    const [me, peer] = inbound ? [c.to, c.from] : [c.from, c.to];
    // 밖과의 통신은 포트 자리에 주소가 오므로 글이 같아도 섞지 않는다
    const outside = peer === null && c.after.verdict === "limited";
    const what = JSON.stringify([inbound, outside, c.before, c.after]);
    const key = `${uidOf(me)}|${what}`;
    const part = parts.get(key);
    if (part) part.peers.push(peer);
    else parts.set(key, { inbound, mine: [me], peers: [peer], before: c.before, after: c.after, what });
  }
  // 상대가 똑같은 것을 먼저 합치고, 서로를 상대로 둔 것(자기만 빠진 것)을 그다음에 합친다.
  const merge = (list: Part[], keyOf: (p: Part) => string) => {
    const out = new Map<string, Part>();
    for (const p of list) {
      const same = out.get(keyOf(p));
      if (!same) out.set(keyOf(p), { ...p });
      else {
        const have = new Set(same.peers.map(uidOf));
        same.mine = [...same.mine, ...p.mine];
        same.peers = [...same.peers, ...p.peers.filter((x) => !have.has(uidOf(x)))];
      }
    }
    return [...out.values()];
  };
  const ids = (list: (ResourceRef | null)[]) => [...new Set(list.map(uidOf))].sort().join();
  const once = merge([...parts.values()], (p) => `${p.what}|${ids(p.peers)}`);
  const twice = merge(once, (p) => (p.mine.length > 1 ? `${p.what}|=${ids(p.mine)}` : `${p.what}|${ids([...p.peers, ...p.mine])}`));
  return twice.map((p) => ({ from: p.inbound ? p.peers : p.mine, to: p.inbound ? p.mine : p.peers, before: p.before, after: p.after }));
}

// ── 네임스페이스 단위 ──

/** 네임스페이스를 한 덩어리로 볼 때의 uid (서버와 같다) */
export const NS_PREFIX = "ns:";

/** 고르는 자리에서 쓰는 이름: "네임스페이스/워크로드" 또는 "ns:네임스페이스" */
export const workloadKey = (w: ReachWorkload) => `${w.target.namespace}/${w.target.name}`;
export const endText = (key: string) => (key.startsWith(NS_PREFIX) ? key.slice(NS_PREFIX.length) : key);

export type CellKey = "none" | "open" | "some" | "deny" | "unknown";
export const CELL_LABEL: Record<CellKey, string> = { none: "", open: "허용", some: "일부", deny: "막힘", unknown: "모름" };

export function cellKey(c: ReachCell): CellKey {
  if (c.pairs === 0) return "none";
  if (c.open === c.pairs) return "open";
  if (c.open + c.limited > 0) return "some";
  return c.unknown > 0 ? "unknown" : "deny";
}

export function cellHint(c: ReachCell): string {
  const deny = c.pairs - c.open - c.limited - c.unknown;
  return [c.open > 0 && `허용 ${c.open}`, c.limited > 0 && `일부만 ${c.limited}`, deny > 0 && `막힘 ${deny}`, c.unknown > 0 && `알 수 없음 ${c.unknown}`].filter(Boolean).join(", ");
}

// ── 주소 시험 ──

export const isAddress = (host: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || (host.includes(":") && /^[0-9a-f:.]+$/i.test(host));

/** "github.com:443", "8.8.8.8:53/udp", "https://a.com/x", "[::1]:80", "payments/postgres:5432". 읽을 수 없으면 null */
export function parseTarget(text: string): ReachTarget | null {
  const ns = /^ns:([a-z0-9-]+)(?::(\d{1,5}))?$/.exec(text.trim());
  if (ns) return Number(ns[2] ?? 0) > 65535 ? null : { host: `${NS_PREFIX}${ns[1] ?? ""}`, port: Number(ns[2] ?? 0), protocol: "TCP" };
  const url = /^(https?):\/\/([^/?#]+)/i.exec(text.trim());
  const raw = url?.[2] ?? text.trim();
  const m = /^(\[[0-9a-f:.]+\]|[^:\s]+|[0-9a-f:.]*:[0-9a-f:.]*:[0-9a-f:.]*?)(?::(\d{1,5}))?(?:\/(tcp|udp|sctp))?$/i.exec(raw);
  const host = m?.[1]?.replace(/^\[|\]$/g, "") ?? "";
  if (!m || !/^[A-Za-z0-9:][A-Za-z0-9._:/-]*$/.test(host)) return null;
  const port = m[2] ? Number(m[2]) : url ? (url[1]?.toLowerCase() === "https" ? 443 : 80) : 0;
  if (port > 65535 || (m[2] && port < 1)) return null;
  return { host, port, protocol: (m[3] ?? "TCP").toUpperCase() };
}

export const targetText = (t: ReachTarget) => `${t.host.includes(":") && !t.host.startsWith(NS_PREFIX) ? `[${t.host}]` : t.host}${t.port > 0 ? `:${t.port}` : ""}${t.protocol === "TCP" ? "" : `/${t.protocol.toLowerCase()}`}`;

/** 주소만 허용할 때 클러스터 안의 통신 */
export type Inside = "cluster" | "namespace" | "none";
export const INSIDE_LABEL: Record<Inside, string> = { cluster: "모두 허용", namespace: "같은 네임스페이스만", none: "막음" };

/** 워크로드 하나만 고르는 라벨. 널리 쓰는 이름 라벨이 있으면 그것만 쓴다. */
export function selectorOf(labels: Record<string, string>): Record<string, string> {
  for (const keys of [["app.kubernetes.io/name", "app.kubernetes.io/instance"], ["app"], ["k8s-app"], ["name"]]) {
    const found = keys.filter((k) => labels[k] !== undefined);
    if (found.length > 0) return Object.fromEntries(found.map((k) => [k, labels[k] ?? ""]));
  }
  return labels;
}

/** 적은 주소로만 나가게 하는 정책. DNS 조회는 늘 연다. Cilium 이 아니면 도메인은 넣을 수 없다. */
export function allowOnlyPolicy(o: { namespace: string; selector: Record<string, string> | null; targets: readonly ReachTarget[]; inside: Inside; cilium: boolean }): string {
  const labels = (pad: string) => (o.selector ? `\n${pad}matchLabels:\n${Object.entries(o.selector).map(([k, v]) => `${pad}  ${k}: ${JSON.stringify(v)}`).join("\n")}` : " {}");
  const name = ["allow-listed-egress", o.selector ? Object.values(o.selector)[0] : ""].filter(Boolean).join("-").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-+$/, "").slice(0, 63);
  const meta = (api: string, kind: string) => `apiVersion: ${api}\nkind: ${kind}\nmetadata:\n  name: ${name}\n  namespace: ${o.namespace}\nspec:\n`;
  const cidr = (host: string) => `${host}/${host.includes(":") ? 128 : 32}`;
  if (!o.cilium) {
    const port = (t: ReachTarget) => (t.port > 0 ? `      ports:\n        - protocol: ${t.protocol}\n          port: ${t.port}\n` : "");
    const dns = "    - to:\n        - namespaceSelector:\n            matchLabels:\n              kubernetes.io/metadata.name: kube-system\n          podSelector:\n            matchLabels:\n              k8s-app: kube-dns\n      ports:\n        - protocol: UDP\n          port: 53\n        - protocol: TCP\n          port: 53\n";
    const inside = { cluster: "    - to:\n        - namespaceSelector: {}\n", namespace: "    - to:\n        - podSelector: {}\n", none: "" }[o.inside];
    const list = o.targets.filter((t) => isAddress(t.host)).map((t) => `    - to:\n        - ipBlock:\n            cidr: ${cidr(t.host)}\n${port(t)}`);
    return `${meta("networking.k8s.io/v1", "NetworkPolicy")}  podSelector:${labels("    ")}\n  policyTypes: [Egress]\n  egress:\n${dns}${inside}${list.join("")}`;
  }
  const port = (t: ReachTarget) => (t.port > 0 ? `      toPorts:\n        - ports:\n            - port: "${t.port}"\n              protocol: ${t.protocol}\n` : "");
  const dns = '    - toEndpoints:\n        - matchLabels:\n            k8s:io.kubernetes.pod.namespace: kube-system\n            k8s:k8s-app: kube-dns\n      toPorts:\n        - ports:\n            - port: "53"\n              protocol: ANY\n          rules:\n            dns:\n              - matchPattern: "*"\n';
  const inside = { cluster: "    - toEntities: [cluster]\n", namespace: "    - toEndpoints:\n        - {}\n", none: "" }[o.inside];
  const list = o.targets.map((t) => `${isAddress(t.host) ? `    - toCIDR:\n        - ${cidr(t.host)}\n` : `    - toFQDNs:\n        - matchName: ${t.host}\n`}${port(t)}`);
  return `${meta("cilium.io/v2", "CiliumNetworkPolicy")}  endpointSelector:${labels("    ")}\n  egress:\n${dns}${inside}${list.join("")}`;
}
