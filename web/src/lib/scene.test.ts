import { describe, expect, it } from "vitest";
import type { StoryLink, StoryMember, StoryResponse, StoryStep } from "../api/types";
import { SCENE_PODS, buildScene, playClock, sceneAt, sceneLayoutInput, sceneTimes, sliderMarks } from "./scene";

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
const until = (t: number) => t + 8000;
const look = (s: number) => sceneAt(scene, steps, T0 + s * 1000, until);

describe("관계 재연", () => {
  it("그린 것이 없는 ReplicaSet 과 이어지지 않은 리소스는 뺀다", () => {
    expect(scene.nodes.map((n) => n.uid).sort()).toEqual(["n1", "new", "old", "rs", "svc", "web"]);
  });

  it("다른 네임스페이스의 둘레 리소스는 이 구간에 바뀐 것만 그린다", () => {
    const gw = (uid: string, p: Partial<StoryMember> = {}) => member({ uid, kind: "Gateway", namespace: "edge", ...p });
    const s = buildScene(
      {
        ...story,
        related: [
          ...(story.related ?? []),
          member({ uid: "route", kind: "HTTPRoute" }),
          gw("same"),
          gw("broke", { points: [{ at: at(0), status: "healthy", reason: "" }, { at: at(200), status: "degraded", reason: "NotAccepted" }] }),
          gw("made", { createdAt: at(50) }),
        ],
        links: [...(story.links ?? []), link("route", "svc", "routes"), link("same", "route", "routes"), link("broke", "route", "routes"), link("made", "route", "routes")],
      },
      win,
    );
    const uids = s.nodes.map((n) => n.uid);
    expect(uids).toContain("route");
    expect(uids).toContain("broke");
    expect(uids).toContain("made");
    expect(uids).not.toContain("same");
    expect(uids).toContain("n1"); // 클러스터 공통인 Node 는 바뀌지 않아도 그린다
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
    const times = sceneTimes(scene, steps, until);
    for (let i = 0; i + 1 < times.length; i += 1) {
      const a = times[i] as number;
      const b = times[i + 1] as number;
      expect(sceneAt(scene, steps, b - 1, until)).toEqual(sceneAt(scene, steps, a, until));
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
  it("몰린 일은 하나씩 보이게 늘리고 조용한 구간은 줄인다. 앞뒤로 바꿔도 같은 시각이다", () => {
    const moments = [T0 + 10_000, T0 + 10_150, T0 + 10_160, T0 + 400_000];
    const c = playClock(moments, [], win, 4, true);
    const span = (a: number, b: number) => c.toPlay(T0 + b) - c.toPlay(T0 + a);
    expect(span(10_000, 10_150)).toBeCloseTo(900);
    expect(span(10_150, 400_000)).toBeCloseTo(1800); // 거의 같은 때의 변화는 한 장면이다
    const step = (ms: number): StoryStep => ({ ...(steps[0] as StoryStep), at: at(10), playAt: new Date(T0 + ms).toISOString() });
    const s = playClock(moments, [step(10_150), step(10_160), step(10_163)], win, 4, true);
    expect(s.toPlay(T0 + 10_160) - s.toPlay(T0 + 10_150)).toBeCloseTo(900); // 단계는 붙어 있어도 하나씩
    expect(s.toPlay(T0 + 10_163) - s.toPlay(T0 + 10_160)).toBeCloseTo(900);
    expect(playClock(moments, [], win, 4, false).toPlay(T0 + 400_000)).toBeGreaterThan(97_000);
    for (const t of [0, 5000, 10_075, 10_155, 200_000, 600_000]) expect(c.toTime(c.toPlay(T0 + t))).toBeCloseTo(T0 + t, 0);
    expect(c.toTime(1e9)).toBe(win.to);
  });

  it("일이 아주 많아도 재생이 끝없이 길어지지 않는다", () => {
    const moments = Array.from({ length: 1500 }, (_, i) => T0 + 1000 + i * 300);
    expect(playClock(moments, [], win, 1, true).toPlay(win.to)).toBeLessThan(260_000);
  });

  it("막대의 같은 자리에서는 가장 중요한 표시만 남긴다", () => {
    expect(sliderMarks(steps, win, 10)).toEqual([
      { at: T0 + 119_000, tone: "warn" },
      { at: T0 + 120_000, tone: "info" },
    ]);
    expect(sliderMarks(steps, win, 2)).toEqual([{ at: T0 + 119_000, tone: "warn" }]);
  });
});

describe("기록이 온전하지 않을 때", () => {
  const rs = (uid: string, p: Partial<StoryMember>) => member({ uid, kind: "ReplicaSet", owner: "web", ...p });
  const count = (s: number, desired: number, ready: number) => ({ at: at(s), status: "healthy" as const, reason: "", desired, ready });
  const at0 = (s: StoryResponse, t: number, showOld = false) => {
    const sc = buildScene(s, win, showOld);
    return { sc, v: sceneAt(sc, s.steps, T0 + t * 1000, until) };
  };

  it("처음 본 것을 만들어진 것으로 보여 주지 않는다", () => {
    const s = { ...story, members: [...story.members, member({ uid: "late", owner: "rs", seenAt: at(200), points: [{ at: at(200), status: "healthy", reason: "" }] })] };
    expect(at0(s, 100).v.nodes.get("late")).toMatchObject({ life: "unrecorded", status: "unknown", pulse: null });
    expect(at0(s, 201).v.nodes.get("late")).toMatchObject({ life: "alive", pulse: null });
  });

  it("지난 배포의 빈 ReplicaSet 은 빼고, 설정을 켜거나 쓰인 적이 있으면 그린다", () => {
    const s = { ...story, members: [...story.members, rs("past", { deletedAt: at(300), points: [count(0, 0, 0)] }), rs("failed", { points: [count(0, 0, 0), count(50, 1, 0)] })] };
    const uids = at0(s, 0).sc.nodes.map((n) => n.uid);
    expect(uids).not.toContain("past");
    expect(uids).toContain("failed");
    expect(at0(s, 0, true).sc.nodes.map((n) => n.uid)).toContain("past");
  });

  it("언제 이어졌는지 모르는 선은 방금 이어진 것처럼 보이지 않는다", () => {
    const links = [...(story.links ?? []).filter((l) => l.type !== "selects"), { ...link("svc", "new", "selects", 150), spans: [{ from: at(150), to: null, fromApprox: true }] }];
    const s = { ...story, links };
    expect(at0(s, 120).v.links.get("selects:svc>new")).toMatchObject({ on: false, maybe: true });
    expect(at0(s, 120).v.nodes.get("svc")?.serves).toBe("unknown");
    expect(at0(s, 151).v.links.get("selects:svc>new")).toMatchObject({ on: true, maybe: false, pulse: null });
    expect(at0(s, 151).v.nodes.get("svc")?.serves).toBe(1);
  });

  it("Pod 수의 변화와 새 Pod 의 진행을 보여 준다", () => {
    const phases = [{ name: "scheduled" as const, at: at(101) }, { name: "started" as const, at: at(103), playAt: at(103.5) }, { name: "ready" as const, at: at(110) }];
    const s = { ...story, workload: { ...story.workload, points: [count(0, 1, 1), count(100, 1, 0)] }, members: story.members.map((m) => (m.uid === "new" ? { ...m, phases } : m)) };
    expect(at0(s, 101).v.nodes.get("web")?.counts).toEqual({ desired: 1, ready: 0, was: 1 });
    expect(at0(s, 120).v.nodes.get("web")?.counts).toEqual({ desired: 1, ready: 0, was: null });
    expect([101, 103, 104, 111, 130].map((t) => at0(s, t).v.nodes.get("new")?.progress)).toEqual([1, 1, 4, 5, null]);
  });
});
