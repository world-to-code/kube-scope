import type { Coverage, NetworkPolicyInfo, PodSecurity, ResourceRef } from "../api/types";
import { describePolicy } from "./security";

/** 정책이 적은 상대 하나와 포트. 여러 정책이 똑같이 적었으면 하나로 합친다. */
export interface PolicyFlow {
  key: string;
  kind: "same" | "space" | "any" | "address" | "other";
  /** 네임스페이스 이름이나 주소 */
  title: string;
  /** 그 가운데 일부만일 때의 조건 */
  detail: string;
  /** 빈 글이면 모든 포트 */
  ports: string;
  deny: boolean;
  policies: string[];
}

/** 한 방향의 규칙. closed 면 flows 에 없는 통신은 막힌다. skip 은 이 정책이 그 방향을 다루지 않는다는 뜻이다. */
export interface FlowSide {
  state: "closed" | "free" | "exempt" | "unknown" | "skip";
  flows: PolicyFlow[];
  /** 내용을 읽지 못한 정책 */
  unread: string[];
}

export type Way = "in" | "out";
const WORD: Record<Way, string> = { in: "들어오는", out: "나가는" };
const ENTITY: Record<string, string> = { world: "클러스터 밖", cluster: "클러스터 안 전체", host: "파드가 있는 노드", "remote-node": "다른 노드", "kube-apiserver": "API 서버", all: "모든 곳" };

/** describePolicy 가 적은 상대를 이름과 조건으로 나눈다. */
export function splitPeer(text: string): Pick<PolicyFlow, "kind" | "title" | "detail"> {
  const pick = (s: string) => (s === "모든 파드" ? "" : `${s.replace(/^Pod\((.*)\)$/, "$1")} 파드만`);
  if (text === "모든 곳" || text === "all") return { kind: "any", title: "모든 곳", detail: "" };
  const same = /^같은 네임스페이스의 (.+)$/.exec(text);
  if (same) return { kind: "same", title: "같은 네임스페이스", detail: pick(same[1] ?? "") };
  const any = /^모든 네임스페이스의 (.+)$/.exec(text);
  if (any) return { kind: "any", title: "모든 네임스페이스", detail: pick(any[1] ?? "") };
  const one = /^([a-z0-9-]+) 네임스페이스의 (.+)$/.exec(text);
  if (one) return { kind: "space", title: one[1] ?? "", detail: pick(one[2] ?? "") };
  if (ENTITY[text]) return { kind: "other", title: ENTITY[text], detail: "" };
  const cidr = /^(\S+) (\(.+ 제외\))$/.exec(text);
  if (cidr) return { kind: "address", title: cidr[1] ?? text, detail: cidr[2]?.slice(1, -1) ?? "" };
  return { kind: /^[\w.*:/-]+$/.test(text) ? "address" : "other", title: text, detail: "" };
}

const RANK: Record<PolicyFlow["kind"], number> = { any: 0, same: 1, space: 2, address: 3, other: 4 };
const portsOf = (ports: string) => (ports === "모든 포트" ? "" : ports.replaceAll("/TCP", "").replace(/^(\d+)\/UDP, \1$/, "$1"));

/** 정책들이 한 방향에 적은 것을 모은다. coverage 가 없으면 정책 하나만 볼 때다. */
export function flowSide(policies: readonly NetworkPolicyInfo[], way: Way, coverage?: Coverage): FlowSide {
  const unread = policies.filter((p) => !p.readable).map((p) => p.name);
  if (coverage && coverage !== "covered") return { state: coverage === "none" ? "free" : coverage, flows: [], unread };
  const found = new Map<string, PolicyFlow>();
  let touched = unread.length > 0;
  for (const p of policies) {
    if (!p.readable) continue;
    const rules = describePolicy(p);
    for (const rule of rules)
      for (const s of rule.sections) {
        if (!s.title.startsWith(WORD[way])) continue;
        touched = true;
        for (const line of s.lines)
          for (const text of line.peer.split(" 또는 ")) {
            const peer = splitPeer(text);
            // 규칙마다 고르는 파드가 다르면 그것도 적는다
            const detail = [peer.detail, rules.length > 1 && rule.select !== "모든 파드" ? `대상 ${rule.select}` : ""].filter(Boolean).join(", ");
            const ports = portsOf(line.ports);
            const key = [s.deny, peer.title, detail, ports].join("|");
            const had = found.get(key);
            if (!had) found.set(key, { ...peer, key, detail, ports, deny: s.deny, policies: [p.name] });
            else if (!had.policies.includes(p.name)) had.policies.push(p.name);
          }
      }
  }
  const flows = [...found.values()].sort((a, b) => Number(b.deny) - Number(a.deny) || RANK[a.kind] - RANK[b.kind] || a.title.localeCompare(b.title));
  return { state: touched || coverage ? "closed" : "skip", flows, unread };
}

/** 더 막을 것이 없는지: 모든 곳을 모든 포트로 허용한다 */
export const isOpenSide = (s: FlowSide) => s.state === "free" || s.state === "exempt" || (s.state === "closed" && s.flows.some((f) => !f.deny && f.title === "모든 곳" && f.detail === "" && f.ports === ""));

export interface PolicyMember {
  target: ResourceRef;
  /** 이 묶음에 든 파드와 워크로드의 모든 파드 */
  pods: number;
  total: number;
}
/** 걸린 정책이 똑같은 파드의 묶음 */
export interface PolicyGroup {
  key: string;
  namespace: string;
  members: PolicyMember[];
  policies: NetworkPolicyInfo[];
  incoming: FlowSide;
  outgoing: FlowSide;
}

/** 파드마다 걸린 정책을 보고, 똑같은 것끼리 묶는다. 한 워크로드의 파드가 갈리면 두 묶음에 나뉘어 들어간다. */
export function policyGroups(pods: readonly PodSecurity[], policies: readonly NetworkPolicyInfo[]): PolicyGroup[] {
  const mine = new Map<string, NetworkPolicyInfo[]>();
  for (const p of policies) for (const uid of p.pods) mine.set(uid, [...(mine.get(uid) ?? []), p]);
  const total = new Map<string, number>();
  const groups = new Map<string, { sample: PodSecurity; policies: NetworkPolicyInfo[]; members: Map<string, { target: ResourceRef; pods: number }> }>();
  for (const pod of pods) {
    const target = pod.owner ?? pod.pod;
    total.set(target.uid, (total.get(target.uid) ?? 0) + 1);
    const applied = mine.get(pod.pod.uid) ?? [];
    const key = [target.namespace, pod.ingress, pod.egress, ...applied.map((p) => p.uid).sort()].join("|");
    const group = groups.get(key) ?? { sample: pod, policies: applied, members: new Map() };
    const member = group.members.get(target.uid) ?? { target, pods: 0 };
    member.pods += 1;
    group.members.set(target.uid, member);
    groups.set(key, group);
  }
  return [...groups]
    .map(([key, g]) => ({
      key,
      namespace: (g.sample.owner ?? g.sample.pod).namespace,
      members: [...g.members.values()].map((m) => ({ ...m, total: total.get(m.target.uid) ?? m.pods })).sort((a, b) => a.target.name.localeCompare(b.target.name)),
      policies: g.policies,
      incoming: flowSide(g.policies, "in", g.sample.ingress),
      outgoing: flowSide(g.policies, "out", g.sample.egress),
    }))
    .sort((a, b) => a.namespace.localeCompare(b.namespace) || b.policies.length - a.policies.length || b.members.length - a.members.length);
}
