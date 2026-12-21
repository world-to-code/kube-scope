import { describe, expect, it } from "vitest";
import type { Incident, IncidentFinding, ResourceRef } from "../api/types";
import { causesOf, findIncident, momentsOf } from "./incidentDetail";

const START = "2026-12-22T03:00:00Z";
const at = (min: number) => new Date(Date.parse(START) + min * 60_000).toISOString();
const pod = (name: string): ResourceRef => ({ uid: name, kind: "Pod", namespace: "shop", name });
const f = (over: Partial<IncidentFinding>): IncidentFinding => ({ code: "readiness", level: "cause", resource: pod("a"), container: "app", data: { count: 2, message: "503" }, ...over });
const change = f({ code: "rollout", level: "likely", at: at(-5), resource: pod("rs"), container: undefined, data: {} });
const IT: Incident = { id: `d@${START}`, root: { uid: "d", kind: "Deployment", namespace: "shop", name: "web" }, start: START, end: at(20), severe: true, reasons: [{ reason: "Error", resources: 1 }], restarts: 4, oomKills: 0, members: [], memberCount: 0, warnings: null };

describe("원인", () => {
  it("같은 말은 한 줄로 묶고 나온 곳을 모은다. 확인된 것이 먼저다", () => {
    const cs = causesOf([f({ code: "node", level: "likely", resource: pod("n1"), container: undefined, data: { reasons: ["x"] } }), f({}), f({ resource: pod("b") })], START);
    expect(cs.map((c) => [c.level, c.where])).toEqual([["cause", ["a / app", "b / app"]], ["likely", []]]);
    expect(cs[0]?.title).toMatch(/^readiness 검사 실패 2회/);
  });

  it("변경은 다른 원인이 없을 때만 원인이고, 참고는 올리지 않는다", () => {
    expect(causesOf([f({}), change], START)).toHaveLength(1);
    expect(causesOf([change], START)[0]?.title).toMatch(/배포 시작/);
    expect(causesOf([{ ...change, level: "context" }], START)).toEqual([]);
    expect(causesOf([f({ code: "security" }), change], START, true)).toEqual([]);
  });
});

describe("경과", () => {
  it("변경, 시작, 재시작의 처음과 마지막, 회복을 시각 순으로", () => {
    const r = (min: number) => ({ at: at(min), pod: pod("a"), container: "app", reason: "Error", exitCode: 1, count: 1 });
    const ms = momentsOf(IT, { findings: [change, f({ at: at(1) })], restarts: [r(9), r(0), r(4)] }, []);
    expect(ms.map((m) => [m.kind, m.when])).toEqual([["change", "시작 5분 전"], ["start", ""], ["restart", "시작할 때"], ["restart", "시작 9분 뒤"], ["end", "시작 20분 뒤"]]);
    expect(ms[0]?.title).toBe("새 ReplicaSet rs 로 배포 시작");
    expect(ms[3]?.title).toBe("마지막 재시작, 모두 3회");
  });
});

describe("번호로 찾기", () => {
  it("시작이 앞당겨졌어도 그 시각을 덮는 같은 워크로드의 장애를 찾는다", () => {
    expect(findIncident([IT], IT.id)).toBe(IT);
    expect(findIncident([IT], `d@${at(5)}`)).toBe(IT);
    expect(findIncident([IT], `d@${at(30)}`)).toBeNull();
    expect(findIncident([IT], `e@${START}`)).toBeNull();
    expect(findIncident([IT], "없음")).toBeNull();
  });
});
