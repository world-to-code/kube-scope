import type { Coverage, NetworkPolicyInfo, ReachCheck, ReachMap, ReachPeer, ReachStep, ReachVerdict, ReachWorkload, ResourceRef } from "../src/api/types";

// 데모의 네트워크 정책: shop 은 들어오는 통신을, payments 는 양쪽을 제한한다. 나머지 네임스페이스에는 정책이 없다.
type Policy = { uid: string; kind: "NetworkPolicy" | "CiliumNetworkPolicy"; namespace: string; name: string };
const SHOP: Policy = { uid: "np-shop", kind: "NetworkPolicy", namespace: "shop", name: "shop-ingress" };
const DENY: Policy = { uid: "np-payments", kind: "NetworkPolicy", namespace: "payments", name: "default-deny" };
const PAY: Policy = { uid: "cnp-payments", kind: "CiliumNetworkPolicy", namespace: "payments", name: "payments-allow" };

const inNamespace = (ns: string) => ({ matchLabels: { "k8s:io.kubernetes.pod.namespace": ns } });
export const POLICIES: Omit<NetworkPolicyInfo, "pods">[] = [
  { ...SHOP, readable: true, detail: { spec: { podSelector: {}, policyTypes: ["Ingress"], ingress: [
    { from: [{ podSelector: {} }] },
    { from: [{ namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "ingress-nginx" } } }], ports: [{ protocol: "TCP", port: 8080 }] },
  ] } } },
  { ...DENY, readable: true, detail: { spec: { podSelector: {}, policyTypes: ["Ingress", "Egress"] } } },
  { ...PAY, readable: true, detail: { rules: [{ endpointSelector: {},
    ingress: [{ fromEndpoints: [{}] }, { fromEndpoints: [inNamespace("shop"), inNamespace("ingress-nginx")], toPorts: [{ ports: [{ port: "8080", protocol: "TCP" }] }] }],
    egress: [{ toEndpoints: [{}] }, { toEndpoints: [inNamespace("kube-system")], toPorts: [{ ports: [{ port: "53", protocol: "ANY" }] }] }, { toFQDNs: [{ matchName: "api.stripe.com" }, { matchPattern: "*.toss.im" }], toPorts: [{ ports: [{ port: "443", protocol: "TCP" }] }] }] }] } },
];

export interface MockWorkload {
  target: ResourceRef;
  pods: number;
}
type Side = { verdict: ReachVerdict; reason: string; policies: Policy[]; ports: string[] };
const side = (verdict: ReachVerdict, reason: string, policies: Policy[] = [], ports: string[] = []): Side => ({ verdict, reason, policies, ports });
const isHost = (t: ResourceRef) => t.kind === "DaemonSet";
const PORT: Record<string, number> = { postgres: 5432, redis: 6379, coredns: 53, opensearch: 9200, minio: 9000 };
const portOf = (t: ResourceRef) => PORT[t.name] ?? 8080;

function limited(ports: string[], port: string, proto: string, policy: Policy, closed: Policy[]): Side {
  if (!port) return side("limited", "allowed", [policy], ports);
  return ports.some((p) => p === port || p === `${port}/${proto}`) ? side("allow", "allowed", [policy]) : side("deny", "not_listed", closed);
}

function ingress(to: ResourceRef, from: ResourceRef, port: string, proto: string): Side {
  if (isHost(to)) return side("allow", "host_network");
  const policy = to.namespace === "shop" ? SHOP : to.namespace === "payments" ? PAY : null;
  if (!policy) return side("allow", "no_policy");
  const closed = policy === PAY ? [DENY, PAY] : [SHOP];
  if (isHost(from)) return side("unknown", "unclear", closed);
  if (from.namespace === to.namespace) return side("allow", "allowed", [policy]);
  if (from.namespace === "ingress-nginx" || (policy === PAY && from.namespace === "shop")) return limited(["8080/TCP"], port, proto, policy, closed);
  return side("deny", "not_listed", closed);
}

function egress(from: ResourceRef, to: ResourceRef | string, port: string, proto: string): Side {
  if (isHost(from)) return side("allow", "host_network");
  if (from.namespace !== "payments") return side("allow", "no_policy");
  const closed = [DENY, PAY];
  if (typeof to === "string") return to === "api.stripe.com" || /^[^.]+\.toss\.im$/.test(to) ? limited(["443/TCP"], port, proto, PAY, closed) : /^[\d.]+$/.test(to) ? side("unknown", "unclear", closed) : side("deny", "not_listed", closed);
  if (to.namespace === "payments") return side("allow", "allowed", [PAY]);
  if (to.namespace === "kube-system" && !isHost(to)) return limited(["53"], port, proto, PAY, closed);
  return side("deny", "not_listed", closed);
}

const coverage = (t: ResourceRef, dir: "in" | "out"): Coverage => (isHost(t) ? "exempt" : t.namespace === "payments" || (t.namespace === "shop" && dir === "in") ? "covered" : "none");
const workload = (w: MockWorkload): ReachWorkload => ({ ...w, ingress: coverage(w.target, "in"), egress: coverage(w.target, "out") });

function between(from: MockWorkload, to: MockWorkload, shown: MockWorkload): ReachPeer {
  const o = egress(from.target, to.target, "", "TCP");
  const i = ingress(to.target, from.target, "", "TCP");
  const denied = [o.verdict === "deny" && "egress", i.verdict === "deny" && "ingress"].filter(Boolean);
  const verdict: ReachVerdict = denied.length > 0 ? "deny" : o.verdict === "unknown" || i.verdict === "unknown" ? "unknown" : o.verdict === "limited" || i.verdict === "limited" ? "limited" : "allow";
  return { ...shown, verdict, ports: verdict === "limited" ? [...o.ports, ...i.ports] : [], except: [], blocked: denied.length === 2 ? "both" : ((denied[0] || "") as ReachPeer["blocked"]) };
}

export function reachMap(all: readonly MockWorkload[], at: string, inScope: (ns: string) => boolean, uid: string): ReachMap {
  const me = all.find((w) => w.target.uid === uid);
  const others = me ? all.filter((w) => w !== me) : [];
  const closed = (dir: "in" | "out") => me && coverage(me.target, dir) === "covered";
  return {
    at, collected: true, workloads: all.filter((w) => inScope(w.target.namespace)).map(workload), subject: me ? workload(me) : null,
    out: me ? others.map((w) => between(me, w, w)) : [],
    in: me ? others.map((w) => between(w, me, w)) : [],
    outsideIn: me ? { verdict: closed("in") ? "deny" : "allow", items: [] } : null,
    outsideOut: me ? (closed("out") ? { verdict: "limited", items: [{ address: "api.stripe.com", ports: ["443/TCP"] }, { address: "*.toss.im", ports: ["443/TCP"] }] } : { verdict: "allow", items: [] }) : null,
  };
}

/** 요청 하나를 따라간다. 보내는 곳을 모르면 null */
export function reachCheck(all: readonly MockWorkload[], at: string, q: URLSearchParams): ReachCheck | null {
  const from = all.find((w) => w.target.uid === q.get("from"));
  if (!from) return null;
  const host = q.get("to") ?? "";
  const proto = q.get("protocol") ?? "TCP";
  let port = q.get("port") ?? "";
  let targetPort = "";
  const steps: ReachStep[] = [];
  const push = (kind: ReachStep["kind"], s: Side) => steps.push({ kind, ...s, except: [], l7: [] });
  let to = all.find((w) => w.target.uid === host);
  let kind: ReachCheck["to"]["kind"] = "workload";
  const ip = /^[\d.]+$/.test(host);
  if (!to && !ip) {
    const dns = all.find((w) => w.target.name === "coredns");
    if (dns) push("dns", egress(from.target, dns.target, "53", "UDP"));
    const [name = "", ns = from.target.namespace, svc = "svc"] = host.split(".");
    to = svc === "svc" ? all.find((w) => w.target.name === name && w.target.namespace === ns && !isHost(w.target)) : undefined;
    kind = to ? "service" : "name";
    if (to) {
      port ||= "80";
      const real = portOf(to.target);
      const open = port === "80" || port === String(real);
      push("service", open ? side("allow", "served") : side("deny", "port_not_served"));
      targetPort = open ? `${real}/${proto}` : "";
    }
  }
  if (to) {
    if (!steps.some((s) => s.kind === "service" && s.verdict === "deny")) {
      const p = targetPort ? (targetPort.split("/")[0] ?? port) : port;
      push("egress", egress(from.target, to.target, p, proto));
      push("ingress", ingress(to.target, from.target, p, proto));
    }
  } else {
    if (ip) kind = "ip";
    push("egress", egress(from.target, host, port, proto));
  }
  const rank: Record<ReachVerdict, number> = { allow: 0, limited: 1, mixed: 2, unknown: 3, deny: 4 };
  const verdict = steps.reduce<ReachVerdict>((worst, s) => (rank[s.verdict] > rank[worst] ? s.verdict : worst), "allow");
  return { at, from: from.target, to: { kind, target: to?.target ?? null, host, pods: to?.pods ?? 0 }, port: Number(port) || 0, targetPort, protocol: proto, verdict, steps };
}
