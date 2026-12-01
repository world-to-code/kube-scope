import { describe, expect, it } from "vitest";
import type { StoryLink, StoryMember, StoryResponse, StoryStep } from "../api/types";
import { SCENE_PODS, buildScene, quietAdvance, sceneAt, sceneLayoutInput, sceneTimes, sliderMarks } from "./scene";

const T0 = Date.UTC(2026, 11, 1, 10);
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const win = { from: T0, to: T0 + 600_000 };

function member(p: Partial<StoryMember> & { uid: string }): StoryMember {
  return { name: p.uid, kind: "Pod", namespace: "shop", owner: "", createdAt: null, deletedAt: null, phases: [], points: [{ at: at(0), status: "healthy", reason: "" }], ...p };
}
const link = (source: string, target: string, type: StoryLink["type"], from = 0, to: number | null = null): StoryLink => ({ source, target, type, spans: [{ from: at(from), to: to === null ? null : at(to) }] });

const steps: StoryStep[] = [
  { at: at(119), type: "event", object: { uid: "new", kind: "Pod", namespace: "shop", name: "new" }, reason: "Unhealthy", source: "kubelet", message: "Readiness probe failed", severity: "WARN" },
  { at: at(120), type: "event", object: { uid: "new", kind: "Pod", namespace: "shop", name: "new" }, reason: "Started", source: "kubelet", severity: "INFO" },
];
const story: StoryResponse = {
  from: at(0),
  to: at(600),
  truncated: false,
  workload: member({ uid: "web", kind: "Deployment" }),
  members: [
    member({ uid: "rs", kind: "ReplicaSet", owner: "web" }),
    member({ uid: "empty", kind: "ReplicaSet", owner: "web" }),
    member({ uid: "old", owner: "rs", deletedAt: at(90) }),
    member({
      uid: "new",
      owner: "rs",
      createdAt: at(100),
      points: [
        { at: at(100), status: "pending", reason: "" },
        { at: at(110), status: "healthy", reason: "" },
        { at: at(300), status: "error", reason: "CrashLoopBackOff" },
      ],
    }),
  ],
  related: [member({ uid: "svc", kind: "Service" }), member({ uid: "n1", kind: "Node", namespace: "" }), member({ uid: "alone", kind: "ConfigMap" })],
  links: [link("web", "rs", "owns"), link("rs", "old", "owns", 0, 90), link("rs", "new", "owns", 100), link("svc", "new", "selects", 110), link("old", "n1", "runsOn", 0, 90), link("new", "n1", "runsOn", 101)],
  steps,
};
const scene = buildScene(story, win);
const look = (s: number) => sceneAt(scene, steps, T0 + s * 1000, 8000);

describe("관계 재연", () => {
  it("그린 것이 없는 ReplicaSet 과 이어지지 않은 리소스는 뺀다", () => {
    expect(scene.nodes.map((n) => n.uid).sort()).toEqual(["n1", "new", "old", "rs", "svc", "web"]);
  });

  it("앞의 Pod 가 사라진 뒤 같은 Node 에 생긴 Pod 는 그 자리를 물려받는다", () => {
    expect(scene.slotOf.get("new")).toBe("old");
    const input = sceneLayoutInput(scene);
    expect(input.nodes.map((n) => n.uid)).not.toContain("new");
    expect(input.edges.some((e) => e.source === "new" || e.target === "new")).toBe(false);
  });

  it("생기기 전, 있는 동안, 지워진 뒤를 구분하고, 물려받은 자리에는 흔적을 남기지 않는다", () => {
    expect(look(50).nodes.get("new")?.life).toBe("before");
    expect(look(95).nodes.get("old")).toMatchObject({ life: "gone", ghost: true, pulse: { kind: "died" } });
    expect(look(101).nodes.get("old")).toMatchObject({ life: "gone", ghost: false });
    expect(look(101).nodes.get("new")).toMatchObject({ life: "alive", status: "pending", pulse: { kind: "born" } });
    expect(look(130).nodes.get("new")?.pulse).toBeNull();
  });

  it("문제가 생긴 순간을 알리고, 그것에 기대는 쪽으로만 이어 간다", () => {
    expect(look(299).nodes.get("svc")?.impact).toBeNull();
    const v = look(301);
    expect(v.nodes.get("new")?.pulse).toEqual({ kind: "status", at: T0 + 300_000 });
    expect(["svc", "rs", "web", "n1"].map((u) => v.nodes.get(u)?.impact)).toEqual(["error", "error", "error", null]);
    expect(v.links.get("selects:svc>new")?.impact).toBe("error");
    expect(v.links.get("runsOn:new>n1")?.impact).toBeNull();
  });

  it("선은 이어진 동안만 보이고, 구간 전부터 있던 선은 방금 이어진 것이 아니다", () => {
    expect(look(1).links.get("owns:web>rs")).toMatchObject({ on: true, pulse: null });
    expect(look(105).links.get("selects:svc>new")?.on).toBe(false);
    expect(look(111).links.get("selects:svc>new")).toMatchObject({ on: true, pulse: { kind: "on" } });
    expect(look(91).links.get("owns:rs>old")).toMatchObject({ on: false, pulse: { kind: "off" } });
  });

  it("경고는 뒤이은 일반 기록이 덮지 않는다", () => {
    expect(look(121).nodes.get("new")?.note).toMatchObject({ warn: true, text: "준비 상태 검사(readiness)에 실패했습니다" });
    expect(look(140).nodes.get("new")?.note).toBeNull();
  });

  it("그림은 정해진 시각에서만 바뀐다", () => {
    const times = sceneTimes(scene, steps, 8000);
    for (let i = 0; i + 1 < times.length; i += 1) {
      const a = times[i] as number;
      const b = times[i + 1] as number;
      expect(sceneAt(scene, steps, b - 1, 8000)).toEqual(sceneAt(scene, steps, a, 8000));
    }
  });

  it("Pod 가 많으면 문제가 있던 것을 남긴다. 새 응답이 없으면 소유 관계만 그린다", () => {
    const many = Array.from({ length: 40 }, (_, i) => member({ uid: `p${i}`, owner: "web" }));
    many.push(member({ uid: "bad", owner: "web", points: [{ at: at(0), status: "error", reason: "" }] }));
    const s = buildScene({ ...story, members: many, related: undefined, links: undefined }, win);
    expect(s.hiddenPods).toBe(41 - SCENE_PODS);
    expect(s.links.some((l) => l.target === "bad")).toBe(true);
  });
});

describe("재생", () => {
  it("조용한 구간만 빨리 감고, 다음 일을 건너뛰지 않는다", () => {
    const moments = [T0 + 10_000, T0 + 400_000];
    const hold = 8000;
    const go = (s: number, m: number[] | null = moments) => quietAdvance(T0 + s * 1000, 50, 4, m, win, hold).t - T0;
    expect(go(12)).toBe(12_200); // 방금 일이 있었다
    expect(go(395)).toBe(395_200); // 곧 일이 있다
    expect(go(100, null)).toBe(100_200);
    expect(go(100)).toBeGreaterThan(130_000);
    let t = T0 + 20_000;
    for (let i = 0; i < 40 && t < T0 + 392_000; i += 1) t = quietAdvance(t, 1000, 4, moments, win, hold).t;
    expect(t).toBeLessThan(T0 + 400_000);
    let r = { t: T0 + 420_000, done: false };
    for (let i = 0; i < 200 && !r.done; i += 1) r = quietAdvance(r.t, 50, 4, moments, win, hold);
    expect(r).toEqual({ t: win.to, done: true });
  });

  it("막대의 같은 자리에서는 가장 중요한 표시만 남긴다", () => {
    expect(sliderMarks(steps, win, 10)).toEqual([
      { at: T0 + 119_000, tone: "warn" },
      { at: T0 + 120_000, tone: "info" },
    ]);
    expect(sliderMarks(steps, win, 2)).toEqual([{ at: T0 + 119_000, tone: "warn" }]);
  });
});
