import { describe, expect, it } from "vitest";
import type { Change, KubeEvent, Kind, Status, StoryStep } from "../api/types";
import { eventLines, eventName, stepLine, strandsOf, summarizeChanges } from "./feedText";
import { keySteps } from "./replay";

let n = 0;
const at = (min: number) => new Date(Date.UTC(2026, 11, 22, 3, min)).toISOString();
const c = (min: number, name: string, prev: Status | null, status: Status, over: Partial<Change> = {}, kind: Kind = "Pod"): Change => ({
  id: String((n += 1)), observedAt: at(min), change: prev === null ? "Created" : "Updated", resource: { uid: name, kind, namespace: "shop", name }, status, reason: "", prevStatus: prev,
  root: { uid: "web", kind: "Deployment", namespace: "shop", name: "web" }, ...over,
});
const say = (...cs: Change[]) => {
  const s = summarizeChanges(cs);
  return s && `${s.outcome}: ${s.text}`;
};
const rollout = { transient: true, phase: "rollout" as const };
const brief = { transient: true, phase: "brief" as const, reason: "ContainersNotReady" };

describe("변화 묶음의 결과 (최신순)", () => {
  it("문제가 남았으면 원인에 가까운 Pod 의 이유로 나빠짐", () => {
    const s = summarizeChanges([c(3, "web", "healthy", "degraded", { reason: "MinimumReplicasUnavailable" }, "Deployment"), c(1, "p1", null, "pending", { reason: "Unschedulable" })]);
    expect(s).toMatchObject({ outcome: "bad", text: "배치할 노드 없음", code: "Unschedulable" });
    expect(say(c(2, "p2", "healthy", "error", { reason: "CrashLoopBackOff" }), c(1, "p1", "healthy", "error", { reason: "CrashLoopBackOff" }))).toBe("bad: Pod 2개 시작 직후 종료 반복");
  });

  it("다른 파드가 회복했어도 남은 문제가 있으면 나빠짐이다", () => {
    expect(say(c(5, "p1", "error", "healthy"), c(4, "p2", "healthy", "error", { reason: "OOMKilled" }), c(1, "p1", "healthy", "error"))).toMatch(/^bad: 메모리 한도/);
  });

  it("나빠진 파드가 지워지기만 했으면 회복이라고 하지 않는다", () => {
    expect(say(c(5, "p1", "error", "error", { change: "Deleted" }), c(1, "p1", "healthy", "error", { reason: "Error" }))).toBe("bad: 오류로 종료, 뒤에 지워짐");
  });

  it("회복에는 걸린 시간을, 앞을 모르면 앞뒤 상태를 적는다", () => {
    expect(say(c(5, "p1", "error", "healthy"), c(1, "p1", "healthy", "error", { reason: "CrashLoopBackOff" }))).toBe("recovered: 시작 직후 종료 반복, 4분 뒤 회복");
    expect(say(c(5, "p1", "degraded", "healthy"))).toBe("recovered: 저하에서 정상으로");
  });

  it("배포는 새 파드와 예전 파드 수로, 크론잡은 작업으로 적는다", () => {
    const old = [c(6, "o1", "terminating", "terminating", { change: "Deleted" }), c(5, "o1", "healthy", "terminating")];
    expect(say(...old, c(4, "n1", "pending", "healthy", rollout), c(3, "n2", null, "pending", rollout), c(3, "n1", null, "pending", rollout))).toBe("rollout: 새 파드 1개 준비됨, 새 파드 1개 준비 중, 예전 파드 1개 종료");
    const root = { uid: "j", kind: "CronJob" as const, namespace: "shop", name: "j" };
    expect(say(c(4, "j1", "healthy", "healthy", { ...rollout, root, reason: "Completed" }))).toBe("other: 작업 파드 1개 완료");
  });

  it("잠깐 흔들린 것은 횟수와 마지막 상태로 적는다", () => {
    expect(say(c(4, "p", "degraded", "healthy", brief), c(3, "p", "healthy", "degraded", brief), c(2, "p", "degraded", "healthy", brief), c(1, "p", "healthy", "degraded", brief))).toBe("brief: 준비 상태가 2번 흔들림, 마지막에는 준비됨");
    expect(say(c(2, "p", "degraded", "healthy", brief), c(1, "p", "healthy", "degraded", brief))).toBe("brief: 잠깐 준비되지 않았다가 회복");
  });
});

describe("펼친 흐름", () => {
  it("오래된 것부터 적고, 두 상태를 여섯 번 넘게 오간 것만 줄인다", () => {
    const flip = (k: number) => Array.from({ length: k }, (_, i) => (i % 2 ? c(i, "p", "degraded", "healthy", brief) : c(i, "p", "healthy", "degraded", brief))).reverse();
    expect(strandsOf(flip(8))[0]).toMatchObject({ flap: { a: "준비 전", b: "준비됨", times: 4 }, reasons: ["ContainersNotReady"] });
    expect(strandsOf(flip(4))[0]?.flap).toBeNull();
    const [bad, ok] = strandsOf([c(5, "ok", "pending", "healthy"), c(2, "bad", "healthy", "error"), c(1, "ok", null, "pending")]);
    expect([bad?.resource.name, bad?.before, ok?.steps.map((s) => s.status), ok?.before]).toEqual(["bad", "정상", ["pending", "healthy"], null]);
  });
});

describe("이벤트", () => {
  const e = (min: number, reason: string, message: string, over: Partial<KubeEvent> = {}): KubeEvent => ({ id: String((n += 1)), ts: at(min), firstTs: at(min - 1), count: 2, severity: "WARN", reason, message, component: "kubelet", object: { uid: "p", kind: "Pod", namespace: "shop", name: "p" }, ...over });

  it("메시지로 더 분명한 이름을 고르고, 모르는 이유는 원문에 맡긴다", () => {
    expect(eventName({ reason: "Unhealthy", message: "Liveness probe failed" })).toBe("생존 검사(liveness) 실패");
    expect(eventName({ reason: "BackOff", message: 'Back-off pulling image "x"' })).toBe("이미지 받기 재시도 대기");
    expect(eventName({ reason: "SomethingNew", message: "" })).toBeNull();
  });

  it("같은 대상·이유·메시지는 횟수를 더하고, 위협과 경고를 앞에 둔다", () => {
    const lines = eventLines([e(9, "Pulled", "ok", { severity: "INFO" }), e(8, "BackOff", "a"), e(3, "BackOff", "a"), e(2, "BackOff", "b"), e(1, "Quarantined", "x")]);
    expect(lines.map((l) => [l.latest.reason, l.latest.message, l.count])).toEqual([["Quarantined", "x", 2], ["BackOff", "a", 4], ["BackOff", "b", 2], ["Pulled", "ok", 2]]);
    expect(lines[1]?.firstTs).toBe(at(2));
  });
});

describe("재연의 단계 한 줄", () => {
  const rs = { uid: "r", kind: "ReplicaSet" as const, namespace: "shop", name: "web-1" };
  const pod = { uid: "p", kind: "Pod" as const, namespace: "shop", name: "web-1-a" };
  const step = (p: Partial<StoryStep>): StoryStep => ({ at: "2026-12-01T00:00:00Z", type: "change", source: "", reason: "", object: pod, ...p });

  it("파드 수 변경은 바뀐 ReplicaSet 과 숫자만 적는다", () => {
    const line = stepLine(step({ type: "event", reason: "ScalingReplicaSet", message: "Scaled up replica set web-1 from 0 to 1", object: { ...rs, uid: "d", kind: "Deployment", name: "web" } }));
    expect(line).toEqual({ text: "파드 0 → 1개로 늘림", object: { kind: "ReplicaSet", name: "web-1" } });
  });

  it("상태 변화는 앞뒤 상태와 까닭을, 설정 변경은 바뀐 키를 적는다", () => {
    expect(stepLine(step({ change: "Updated", prevStatus: "pending", status: "error", reason: "ErrImagePull" })).text).toBe("대기 → 오류, 이미지를 받지 못함");
    expect(stepLine(step({ change: "Updated", prevStatus: "pending", status: "healthy" })).text).toBe("대기 → 정상");
    expect(stepLine(step({ change: "Deleted", status: "terminating" })).text).toBe("지워짐");
    expect(stepLine(step({ type: "config", keys: ["application.yaml"] })).text).toBe("설정 변경: application.yaml");
  });

  it("주요 단계는 되풀이되는 이벤트와 ReplicaSet 의 상태를 빼고, 남는 것이 없으면 전부다", () => {
    const pulled = step({ type: "event", reason: "Pulled", severity: "INFO" });
    const warn = step({ type: "event", reason: "BackOff", severity: "WARN" });
    const ready = step({ change: "Updated", prevStatus: "pending", status: "healthy" });
    const ending = step({ change: "Updated", prevStatus: "healthy", status: "terminating" });
    const owner = step({ object: rs, change: "Updated", prevStatus: "pending", status: "healthy" });
    expect(keySteps([pulled, warn, ready, ending, owner])).toEqual([warn, ready]);
    expect(keySteps([pulled])).toEqual([pulled]);
  });
});
