import { describe, expect, it } from "vitest";
import type { ReachStep } from "../api/types";
import { explainStep } from "./reach";

const step = (over: Partial<ReachStep>): ReachStep => ({ kind: "ingress", verdict: "deny", reason: "denied", policies: [{ uid: "a", kind: "AdminNetworkPolicy", namespace: "", name: "deny-pay" }], ports: [], except: [], l7: [], ...over });

describe("관리자 층의 설명", () => {
  it("정한 층과 규칙을 적는다", () => {
    expect(explainStep(step({ tier: "admin", rule: "no-web" }), "web", "db")).toBe("관리자 정책 deny-pay (규칙 no-web) 에서 막습니다.");
    expect(explainStep(step({ tier: "baseline", verdict: "allow", reason: "allowed" }), "web", "db")).toBe("기준선 정책 deny-pay 에서 허용합니다.");
    expect(explainStep(step({ tier: "admin", verdict: "limited", reason: "allowed", ports: ["5432/TCP"] }), "web", "db")).toBe("관리자 정책 deny-pay 에서 5432 포트만 허용합니다.");
  });
  it("층이 없으면 예전 설명", () => {
    expect(explainStep(step({}), "web", "db")).toBe("deny-pay의 차단 규칙에 걸립니다.");
  });
});

describe("Calico 의 설명", () => {
  it("계층과 규칙 순번을 적는다", () => {
    const calico = { uid: "c", kind: "GlobalNetworkPolicy.crd.projectcalico.org", namespace: "", name: "security.block" };
    expect(explainStep(step({ tier: "calico", rule: "security 계층 1번째 규칙", policies: [calico] }), "web", "db")).toBe("Calico 정책 security.block (security 계층 1번째 규칙) 에서 막습니다.");
    expect(explainStep(step({ tier: "calico", reason: "not_listed", rule: "security 계층", policies: [calico] }), "web", "db")).toBe("Calico security 계층에서 이 파드를 고른 정책(security.block)에 맞는 규칙이 없어 막힙니다.");
  });
});

describe("Antrea 의 설명", () => {
  it("계층과 규칙 이름을 적는다", () => {
    const acnp = { uid: "a", kind: "ClusterNetworkPolicy.crd.antrea.io", namespace: "", name: "drop-web" };
    expect(explainStep(step({ tier: "antrea", rule: "securityops 계층 규칙 no-web(1번째)", policies: [acnp] }), "web", "db")).toBe("Antrea 정책 drop-web (securityops 계층 규칙 no-web(1번째)) 에서 막습니다.");
  });
});

describe("Istio 의 설명", () => {
  it("PeerAuthentication 과 ALLOW", () => {
    const pa = { uid: "p", kind: "PeerAuthentication", namespace: "istio-system", name: "default" };
    expect(explainStep(step({ tier: "istio", rule: "PeerAuthentication STRICT: 메시 밖의 평문", policies: [pa] }), "web", "db")).toBe("Istio 정책 default (PeerAuthentication STRICT: 메시 밖의 평문) 에서 막습니다.");
  });
});
