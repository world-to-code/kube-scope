import { describe, expect, it } from "vitest";
import type { NetworkPolicyInfo, PodSecurity, ResourceRef } from "../api/types";
import { flowSide, isOpenSide, policyGroups, splitPeer } from "./policyMap";

const ref = (kind: ResourceRef["kind"], name: string): ResourceRef => ({ uid: name, kind, namespace: "pay", name });
const policy = (name: string, pods: string[], spec: Record<string, unknown>, readable = true): NetworkPolicyInfo => ({ uid: name, kind: "NetworkPolicy", namespace: "pay", name, pods, readable, detail: { spec } });
const pod = (name: string, owner: string): PodSecurity => ({ pod: ref("Pod", name), owner: ref("Deployment", owner), ingress: "covered", egress: "none", policies: [], findings: [], settings: true, partial: false });
const deny = policy("deny", ["a1", "a2", "b1"], { podSelector: {}, policyTypes: ["Ingress"] });
const same = { from: [{ podSelector: {} }] };
const web = policy("web", ["a1"], { podSelector: { matchLabels: { app: "a" } }, policyTypes: ["Ingress"], ingress: [same, { from: [{ namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "shop" } } }], ports: [{ protocol: "TCP", port: 80 }] }] });

describe("정책 묶음", () => {
  it("한 워크로드의 파드라도 걸린 정책이 다르면 나눈다", () => {
    const groups = policyGroups([pod("a1", "a"), pod("a2", "a"), pod("b1", "b")], [deny, web]);
    expect(groups.map((g) => [g.policies.map((p) => p.name).join(), g.members.map((m) => `${m.target.name} ${m.pods}/${m.total}`).join()])).toEqual([["deny,web", "a 1/2"], ["deny", "a 1/2,b 1/1"]]);
    expect(groups[0]?.incoming.flows.map((f) => [f.title, f.ports, f.policies.join()])).toEqual([["같은 네임스페이스", "", "web"], ["shop", "80", "web"]]);
    expect(groups[1]?.incoming).toMatchObject({ state: "closed", flows: [] });
    expect(groups[0]?.outgoing.state).toBe("free");
  });
  it("여러 정책이 같은 곳을 열면 한 줄로 합친다", () => {
    const twice = flowSide([policy("x", [], { policyTypes: ["Ingress"], ingress: [same] }), policy("y", [], { policyTypes: ["Ingress"], ingress: [same] })], "in", "covered");
    expect(twice.flows.map((f) => f.policies)).toEqual([["x", "y"]]);
  });
  it("모두 여는 정책은 제한이 아니고, 읽지 못한 정책은 막힌다고 하지 않는다", () => {
    expect(isOpenSide(flowSide([policy("open", [], { policyTypes: ["Ingress"], ingress: [{}] })], "in", "covered"))).toBe(true);
    const unread = flowSide([policy("big", [], {}, false)], "out");
    expect([unread.state, unread.unread]).toEqual(["closed", ["big"]]);
    expect(flowSide([deny], "out").state).toBe("skip");
  });
  it("상대를 이름과 조건으로 나눈다", () => {
    const read = (t: string) => Object.values(splitPeer(t)).join("|");
    expect(["shop 네임스페이스의 Pod(app=db)", "0.0.0.0/0 (10.0.0.0/8 제외)", "*.toss.im", "world", "네임스페이스(team=a)의 모든 파드"].map(read)).toEqual(["space|shop|app=db 파드만", "address|0.0.0.0/0|10.0.0.0/8 제외", "address|*.toss.im|", "other|클러스터 밖|", "other|네임스페이스(team=a)의 모든 파드|"]);
  });
});
