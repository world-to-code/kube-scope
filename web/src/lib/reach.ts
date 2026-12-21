import type { ReachChange, ReachOutside, ReachPeer, ReachState, ReachStep, ReachVerdict, ResourceRef } from "../api/types";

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
