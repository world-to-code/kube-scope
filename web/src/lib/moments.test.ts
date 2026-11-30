import { describe, expect, it } from "vitest";
import type { Change, KubeEvent, ResourceRef, Status } from "../api/types";
import { aroundTime, buildMoments, momentSteps, nextStep, parseClip, prevStep, warningsByUid } from "./moments";

const T0 = Date.parse("2026-12-01T00:00:00Z");
const iso = (ms: number) => new Date(T0 + ms).toISOString();
const ref = (uid: string): ResourceRef => ({ uid, kind: "Pod", namespace: "shop", name: uid });
const ev = (id: string, ms: number, uid: string, severity: "WARN" | "INFO" = "WARN"): KubeEvent => ({ id, ts: iso(ms), firstTs: null, count: 1, severity, reason: "Unhealthy", message: "", component: "kubelet", object: ref(uid) });
const ch = (id: string, ms: number, prev: Status | null, status: Status, change: Change["change"] = "Updated"): Change => ({ id, observedAt: iso(ms), change, resource: ref("p"), status, reason: "", prevStatus: prev });

describe("구간에서 일어난 일", () => {
  const events = [ev("1", 5_000, "a"), ev("2", 1_000, "a"), ev("3", 2_000, "b", "INFO")];
  const changes = [ch("1", 3_400, "healthy", "degraded"), ch("2", 9_000, "degraded", "healthy"), ch("3", 500, null, "healthy", "Created"), ch("4", 9_500, "degraded", "degraded", "Deleted")];

  it("경고·나빠짐·회복을 오래된 것부터 늘어놓고, 나머지는 켰을 때만 넣는다", () => {
    expect(buildMoments(events, changes, false).map((m) => [m.key, m.type])).toEqual([
      ["e:2", "warn"],
      ["c:1", "bad"],
      ["e:1", "warn"],
      ["c:2", "recovered"],
    ]);
    expect(buildMoments(events, changes, true).map((m) => m.key)).toEqual(["c:3", "e:2", "c:1", "e:1", "c:2", "c:4"]);
  });

  it("재생은 일이 반영된 초에서 선다 (올림, 중복 없음, 구간 안에서만)", () => {
    const moments = buildMoments([...events, ev("4", 3_900, "c")], changes, false);
    const steps = momentSteps(moments, { from: T0 + 1_000, to: T0 + 8_000 });
    expect(steps.map((s) => s - T0)).toEqual([1_000, 4_000, 5_000]);
    expect(nextStep(steps, T0 + 1_000)).toBe(T0 + 4_000);
    expect(nextStep(steps, T0 + 5_000)).toBeNull();
    expect(prevStep(steps, T0 + 5_000)).toBe(T0 + 4_000);
    expect(prevStep(steps, T0 + 1_000)).toBeNull();
  });

  it("리소스별 경고 건수를 센다", () => {
    expect([...warningsByUid(buildMoments(events, changes, true))]).toEqual([["a", 2]]);
  });

  it("시점 하나면 앞뒤로 적어도 1분, 막대가 성기면 두 칸을 본다", () => {
    expect(aroundTime(T0, 10_000, Infinity)).toEqual({ from: T0 - 60_000, to: T0 + 60_000 });
    expect(aroundTime(T0, 180_000, T0 + 1_000)).toEqual({ from: T0 - 360_000, to: T0 + 1_000 });
  });

  it("URL 의 구간을 읽고, 틀린 값은 버린다", () => {
    expect(parseClip("2026-12-01T00:00:00Z~2026-12-01T00:05:00Z")).toEqual({ from: T0, to: T0 + 300_000 });
    for (const bad of [null, "", "x~y", "2026-12-01T00:05:00Z~2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z"]) expect(parseClip(bad)).toBeNull();
  });
});
