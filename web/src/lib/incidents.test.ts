import { describe, expect, it } from "vitest";
import type { Fix, Incident, KubeEvent } from "../api/types";
import { averageDuration, averageText, durationText, findingText, headline, incidentFixes, incidentReplay, nodeWarningRows, repeatedIds, warningReplay } from "./incidents";

const base: Incident = {
  id: "d@t",
  root: { uid: "d", kind: "Deployment", namespace: "demo", name: "api" },
  start: "2026-12-04T10:00:00Z",
  end: null,
  severe: true,
  reasons: [{ reason: "OOMKilled", resources: 1 }],
  restarts: 3,
  oomKills: 3,
  members: [],
  memberCount: 1,
  warnings: null,
};
const now = Date.parse("2026-12-04T10:47:00Z");

describe("장애 한 줄 결론", () => {
  it("OOM 은 횟수와 함께", () => {
    expect(headline(base)).toBe("메모리 한도를 넘어 강제 종료됨 (OOMKilled 3회)");
  });
  it("증상뿐이면 경고의 원인을 앞세운다 (볼륨)", () => {
    const it2 = {
      ...base,
      reasons: [{ reason: "ContainersNotReady", resources: 1 }],
      warnings: [
        { resource: base.root, reason: "Unhealthy", message: "probe", count: 9, last: base.start },
        { resource: base.root, reason: "FailedAttachVolume", message: "already attached", count: 2, last: base.start },
      ],
    };
    expect(headline(it2)).toBe("볼륨을 노드에 붙이지 못함 (FailedAttachVolume)");
  });
  it("상태 검사 실패는 검사 종류에 따라 결과를 말한다 (readiness 는 재시작이 아니다)", () => {
    const notReady = { ...base, reasons: [{ reason: "ContainersNotReady", resources: 1 }] };
    const w = (probe?: "liveness" | "readiness" | "startup") => ({ ...notReady, warnings: [{ resource: base.root, reason: "Unhealthy", probe, message: "", count: 3, last: base.start }] });
    expect(headline(w("readiness"))).toBe("readiness 검사에 실패해 서비스 트래픽에서 빠짐 (재시작은 안 함)");
    expect(headline(w("liveness"))).toMatch(/다시 시작함$/);
    expect(headline(w())).toBe("상태 검사(probe)에 실패함");
    const f = findingText({ code: "readiness", level: "likely", resource: { uid: "p", kind: "Pod", namespace: "demo", name: "api-1" }, data: { count: 9, message: "HTTP 503" } }, base.start);
    expect(f.title).toBe("api-1: readiness 검사 실패 9회 → 서비스 트래픽에서 빠짐 (재시작은 안 함)");
    const th = findingText({ code: "throttle", level: "likely", resource: { uid: "p", kind: "Pod", namespace: "demo", name: "api-1" }, data: { ratio: 0.624 } }, base.start);
    expect(th.title).toBe("api-1: CPU 한도에 막힘 (주기의 최대 62%가 스로틀링)");
    const ex = findingText({ code: "exit", level: "cause", resource: { uid: "p", kind: "Pod", namespace: "mlops", name: "train-1" }, container: "main", data: { exitCode: 1, reason: "Error" } }, base.start);
    expect(ex.title).toMatch(/^train-1 \/ main: 종료 코드 1/);
  });
  it("원인이 이미 분명하면 경고로 덮지 않는다", () => {
    expect(headline({ ...base, warnings: [{ resource: base.root, reason: "FailedMount", message: "", count: 1, last: base.start }] })).toMatch(/OOMKilled/);
  });
});

describe("걸린 시간과 재연", () => {
  it("진행 중이면 째, 끝났으면 동안, 재시작 순간이면 순간", () => {
    expect(durationText(base, now)).toBe("47분째");
    expect(durationText({ ...base, end: "2026-12-04T10:26:00Z" }, now)).toBe("26분 동안");
    expect(durationText({ ...base, end: base.start }, now)).toBe("순간");
  });
  it("시작 10분 전부터, 진행 중이면 지금까지, 시작 시각에 커서", () => {
    const r = incidentReplay(base, now, "demo");
    expect(r?.pathname).toBe("/replay/d");
    const sp = new URLSearchParams(r?.search);
    expect(sp.get("from")).toBe("2026-12-04T09:50:00Z");
    expect(sp.get("to")).toBeNull();
    expect(sp.get("t")).toBe(base.start);
    const done = new URLSearchParams(incidentReplay({ ...base, end: "2026-12-04T10:20:00Z" }, now, null)?.search);
    expect(done.get("to")).toBe("2026-12-04T10:25:00Z");
    expect(incidentReplay({ ...base, root: { ...base.root, kind: "Node" } }, now, null)).toBeNull();
  });
  it("경고 한 줄은 그 시각 앞뒤 5분을 재연한다", () => {
    const sp = new URLSearchParams(warningReplay(base.root, Date.parse("2026-12-04T10:12:30Z"), now, "demo")?.search);
    expect([sp.get("from"), sp.get("to"), sp.get("t"), sp.get("via")]).toEqual(["2026-12-04T10:07:30Z", "2026-12-04T10:17:30Z", "2026-12-04T10:12:30Z", "incidents"]);
    expect(warningReplay({ ...base.root, kind: "Pod" }, now, now, null)).toBeNull();
  });
});

describe("노드 경고", () => {
  const ev = (id: string, reason: string, ts: string, count: number, message = reason): KubeEvent => ({
    id, ts, firstTs: null, count, severity: "WARN", reason, message, component: "kubelet", object: { uid: "n1", kind: "Node", namespace: "", name: "worker-1" },
  });
  it("노드·이유마다 한 줄, 횟수는 더하고 내용은 가장 늦은 것", () => {
    const rows = nodeWarningRows([ev("1", "MemoryPressure", "2026-12-04T10:01:00Z", 2, "옛"), ev("2", "MemoryPressure", "2026-12-04T10:05:00Z", 3, "새"), ev("3", "EvictionThresholdMet", "2026-12-04T10:02:00Z", 0)]);
    expect(rows.map((r) => [r.reason, r.count, r.message, r.last])).toEqual([
      ["MemoryPressure", 5, "새", "2026-12-04T10:05:00Z"],
      ["EvictionThresholdMet", 1, "EvictionThresholdMet", "2026-12-04T10:02:00Z"],
    ]);
  });
});

describe("근거 문장", () => {
  const start = "2026-12-04T10:00:00Z";
  it("OOM: 한도와 직전 최대 사용량", () => {
    const t = findingText({ code: "oom", level: "cause", resource: { uid: "p", kind: "Pod", namespace: "d", name: "api-1" }, container: "app", data: { count: 2, limit: "768Mi", limitBytes: 768 * 2 ** 20, peakBytes: 767 * 2 ** 20 } }, start);
    expect(t.title).toBe("api-1 / app: 메모리 한도 768Mi 를 다 써서 강제 종료 2회 (OOMKilled)");
    expect(t.detail).toMatch(/최대 사용량 767Mi \(한도의 100%\)/);
  });
  it("한도 변경은 시작 기준 시각과 도구, kubectl 이면 Git 밖의 변경", () => {
    const t = findingText({ code: "spec", level: "likely", at: "2026-12-04T09:35:00Z", resource: { uid: "d", kind: "Deployment", namespace: "d", name: "api" }, container: "app", data: { what: "limits.memory", from: "1Gi", to: "768Mi", tools: ["kubectl-patch"] } }, start);
    expect(t.title).toBe("시작 25분 전: api 메모리 한도 (app) 1Gi → 768Mi (kubectl-patch)");
    expect(t.detail).toMatch(/Git/);
  });
  it("크래시: 종료 코드의 뜻", () => {
    const t = findingText({ code: "crash", level: "cause", resource: { uid: "p", kind: "Pod", namespace: "d", name: "api-1" }, container: "app", data: { count: 3, exitCodes: { "1": 3 } } }, start);
    expect(t.detail).toContain("1 앱 오류 3회");
  });
});

describe("장애와 이어지는 수정안", () => {
  const fix = (id: string, createdAt: string, name = "api"): Fix => ({
    id, state: "ready", label: "", terminal: false, kind: "config", title: id, attempts: 1, targets: [{ kind: "Deployment", namespace: "demo", name }],
    changes: [], impact: [], history: [], createdBy: "", createdVia: "", createdAt, updatedAt: createdAt,
  });
  it("대상과 시간이 맞는 것만", () => {
    const fixes = [fix("in", "2026-12-04T10:20:00Z"), fix("early", "2026-12-04T09:00:00Z"), fix("other", "2026-12-04T10:20:00Z", "web"), fix("pod", "2026-12-04T10:30:00Z", "api-7f-x")];
    const it = { ...base, members: [{ resource: { uid: "p", kind: "Pod" as const, namespace: "demo", name: "api-7f-x" }, start: base.start, end: null, reasons: [], restarts: 0, oomKills: 0 }] };
    expect(incidentFixes(it, fixes, now).map((f) => f.id)).toEqual(["in", "pod"]);
    // 끝난 장애는 끝난 뒤 하루까지
    const ended = { ...base, end: "2026-12-04T10:30:00Z" };
    expect(incidentFixes(ended, [fix("late", "2026-12-05T11:00:00Z"), fix("next", "2026-12-05T09:00:00Z")], now).map((f) => f.id)).toEqual(["next"]);
  });
});

describe("목록 머리의 숫자", () => {
  const ref = (name: string) => ({ kind: "Deployment" as const, namespace: "shop", name, uid: name });
  it("같은 워크로드에 24시간 안에 다시 난 장애만 센다", () => {
    const items = [
      { id: "a1", root: ref("a"), start: "2026-12-20T00:00:00Z", end: "2026-12-20T00:30:00Z" },
      { id: "a2", root: ref("a"), start: "2026-12-20T10:00:00Z", end: null },
      { id: "b1", root: ref("b"), start: "2026-12-18T00:00:00Z", end: "2026-12-18T00:10:00Z" },
      { id: "b2", root: ref("b"), start: "2026-12-20T00:00:00Z", end: "2026-12-20T00:10:00Z" },
    ];
    expect([...repeatedIds(items)]).toEqual(["a2"]);
  });
  it("평균 지속은 끝난 것만", () => {
    const avg = averageDuration([
      { start: "2026-12-20T00:00:00Z", end: "2026-12-20T00:20:00Z" },
      { start: "2026-12-20T00:00:00Z", end: "2026-12-20T00:40:00Z" },
      { start: "2026-12-20T00:00:00Z", end: null },
    ]);
    expect(averageText(avg)).toBe("30분");
    expect(averageText(averageDuration([]))).toBe("—");
  });
});
