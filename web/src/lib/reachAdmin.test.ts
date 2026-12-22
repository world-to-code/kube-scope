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
