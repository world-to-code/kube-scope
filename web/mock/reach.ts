import { parseAllDocuments } from "yaml";
import type { Coverage, NetworkPolicyInfo, PolicyChange, ReachCell, ReachChange, ReachCheck, ReachImpact, ReachMap, ReachMatrix, ReachOutside, ReachPeer, ReachPreview, ReachState, ReachStep, ReachTest, ReachTestCell, ReachVerdict, ReachWorkload, ResourceRef } from "../src/api/types";

// 데모의 네트워크 정책: shop 은 들어오는 통신을, payments 는 양쪽을 제한한다.
// payments 에서는 checkout-api 만 밖의 요청을 받고, pg-gateway 만 결제사로 나간다. 나머지 네임스페이스에는 정책이 없다.
type Policy = { uid: string; kind: "NetworkPolicy" | "CiliumNetworkPolicy"; namespace: string; name: string };
const SHOP: Policy = { uid: "np-shop", kind: "NetworkPolicy", namespace: "shop", name: "shop-ingress" };
const DENY: Policy = { uid: "np-payments", kind: "NetworkPolicy", namespace: "payments", name: "default-deny" };
const INNER: Policy = { uid: "np-payments-internal", kind: "NetworkPolicy", namespace: "payments", name: "payments-internal" };
const CHECKOUT: Policy = { uid: "np-checkout", kind: "NetworkPolicy", namespace: "payments", name: "checkout-ingress" };
const PAY: Policy = { uid: "cnp-payments", kind: "CiliumNetworkPolicy", namespace: "payments", name: "pg-gateway-egress" };
/** app 하나만 고르는 정책 */
const ONLY: Record<string, string> = { [CHECKOUT.uid]: "checkout-api", [PAY.uid]: "pg-gateway" };
export const selects = (p: { uid: string; namespace: string }, t: ResourceRef) => p.namespace === t.namespace && (ONLY[p.uid] ?? t.name) === t.name;

const inside = (ns: string) => ({ namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": ns } } });
export const POLICIES: Omit<NetworkPolicyInfo, "pods">[] = [
  { ...SHOP, readable: true, detail: { spec: { podSelector: {}, policyTypes: ["Ingress"], ingress: [
    { from: [{ podSelector: {} }] },
    { from: [{ namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "ingress-nginx" } } }], ports: [{ protocol: "TCP", port: 8080 }] },
  ] } } },
  { ...DENY, readable: true, detail: { spec: { podSelector: {}, policyTypes: ["Ingress", "Egress"] } } },
  { ...INNER, readable: true, detail: { spec: { podSelector: {}, policyTypes: ["Ingress", "Egress"],
    ingress: [{ from: [{ podSelector: {} }] }],
    egress: [{ to: [{ podSelector: {} }] }, { to: [inside("kube-system")], ports: [{ protocol: "UDP", port: 53 }, { protocol: "TCP", port: 53 }] }] } } },
  { ...CHECKOUT, readable: true, detail: { spec: { podSelector: { matchLabels: { app: "checkout-api" } }, policyTypes: ["Ingress"], ingress: [{ from: [inside("shop"), inside("ingress-nginx")], ports: [{ protocol: "TCP", port: 8080 }] }] } } },
  { ...PAY, readable: true, detail: { rules: [{ endpointSelector: { matchLabels: { app: "pg-gateway" } },
    egress: [{ toFQDNs: [{ matchName: "api.stripe.com" }, { matchPattern: "*.toss.im" }], toPorts: [{ ports: [{ port: "443", protocol: "TCP" }] }] }] }] } },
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
  if (to.namespace !== "shop" && to.namespace !== "payments") return side("allow", "no_policy");
  const shop = to.namespace === "shop";
  const open = shop || selects(CHECKOUT, to); // 밖의 요청을 받는 곳
  const closed = shop ? [SHOP] : [DENY, INNER, ...(open ? [CHECKOUT] : [])];
  if (isHost(from)) return side("unknown", "unclear", closed);
  if (from.namespace === to.namespace) return side("allow", "allowed", [shop ? SHOP : INNER]);
  if (open && (from.namespace === "ingress-nginx" || from.namespace === "shop")) return limited(["8080/TCP"], port, proto, shop ? SHOP : CHECKOUT, closed);
  return side("deny", "not_listed", closed);
}

function egress(from: ResourceRef, to: ResourceRef | string, port: string, proto: string): Side {
  if (isHost(from)) return side("allow", "host_network");
  if (from.namespace !== "payments") return side("allow", "no_policy");
  const gateway = selects(PAY, from);
  const closed = [DENY, INNER, ...(gateway ? [PAY] : [])];
  if (typeof to === "string") return gateway && (to === "api.stripe.com" || /^[^.]+\.toss\.im$/.test(to)) ? limited(["443/TCP"], port, proto, PAY, closed) : /^[\d.]+$/.test(to) ? side("unknown", "unclear", closed) : side("deny", "not_listed", closed);
  if (to.namespace === "payments") return side("allow", "allowed", [INNER]);
  if (to.namespace === "kube-system" && !isHost(to)) return limited(["53"], port, proto, INNER, closed);
  return side("deny", "not_listed", closed);
}

const coverage = (t: ResourceRef, dir: "in" | "out"): Coverage => (isHost(t) ? "exempt" : t.namespace === "payments" || (t.namespace === "shop" && dir === "in") ? "covered" : "none");
const workload = (w: MockWorkload): ReachWorkload => ({ ...w, ingress: coverage(w.target, "in"), egress: coverage(w.target, "out"), labels: { app: w.target.name } });

function between(from: MockWorkload, to: MockWorkload, shown: MockWorkload): ReachPeer {
  return { ...shown, ...pair(egress(from.target, to.target, "", "TCP"), ingress(to.target, from.target, "", "TCP")) };
}

function pair(o: Side, i: Side): Omit<ReachPeer, "target" | "pods"> {
  const denied = [o.verdict === "deny" && "egress", i.verdict === "deny" && "ingress"].filter(Boolean);
  const verdict: ReachVerdict = denied.length > 0 ? "deny" : o.verdict === "unknown" || i.verdict === "unknown" ? "unknown" : o.verdict === "limited" || i.verdict === "limited" ? "limited" : "allow";
  return { verdict, ports: verdict === "limited" ? [...o.ports, ...i.ports] : [], except: [], blocked: denied.length === 2 ? "both" : ((denied[0] || "") as ReachPeer["blocked"]) };
}

const members = (all: readonly MockWorkload[], uid: string) => (uid.startsWith("ns:") ? all.filter((w) => w.target.namespace === uid.slice(3)) : all.filter((w) => w.target.uid === uid));
const outsideOf = (list: readonly MockWorkload[], dir: "in" | "out"): ReachOutside => {
  const shut = list.filter((w) => coverage(w.target, dir) === "covered").length;
  if (shut === 0) return { verdict: "allow", items: [] };
  const gateways = dir === "out" ? list.filter((w) => selects(PAY, w.target)).length : 0;
  const items = gateways > 0 ? [{ address: "api.stripe.com", ports: ["443/TCP"] }, { address: "*.toss.im", ports: ["443/TCP"] }] : [];
  return { verdict: shut < list.length || (gateways > 0 && gateways < list.length) ? "mixed" : gateways > 0 ? "limited" : "deny", items };
};
/** 여럿을 하나로: 모두 같으면 그 답, 아니면 mixed */
const merge = (list: ReachPeer[]): ReachPeer | null => {
  const [first] = list;
  return first ? (list.every((p) => p.verdict === first.verdict) ? first : { ...first, verdict: "mixed", ports: [], blocked: "" }) : null;
};

export function reachMap(all: readonly MockWorkload[], at: string, inScope: (ns: string) => boolean, uid: string): ReachMap {
  const mine = members(all, uid);
  const [first] = mine;
  const single = !uid.startsWith("ns:");
  const ns = first?.target.namespace ?? "";
  const same = (dir: "in" | "out") => (first && mine.every((w) => coverage(w.target, dir) === coverage(first.target, dir)) ? coverage(first.target, dir) : "unknown");
  const subject: ReachWorkload | null = !first ? null : single ? workload(first) : { target: { uid, kind: "Namespace", namespace: ns, name: ns }, pods: mine.reduce((n, w) => n + w.pods, 0), ingress: same("in"), egress: same("out"), labels: {} };
  const peers = (dir: "in" | "out") => (subject ? all.flatMap((o) => merge(mine.filter((w) => w !== o).map((w) => (dir === "out" ? between(w, o, o) : between(o, w, o)))) ?? []) : []);
  return {
    at, collected: true, cilium: true,
    enforcement: { state: "found", enforcers: [{ name: "Cilium", knows: ["NetworkPolicy", "CiliumNetworkPolicy", "CiliumClusterwideNetworkPolicy"], source: null }], networkOnly: [], looked: [] },
    workloads: all.filter((w) => inScope(w.target.namespace)).map(workload), subject,
    out: peers("out"), in: peers("in"),
    outsideIn: subject ? outsideOf(mine, "in") : null, outsideOut: subject ? outsideOf(mine, "out") : null,
  };
}

export function reachMatrix(all: readonly MockWorkload[], at: string, namespace: string | null): ReachMatrix {
  const namespaces = [...new Set(all.map((w) => w.target.namespace))].sort();
  const cells = (mine: readonly MockWorkload[], dir: "in" | "out"): ReachCell[] =>
    namespaces.map((ns) => {
      const c: ReachCell = { pairs: 0, open: 0, limited: 0, unknown: 0 };
      for (const w of mine)
        for (const o of all) {
          if (o === w || o.target.namespace !== ns) continue;
          const v = (dir === "out" ? between(w, o, o) : between(o, w, o)).verdict;
          c.pairs++;
          if (v === "allow") c.open++;
          else if (v === "limited") c.limited++;
          else if (v === "unknown") c.unknown++;
        }
      return c;
    });
  const row = (target: ResourceRef, mine: MockWorkload[]) => ({ target, workloads: mine.length, out: cells(mine, "out"), in: cells(mine, "in"), outsideOut: outsideOf(mine, "out"), outsideIn: outsideOf(mine, "in") });
  return {
    at, collected: true, namespaces,
    rows: namespace ? all.filter((w) => w.target.namespace === namespace).map((w) => row(w.target, [w])) : namespaces.map((ns) => row({ uid: `ns:${ns}`, kind: "Namespace", namespace: ns, name: ns }, members(all, `ns:${ns}`))),
  };
}

/** 주소 시험. yaml 은 화면이 만든 "이 주소만 허용" 정책이라고 보고, 적은 주소와 클러스터 안쪽만 읽는다. */
export function reachTest(all: readonly MockWorkload[], at: string, body: { from: string[]; targets: { host: string; port: number; protocol: string }[]; yaml?: string }): ReachTest {
  const from = [...new Set(body.from.flatMap((uid) => members(all, uid)))];
  const docs = body.yaml ? parseAllDocuments(body.yaml).map((d) => rec(d.toJS())) : [];
  const policy = docs[0] ?? null;
  const added = docs.map((d) => ({ kind: String(d.kind) as Policy["kind"], namespace: String(rec(d.metadata).namespace ?? ""), name: String(rec(d.metadata).name ?? "") }));
  const policyOf = (w: MockWorkload): Policy => ({ uid: "preview", ...(added.find((a) => a.namespace === w.target.namespace) ?? { kind: "CiliumNetworkPolicy", namespace: "", name: "" }) });
  const rules = recs(rec(policy?.spec).egress);
  const insideAll = rules.some((r) => Array.isArray(r.toEntities));
  const insideNs = rules.some((r) => recs(r.toEndpoints).some((e) => Object.keys(e).length === 0));
  const listed = rules.flatMap((r) => {
    const ports = recs(r.toPorts).flatMap((p) => recs(p.ports).map((x) => `${String(x.port)}/${String(x.protocol)}`));
    return [...recs(r.toFQDNs).map((f) => String(f.matchName)), ...(Array.isArray(r.toCIDR) ? r.toCIDR.map((c) => String(c).split("/")[0] ?? "") : [])].map((address) => ({ address, ports }));
  });
  const cellOf = (c: ReachCheck | null): ReachTestCell => ({ verdict: c?.verdict ?? "unknown", stop: c && c.verdict !== "allow" ? (c.steps.find((s) => s.verdict === c.verdict) ?? null) : null });
  const ask = (w: MockWorkload, t: (typeof body.targets)[number]) => reachCheck(all, at, new URLSearchParams({ from: w.target.uid, to: t.host, port: t.port ? String(t.port) : "", protocol: t.protocol }));
  const after = (w: MockWorkload, t: (typeof body.targets)[number], c: ReachCheck | null): ReachTestCell => {
    const before = cellOf(c);
    if (!c || isHost(w.target)) return before;
    const open = c.to.target ? insideAll || (insideNs && c.to.target.namespace === w.target.namespace) : listed.some((l) => l.address === t.host && (l.ports.length === 0 || l.ports.includes(`${t.port}/${t.protocol}`)));
    if (coverage(w.target, "out") === "covered") return open && !c.to.target ? { verdict: "allow", stop: null } : before;
    if (open) return before;
    return { verdict: "deny", stop: { kind: "egress", verdict: "deny", reason: "not_listed", policies: [policyOf(w)], ports: [], except: [], l7: [] } };
  };
  const rows = from.map((w) => {
    const checks = body.targets.map((t) => ask(w, t));
    return { from: w.target, pods: w.pods, before: checks.map(cellOf), after: policy ? body.targets.map((t, i) => after(w, t, checks[i] ?? null)) : null };
  });
  const changes: ReachChange[] = [];
  const allow: ReachState = { verdict: "allow", ports: [], except: [] };
  const hit = from.filter((w) => !isHost(w.target));
  if (policy)
    for (const w of hit) {
      const kept = selects(PAY, w.target) ? ["api.stripe.com 443/TCP", "*.toss.im 443/TCP"] : [];
      const items = listed.map((l) => `${l.address} ${l.ports.join(",")}`.trim()).filter((x) => !kept.includes(x));
      changes.push({ from: w.target, to: null, before: kept.length > 0 ? { ...allow, verdict: "limited", ports: kept } : coverage(w.target, "out") === "covered" ? { ...allow, verdict: "deny" } : allow, after: { ...allow, verdict: items.length + kept.length > 0 ? "limited" : "deny", ports: [...kept, ...items] } });
      if (coverage(w.target, "out") === "covered" || insideAll) continue;
      for (const o of all) {
        if (o === w || (insideNs && o.target.namespace === w.target.namespace)) continue;
        const was = state(between(w, o, o));
        const dns = o.target.name === "coredns";
        if (was.verdict !== "deny") changes.push({ from: w.target, to: o.target, before: was, after: dns ? { ...allow, verdict: "limited", ports: ["53"] } : { ...allow, verdict: "deny" } });
      }
    }
  changes.sort((a, b) => order(a) - order(b));
  const [one] = from;
  return {
    at, omitted: 0, rows,
    targets: body.targets.map((t) => (one ? ask(one, t)?.to : undefined) ?? { kind: "name", target: null, host: t.host, pods: 0 }),
    policies: policy ? added.map((a) => ({ ...a, replaces: false })) : null,
    impact: policy ? { workloads: hit.length, changes, omitted: 0 } : null,
  };
}

/** 요청 하나를 따라간다. 보내는 곳을 모르면 null */
export function reachCheck(all: readonly MockWorkload[], at: string, q: URLSearchParams): ReachCheck | null {
  const uid = q.get("from") ?? "";
  if (uid.startsWith("ns:") || (q.get("to") ?? "").startsWith("ns:")) return mergedCheck(all, at, q);
  const from = all.find((w) => w.target.uid === uid);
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

/** 한쪽이 네임스페이스면 워크로드마다 물어 가장 나쁜 답을 든다. 답이 갈리면 mixed. */
function mergedCheck(all: readonly MockWorkload[], at: string, q: URLSearchParams): ReachCheck | null {
  const ends = (key: string) => ((q.get(key) ?? "").startsWith("ns:") ? members(all, q.get(key) ?? "").map((w) => w.target.uid) : [q.get(key) ?? ""]);
  const list = ends("from").flatMap((from) => ends("to").flatMap((to) => (from === to ? [] : (reachCheck(all, at, new URLSearchParams({ from, to, port: q.get("port") ?? "", protocol: q.get("protocol") ?? "TCP" })) ?? []))));
  const rank: Record<ReachVerdict, number> = { allow: 0, limited: 1, mixed: 2, unknown: 3, deny: 4 };
  const worst = [...list].sort((a, b) => rank[b.verdict] - rank[a.verdict])[0];
  if (!worst) return null;
  const whole = (key: string): ResourceRef | null => {
    const uid = q.get(key) ?? "";
    return uid.startsWith("ns:") ? { uid, kind: "Namespace", namespace: uid.slice(3), name: uid.slice(3) } : null;
  };
  return { ...worst, from: whole("from") ?? worst.from, to: { ...worst.to, target: whole("to") ?? worst.to.target }, verdict: list.every((c) => c.verdict === worst.verdict) ? worst.verdict : "mixed" };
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

/** 지난 변경: 3시간 전 pg-gateway 의 허용 목록에 도메인이 하나 늘었고, 이틀 전 shop 의 정책이 처음 생겼다. */
export function policyChanges(now: number): PolicyChange[] {
  const shop = POLICIES.find((p) => p.uid === SHOP.uid);
  const pay = POLICIES.find((p) => p.uid === PAY.uid);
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
    const hit = all.filter((w) => selects(PAY, w.target));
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

/** YAML 추천의 지금 클러스터 값. 데모의 Pod 라벨은 app 과 app.kubernetes.io/name (미리 보기가 읽는 라벨) 이다. */
export function manifestHints(all: readonly MockWorkload[], namespace: string) {
  const want = new Set(namespace.split(",").filter(Boolean));
  const mine = all.filter((w) => namespace === "*" || want.has(w.target.namespace));
  const names = [...new Set(mine.map((w) => w.target.name))].sort();
  const spaces = [...new Set(all.map((w) => w.target.namespace))].sort();
  return {
    nodeLabels: { "kubernetes.io/hostname": ["worker-1", "worker-2"], "kubernetes.io/os": ["linux"], "node-role.kubernetes.io/worker": [""] },
    taints: [],
    podLabels: mine.length ? { app: names, "app.kubernetes.io/name": names } : {},
    namespaceLabels: { "kubernetes.io/metadata.name": spaces, "pod-security.kubernetes.io/enforce": ["baseline", "restricted"] },
    images: [],
  };
}
