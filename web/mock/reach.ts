import { parseAllDocuments } from "yaml";
import type { Coverage, NetworkPolicyInfo, PolicyChange, ReachChange, ReachCheck, ReachImpact, ReachMap, ReachPeer, ReachPreview, ReachState, ReachStep, ReachVerdict, ReachWorkload, ResourceRef } from "../src/api/types";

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
  return { ...shown, ...pair(egress(from.target, to.target, "", "TCP"), ingress(to.target, from.target, "", "TCP")) };
}

function pair(o: Side, i: Side): Omit<ReachPeer, "target" | "pods"> {
  const denied = [o.verdict === "deny" && "egress", i.verdict === "deny" && "ingress"].filter(Boolean);
  const verdict: ReachVerdict = denied.length > 0 ? "deny" : o.verdict === "unknown" || i.verdict === "unknown" ? "unknown" : o.verdict === "limited" || i.verdict === "limited" ? "limited" : "allow";
  return { verdict, ports: verdict === "limited" ? [...o.ports, ...i.ports] : [], except: [], blocked: denied.length === 2 ? "both" : ((denied[0] || "") as ReachPeer["blocked"]) };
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

// ── 정책이 바뀔 때 ──

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Rec) : {});
const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.map(rec) : []);
const state = (p: Pick<ReachPeer, "verdict" | "ports">): ReachState => ({ verdict: p.verdict, ports: p.ports, except: [] });
const order = (c: ReachChange) => (c.after.verdict === "deny" ? 0 : c.before.verdict === "deny" ? 1 : 2);

/** 데모용 간단한 판정: NetworkPolicy 의 app 라벨, 네임스페이스 이름, 포트만 본다. */
export function reachPreview(all: readonly MockWorkload[], at: string, text: string): ReachPreview | string {
  const docs = parseAllDocuments(text).map((d) => ("errors" in d && d.errors.length === 0 ? rec(d.toJS()) : null));
  if (docs.length === 0 || docs.some((d) => d === null)) return "YAML 을 읽을 수 없습니다";
  const list = docs as Rec[];
  if (list.some((d) => d.kind !== "NetworkPolicy")) return "데모에서는 NetworkPolicy 만 볼 수 있습니다";
  const app = (sel: unknown, w: ResourceRef) => {
    const labels = rec(rec(sel).matchLabels);
    return Object.entries(labels).every(([k, v]) => /^app(\.kubernetes\.io\/name)?$/.test(k) && v === w.name);
  };
  const apply = (before: Side, me: ResourceRef, other: ResourceRef | null, dir: "Ingress" | "Egress"): Side => {
    let out = before;
    for (const d of list) {
      const spec = rec(d.spec);
      const ns = String(rec(d.metadata).namespace ?? "");
      const types = Array.isArray(spec.policyTypes) ? spec.policyTypes : ["Ingress"];
      if (isHost(me) || me.namespace !== ns || !types.includes(dir) || !app(spec.podSelector, me)) continue;
      const add: string[] = [];
      let full = false;
      for (const r of recs(dir === "Ingress" ? spec.ingress : spec.egress)) {
        const peers = recs(dir === "Ingress" ? r.from : r.to);
        const hit = peers.length === 0 || peers.some((p) => {
          if (!other) return "ipBlock" in p;
          if ("ipBlock" in p) return false;
          const wanted = rec(rec(p.namespaceSelector).matchLabels)["kubernetes.io/metadata.name"];
          return (p.namespaceSelector ? wanted === undefined || wanted === other.namespace : other.namespace === ns) && app(p.podSelector, other);
        });
        if (!hit) continue;
        const ports = recs(r.ports);
        if (ports.length === 0) full = true;
        add.push(...ports.map((p) => `${String(p.port)}/${String(p.protocol ?? "TCP")}`));
      }
      if (out.verdict === "allow" && out.reason !== "no_policy") continue;
      if (out.verdict === "unknown" && !full) continue; // 이미 정책이 있으면 더해도 막히지 않는다
      const kept = out.reason === "no_policy" ? [] : out.ports;
      out = full ? side("allow", "allowed") : add.length + kept.length > 0 ? side("limited", "allowed", [], [...new Set([...kept, ...add])]) : side("deny", "not_listed");
    }
    return out;
  };
  const hit = all.filter((w) => !isHost(w.target) && list.some((d) => rec(d.metadata).namespace === w.target.namespace && app(rec(d.spec).podSelector, w.target)));
  const changes: ReachChange[] = [];
  const add = (from: ResourceRef | null, to: ResourceRef | null, a: ReachState, b: ReachState) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) changes.push({ from, to, before: a, after: b });
  };
  for (const w of hit) {
    const me = w.target;
    for (const dir of ["Egress", "Ingress"] as const) {
      const closed = coverage(me, dir === "Egress" ? "out" : "in") === "covered";
      if (closed) continue;
      const after = state(apply(side("allow", "no_policy"), me, null, dir));
      add(dir === "Egress" ? me : null, dir === "Egress" ? null : me, { verdict: "allow", ports: [], except: [] }, after.verdict === "limited" ? { ...after, ports: after.ports.map((p) => `* ${p}`) } : after);
    }
    for (const o of all) {
      if (o === w) continue;
      for (const [f, t] of [[me, o.target], ...(hit.includes(o) ? [] : [[o.target, me]])] as [ResourceRef, ResourceRef][]) {
        const e = egress(f, t, "", "TCP");
        const i = ingress(t, f, "", "TCP");
        add(f, t, state(pair(e, i)), state(pair(apply(e, f, t, "Egress"), apply(i, t, f, "Ingress"))));
      }
    }
  }
  changes.sort((a, b) => order(a) - order(b));
  return {
    at, policies: list.map((d) => ({ kind: "NetworkPolicy", namespace: String(rec(d.metadata).namespace ?? ""), name: String(rec(d.metadata).name ?? ""), replaces: POLICIES.some((p) => p.name === rec(d.metadata).name && p.namespace === rec(d.metadata).namespace) })),
    impact: { workloads: hit.length, changes: changes.slice(0, 1000), omitted: Math.max(0, changes.length - 1000) },
  };
}

/** 지난 변경: 3시간 전 payments 의 허용 목록에 도메인이 하나 늘었고, 이틀 전 shop 의 정책이 처음 생겼다. */
export function policyChanges(now: number): PolicyChange[] {
  const [shop, , pay] = POLICIES;
  if (!shop || !pay) return [];
  const after = pay.detail;
  const before = JSON.parse(JSON.stringify(after).replace(',{"matchPattern":"*.toss.im"}', "")) as Rec;
  const ago = (h: number) => new Date(Math.floor(now / 3_600_000) * 3_600_000 - h * 3_600_000).toISOString();
  return [
    { at: ago(3), change: "Updated", policy: PAY, before, after },
    { at: ago(49), change: "Created", policy: SHOP, before: null, after: shop.detail },
  ];
}

export function policyImpact(all: readonly MockWorkload[], uid: string): ReachImpact {
  const none: ReachState = { verdict: "allow", ports: [], except: [] };
  if (uid === PAY.uid) {
    const hit = all.filter((w) => w.target.namespace === "payments");
    const only = { verdict: "limited" as const, except: [], ports: ["api.stripe.com 443/TCP"] };
    return { workloads: hit.length, omitted: 0, changes: hit.map((w) => ({ from: w.target, to: null, before: only, after: { ...only, ports: ["*.toss.im 443/TCP", "api.stripe.com 443/TCP"] } })) };
  }
  const hit = all.filter((w) => w.target.namespace === "shop");
  const changes = hit.flatMap((w) => [
    { from: null, to: w.target, before: none, after: { ...none, verdict: "deny" as const } },
    ...all.filter((o) => o.target.namespace !== "shop" && o.target.namespace !== "payments").map((o) => ({ from: o.target, to: w.target, before: none, after: state(pair(side("allow", "no_policy"), ingress(w.target, o.target, "", "TCP"))) })),
  ]);
  changes.sort((a, b) => order(a) - order(b));
  return { workloads: hit.length, changes: changes.slice(0, 1000), omitted: Math.max(0, changes.length - 1000) };
}
