import { describe, expect, it } from "vitest";
import type { StoryMember, StoryResponse, StoryStep } from "../api/types";
import {
  storyPods,
  activityDomain,
  actorLabel,
  commitUrl,
  adjacentStepTime,
  aroundWindow,
  buildHeadline,
  canReplay,
  changedKeysText,
  countSeries,
  describeStep,
  filterSteps,
  formatElapsed,
  laneGroups,
  laneStart,
  limitLanes,
  phaseSegments,
  phaseTable,
  problemSpans,
  replaySearch,
  rolloutDuration,
  rolloutWindow,
  groupReplay,
  shortImage,
  podsAtByOwner,
  stateAt,
  stepIndexAt,
  summarizePods,
  warnSteps,
} from "./replay";
import { formatClock } from "./time";

const T0 = Date.parse("2026-11-30T13:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const win = { from: T0, to: T0 + 600_000 };
const clock = (s: number) => formatClock(T0 + s * 1000, T0);
/** URL 에 싣는 초 단위 표기 */
const sec = (s: number) => at(s).replace(".000Z", "Z");

function member(p: Partial<StoryMember> & { name: string }): StoryMember {
  return { uid: p.name, kind: "Pod", namespace: "shop", owner: "", createdAt: null, deletedAt: null, phases: [], points: [], ...p };
}
const deploy = member({ name: "web", kind: "Deployment" });
const oldRs = member({ name: "web-old", kind: "ReplicaSet", owner: "web", points: [{ at: at(0), status: "healthy", reason: "", desired: 1, ready: 1 }] });
const newRs = member({ name: "web-new", kind: "ReplicaSet", owner: "web", createdAt: at(120) });
const freshPod = member({
  name: "web-new-aaa",
  owner: "web-new",
  createdAt: at(120.2),
  node: "worker-1",
  images: ["registry.example/shop/web:1.4.2"],
  phases: [
    { name: "scheduled", at: at(120) },
    { name: "pulling", at: at(121) },
    { name: "pulled", at: at(125) },
    { name: "created", at: at(125) },
    { name: "started", at: at(126) },
    { name: "ready", at: at(133.4) },
  ],
  points: [
    { at: at(120.2), status: "pending", reason: "Pending" },
    { at: at(133.4), status: "healthy", reason: "" },
  ],
});
const oldPod = member({
  name: "web-old-zzz",
  owner: "web-old",
  deletedAt: at(165),
  phases: [{ name: "killing", at: at(134) }],
  points: [
    { at: at(0), status: "healthy", reason: "" },
    { at: at(134.3), status: "terminating", reason: "Terminating" },
  ],
});
const ev = (s: number, source: string, reason: string, object: StoryMember, message = "", severity: "INFO" | "WARN" = "INFO"): StoryStep => ({
  at: at(s),
  type: "event",
  source,
  reason,
  message,
  severity,
  count: 1,
  object: { uid: object.uid, kind: object.kind, namespace: object.namespace, name: object.name },
});
const steps: StoryStep[] = [
  ev(120, "deployment-controller", "ScalingReplicaSet", deploy, "Scaled up replica set web-new from 0 to 1"),
  ev(120, "replicaset-controller", "SuccessfulCreate", newRs, "Created pod: web-new-aaa"),
  ev(120, "default-scheduler", "Scheduled", freshPod, "Successfully assigned shop/web-new-aaa to worker-1"),
  ev(121, "kubelet", "Pulling", freshPod, 'Pulling image "registry.example/shop/web:1.4.2"'),
  ev(125, "kubelet", "Pulled", freshPod, 'Successfully pulled image "registry.example/shop/web:1.4.2" in 4.0s. Image size: 1 bytes.'),
  { at: at(133.4), type: "change", source: "", reason: "", change: "Updated", status: "healthy", prevStatus: "pending", object: { uid: freshPod.uid, kind: "Pod", namespace: "shop", name: freshPod.name } },
  ev(134, "kubelet", "Killing", oldPod, "Stopping container web"),
  { at: at(165), type: "change", source: "", reason: "Terminating", change: "Deleted", status: "terminating", prevStatus: "terminating", object: { uid: oldPod.uid, kind: "Pod", namespace: "shop", name: oldPod.name } },
];
const story: StoryResponse = {
  from: at(0),
  to: at(600),
  truncated: false,
  workload: {
    ...deploy,
    points: [
      { at: at(0), status: "healthy", reason: "", desired: 1, ready: 1, upToDate: 1, available: 1 },
      { at: at(120.3), status: "healthy", reason: "RollingUpdate", desired: 1, ready: 1, upToDate: 1, available: 1 },
      { at: at(133.4), status: "healthy", reason: "RollingUpdate", desired: 1, ready: 2, upToDate: 1, available: 2 },
      { at: at(134.3), status: "healthy", reason: "", desired: 1, ready: 1, upToDate: 1, available: 1 },
    ],
  },
  members: [oldRs, newRs, freshPod, oldPod],
  steps,
};

describe("Pod 생애의 칸", () => {
  it("구간 안에서 만들어진 Pod: 대기부터 준비 완료까지 이어지고, 같은 초에 지나간 단계는 폭이 없어 빠진다", () => {
    const segs = phaseSegments(freshPod, win);
    expect(segs.map((s) => s.kind)).toEqual(["scheduled", "pulling", "created", "started", "ready"]);
    // Event(초 단위)가 생성 관측(ms)보다 앞서면 생성 시각으로 당긴다 → 대기는 폭이 0
    expect(segs[0]).toMatchObject({ from: T0 + 120_200, to: T0 + 121_000 });
    expect(segs.find((s) => s.kind === "pulling")).toMatchObject({ from: T0 + 121_000, to: T0 + 125_000, open: false });
    expect(segs.at(-1)).toMatchObject({ kind: "ready", to: win.to, open: true });
    // 칸은 빈틈없이 이어진다
    segs.slice(1).forEach((s, i) => expect(s.from).toBe(segs[i]?.to));
  });

  it("구간 전부터 있던 Pod: 왼쪽 끝에서 시작하고(정상이었으면 준비 완료), 지워진 때 끝난다", () => {
    const segs = phaseSegments(oldPod, win);
    expect(segs).toEqual([
      { kind: "ready", from: win.from, to: T0 + 134_000, open: false },
      { kind: "killing", from: T0 + 134_000, to: T0 + 165_000, open: false },
    ]);
    // 그때 정상이 아니었으면 단계를 알 수 없다
    const unknown = phaseSegments(member({ name: "x", points: [{ at: at(0), status: "error", reason: "CrashLoopBackOff" }] }), win);
    expect(unknown).toEqual([{ kind: "prior", from: win.from, to: win.to, open: true }]);
  });

  it("구간이 수집 시작보다 앞에서 시작하면, 모르는 앞부분은 그리지 않고 첫 관측부터 시작한다", () => {
    const late = member({ name: "late", points: [{ at: at(200), status: "degraded", reason: "ContainersNotReady" }] });
    expect(laneStart(late, win)).toEqual({ t: T0 + 200_000, before: false });
    expect(phaseSegments(late, win)).toEqual([{ kind: "prior", from: T0 + 200_000, to: win.to, open: true }]);
    expect(phaseTable(late, win)[0]).toMatchObject({ kind: "prior", at: T0 + 200_000 });
    expect(laneStart(oldPod, win)).toEqual({ t: win.from, before: true });
    expect(laneStart(freshPod, win)).toEqual({ t: T0 + 120_200, before: false });
  });

  it("단계가 빠져 있어도 있는 것만으로 잇는다", () => {
    const stuck = member({ name: "stuck", createdAt: at(10), phases: [{ name: "scheduled", at: at(11) }, { name: "pulling", at: at(12) }] });
    expect(phaseSegments(stuck, win).map((s) => [s.kind, s.open])).toEqual([["waiting", false], ["scheduled", false], ["pulling", true]]);
    const none = member({ name: "pending", createdAt: at(10) });
    expect(phaseSegments(none, win)).toEqual([{ kind: "waiting", from: T0 + 10_000, to: win.to, open: true }]);
    // 구간 밖에서 지워졌거나 만들어진 것은 칸이 없다
    expect(phaseSegments(member({ name: "late", createdAt: at(700) }), win)).toEqual([]);
  });

  it("단계 표: 단계마다 머문 시간 (이미지 받기 4초), 폭이 0 인 단계도 나온다", () => {
    const rows = phaseTable(freshPod, win);
    expect(rows.map((r) => r.kind)).toEqual(["waiting", "scheduled", "pulling", "pulled", "created", "started", "ready"]);
    expect(rows.find((r) => r.kind === "pulling")?.durationMs).toBe(4000);
    expect(rows.find((r) => r.kind === "pulled")?.durationMs).toBe(0);
    expect(rows.find((r) => r.kind === "waiting")?.durationMs).toBe(0); // 음수가 되지 않는다
    expect(rows.at(-1)?.durationMs).toBeNull(); // 아직 이어지는 중
    expect(phaseTable(oldPod, win).map((r) => [r.kind, r.durationMs])).toEqual([["ready", 134_000], ["killing", 31_000]]);
  });

  it("문제 상태였던 시간대를 뽑고, 이어진 것은 합친다", () => {
    const spans = problemSpans(
      [
        { at: at(0), status: "pending", reason: "Pending" },
        { at: at(12), status: "error", reason: "ErrImagePull" },
        { at: at(45), status: "error", reason: "ImagePullBackOff" },
        { at: at(300), status: "healthy", reason: "" },
        { at: at(400), status: "degraded", reason: "ContainersNotReady" },
      ],
      win,
    );
    expect(spans).toEqual([
      { from: T0 + 12_000, to: T0 + 300_000, status: "error", reason: "ImagePullBackOff" },
      { from: T0 + 400_000, to: win.to, status: "degraded", reason: "ContainersNotReady" },
    ]);
    expect(problemSpans([{ at: at(400), status: "error", reason: "Error" }], win, at(450))[0]?.to).toBe(T0 + 450_000);
  });
});

describe("한 줄 요약", () => {
  it("끝난 배포: 언제 새 ReplicaSet 이 만들어졌고 Pod 몇 개가 교체됐는지, 얼마나 걸렸는지", () => {
    const h = buildHeadline(story, win, T0);
    expect(h.quiet).toBe(false);
    expect(h.text).toBe(`web: ${clock(120)} 에 새 ReplicaSet 이 만들어지고 Pod 1개가 교체됐습니다. 새 Pod 가 준비되기까지 13초, 예전 Pod 가 다 사라지기까지 45초 걸렸습니다.`);
  });

  it("끝나지 않은 배포: 준비되지 않은 Pod 수와 이유를 말하고, 실패라고 단정하지 않는다", () => {
    const stuck = member({
      name: "web-new-bad",
      owner: "web-new",
      createdAt: at(122),
      phases: [{ name: "scheduled", at: at(122) }, { name: "pulling", at: at(123) }],
      points: [{ at: at(122), status: "pending", reason: "Pending" }, { at: at(170), status: "error", reason: "ImagePullBackOff" }],
    });
    const h = buildHeadline({ ...story, members: [oldRs, newRs, stuck, member({ name: "web-old-zzz", owner: "web-old", points: oldPod.points.slice(0, 1) })] }, win, T0);
    expect(h.text).toContain("Pod 1개가 떴지만, 그중 1개가 구간이 끝날 때까지 준비되지 않았습니다 (ImagePullBackOff)");
    expect(h.text).toContain("배포가 끝나지 않았습니다");
    expect(h.text).not.toMatch(/실패/);
  });

  it("예전 Pod 가 아직 종료 중이면 걸린 시간을 말하지 않는다", () => {
    const dying = { ...oldPod, deletedAt: null };
    const h = buildHeadline({ ...story, members: [oldRs, newRs, freshPod, dying] }, win, T0);
    expect(h.text).toContain("예전 Pod 1개는 아직 종료 중입니다");
    expect(h.text).not.toContain("걸렸습니다");
  });

  it("변화가 없으면 그렇게 말한다", () => {
    const quiet = buildHeadline({ ...story, workload: { ...story.workload, points: story.workload.points.slice(0, 1) }, members: [oldRs, member({ name: "p", owner: "web-old" })], steps: [] }, win, T0);
    expect(quiet).toEqual({ text: "web: 이 구간에는 변화가 없습니다.", quiet: true });
  });

  it("새 ReplicaSet 없이 Pod 만 바뀐 경우와, Event 만 있던 경우", () => {
    const sts = { ...story, members: [{ ...freshPod, owner: "web" }, { ...oldPod, owner: "web" }] };
    expect(buildHeadline(sts, win, T0).text).toBe(`web: ${clock(120)} 에 Pod 1개가 새 Pod 로 교체됐습니다. 새 Pod 는 13초 만에 준비됐습니다.`);
    const n = (s: number, desired: number, ready: number) => ({ at: at(s), status: "healthy" as const, reason: "", desired, ready });
    const down = { ...sts, workload: { ...sts.workload, points: [n(0, 1, 1), n(120, 1, 0), n(120.8, 1, 1)] } };
    expect(buildHeadline(down, win, T0).text).toContain("준비된 Pod 가 하나도 없던 시간은 0.8초입니다.");
    const scaled = { ...sts, workload: { ...sts.workload, points: [n(0, 1, 1), n(110, 2, 1), n(140, 1, 1)] } };
    expect(buildHeadline(scaled, win, T0).text).toBe("web: 이 구간에 Pod 1개가 새로 만들어지고 1개가 지워졌습니다.");
    const only = { ...story, members: [member({ name: "p", owner: "web" })], steps: [ev(30, "kubelet", "Unhealthy", oldPod, "Readiness probe failed", "WARN")] };
    expect(buildHeadline(only, win, T0).text).toBe("web: 이 구간에 Pod 는 그대로였고, Event 1건(경고 1건)이 있었습니다.");
  });
});

describe("시간과 구간", () => {
  it("걸린 시간 표기", () => {
    expect(formatElapsed(400)).toBe("1초 미만");
    expect(formatElapsed(1258)).toBe("1초");
    expect(formatElapsed(32_400)).toBe("32초");
    expect(formatElapsed(125_000)).toBe("2분 5초");
    expect(formatElapsed(120_000)).toBe("2분");
    expect(formatElapsed(3_780_000)).toBe("1시간 3분");
    expect(rolloutDuration({ startedAt: at(0), finishedAt: at(32.4) })).toBe("32초");
    expect(rolloutDuration({ startedAt: at(0), finishedAt: null })).toBe("진행 중 / 끝난 시각 모름");
  });

  it("배포의 재연 구간: 시작 2분 전 ~ 끝 2분 뒤. 끝을 모르면 시작 + 15분, 지금을 넘으면 '지금까지'", () => {
    const now = T0 + 3_600_000;
    expect(rolloutWindow({ startedAt: at(600.4), finishedAt: at(632.2) }, now)).toEqual({ from: sec(480), to: sec(753) });
    expect(rolloutWindow({ startedAt: at(600), finishedAt: null }, now)).toEqual({ from: sec(480), to: sec(600 + 900 + 120) });
    expect(rolloutWindow({ startedAt: at(3000), finishedAt: null }, now)).toEqual({ from: sec(2880), to: null });
    expect(rolloutWindow({ startedAt: at(3500), finishedAt: at(3550) }, now)).toEqual({ from: sec(3380), to: null });
    expect(aroundWindow(T0 + 1_800_000, now)).toEqual({ from: sec(1200), to: sec(2400) });
    expect(aroundWindow(now - 60_000, now).to).toBeNull();
  });

  it("변화가 몰린 곳으로 볼 범위를 좁히고, 변화가 없거나 넓게 퍼져 있으면 구간 그대로", () => {
    const d = activityDomain(story, win);
    expect(d.from).toBeLessThanOrEqual(T0 + 110_000);
    expect(d.from).toBeGreaterThan(win.from);
    expect(d.to).toBeGreaterThanOrEqual(T0 + 175_000);
    expect(d.to).toBeLessThan(win.to);
    expect(activityDomain({ ...story, steps: [], members: [], workload: { ...deploy, points: [] } }, win)).toBe(win);
    expect(activityDomain({ ...story, steps: [ev(5, "kubelet", "Started", oldPod), ev(590, "kubelet", "Started", oldPod)] }, win)).toBe(win);
  });

  it("파드 수의 계단: 값이 바뀐 점만 남긴다", () => {
    const series = countSeries(story.workload.points, win);
    expect(series.map((s) => s.key)).toEqual(["desired", "ready", "available"]);
    expect(series[0]?.points).toEqual([{ t: T0, v: 1 }]);
    expect(series[1]?.points.map((p) => p.v)).toEqual([1, 2, 1]);
    expect(countSeries(freshPod.points, win)).toEqual([]);
  });
});

describe("줄 묶기", () => {
  it("새 ReplicaSet 이 먼저, Pod 없는 예전 것은 줄을 그리지 않고 센다", () => {
    const empty = member({ name: "web-older", kind: "ReplicaSet", owner: "web" });
    const { groups, emptyOwners } = laneGroups({ ...story, members: [empty, oldRs, oldPod, newRs, freshPod] }, win);
    expect(groups.map((g) => [g.owner.name, g.fresh, g.pods.length])).toEqual([["web-new", true, 1], ["web-old", false, 1]]);
    expect(emptyOwners).toBe(1);
    // 워크로드 바로 아래 Pod (StatefulSet 등)
    expect(laneGroups({ ...story, members: [{ ...freshPod, owner: "web" }] }, win).groups[0]?.owner.name).toBe("web");
  });

  it("줄이 많으면 새 것의 Pod 는 다 보여 주고 예전 것부터 접는다", () => {
    const pods = (owner: string, n: number, fresh: boolean) => Array.from({ length: n }, (_, i) => member({ name: `${owner}-${String(i).padStart(2, "0")}`, owner, createdAt: fresh ? at(120 + i) : null }));
    const { groups } = laneGroups({ ...story, members: [oldRs, newRs, ...pods("web-new", 15, true), ...pods("web-old", 15, false)] }, win);
    const cut = limitLanes(groups, 12);
    expect(cut.groups.map((g) => g.pods.length)).toEqual([15]);
    expect(cut.hidden).toBe(15);
    const few = laneGroups({ ...story, members: [oldRs, newRs, ...pods("web-new", 4, true), ...pods("web-old", 15, false)] }, win);
    expect(limitLanes(few.groups, 12).groups.map((g) => g.pods.length)).toEqual([4, 8]);
    expect(limitLanes(few.groups, 12).hidden).toBe(7);
    expect(limitLanes(few.groups, 30).hidden).toBe(0);
  });
});

describe("단계 기록", () => {
  it("'누가' 를 한국어로, 모르는 구성요소는 그대로", () => {
    expect(actorLabel("deployment-controller")).toBe("Deployment 컨트롤러");
    expect(actorLabel("replicaset-controller")).toBe("ReplicaSet 컨트롤러");
    expect(actorLabel("default-scheduler")).toBe("스케줄러");
    expect(actorLabel("kubectl-rollout")).toBe("kubectl rollout");
    const ref = { uid: "a", kind: "Application", namespace: "cicd", name: "shop" } as const;
    expect(describeStep({ at: "2026-11-30T10:00:00Z", type: "deploy", source: "argocd", reason: "Sync", message: "0f6b2ed582e7c6fac4a62e2484edb512d9c47e6c", object: ref }).text).toBe("커밋 0f6b2ed 의 동기화를 마쳤습니다 (앱 shop)");
    expect(describeStep({ at: "2026-11-30T10:00:00Z", type: "edit", source: "argocd-controller", reason: "Apply", object: { ...ref, kind: "Deployment" } }).text).toBe("Deployment 의 내용(spec)을 바꿨습니다");
    const config = { at: "2026-11-30T10:00:00Z", type: "config", source: "", reason: "DataChanged", object: { ...ref, kind: "ConfigMap" } } as const;
    expect(describeStep({ ...config, keys: ["a", "b"], keysHidden: true }).text).toBe("설정 값이 바뀌었습니다 — 바뀐 키: a, b (볼 권한이 없는 키는 빠져 있습니다)");
    expect(changedKeysText({ keysHidden: true })).toBe("볼 권한이 없는 키");
    expect(changedKeysText({ keysMore: true })).toBe("이름을 기록하지 못한 키");
    expect(changedKeysText({ keys: [..."abcdefgh"], keysMore: true })).toBe("a, b, c, d, e, f 외 2개 이상");
    expect(commitUrl("https://github.com/o/r.git", "0f6b2ed582e7c6fac4a62e2484edb512d9c47e6c")).toBe("https://github.com/o/r/commit/0f6b2ed582e7c6fac4a62e2484edb512d9c47e6c");
    expect(commitUrl("git@github.com:o/r.git", "0f6b2ed582e7c6fac4a62e2484edb512d9c47e6c")).toBeNull();
    expect(commitUrl("https://charts.example", "1.2.3")).toBeNull();
    expect(actorLabel("kubelet")).toBe("kubelet (노드)");
    expect(actorLabel("")).toBe("상태 변화");
    expect(actorLabel("horizontal-pod-autoscaler")).toBe("horizontal-pod-autoscaler");
  });

  it("자주 보는 reason 은 문장으로 푼다", () => {
    const text = (reason: string, message = "", source = "kubelet") => describeStep(ev(0, source, reason, freshPod, message)).text;
    expect(text("ScalingReplicaSet", "Scaled up replica set web-new from 0 to 1")).toBe("ReplicaSet web-new 의 Pod 를 0개에서 1개로 늘렸습니다");
    expect(text("ScalingReplicaSet", "Scaled down replica set web-old from 1 to 0")).toBe("ReplicaSet web-old 의 Pod 를 1개에서 0개로 줄였습니다");
    expect(text("ScalingReplicaSet", "Scaled up replica set web-new to 3")).toBe("ReplicaSet web-new 의 Pod 를 3개로 늘렸습니다");
    expect(text("SuccessfulCreate", "Created pod: web-new-aaa")).toBe("Pod 를 만들었습니다: web-new-aaa");
    expect(text("SuccessfulCreate", "Created job report-1")).toBe("Job 을 만들었습니다: report-1");
    expect(text("SuccessfulDelete", "Deleted pod: web-old-zzz")).toBe("Pod 를 지웠습니다: web-old-zzz");
    expect(text("Scheduled", "Successfully assigned shop/web-new-aaa to worker-1")).toBe("노드 worker-1 에 배정했습니다");
    expect(text("Pulling", 'Pulling image "r/web:1"')).toBe("이미지를 받기 시작했습니다 (r/web:1)");
    expect(text("Pulled", 'Successfully pulled image "r/web:1" in 4.0s. Image size: 1 bytes.')).toBe("이미지를 받았습니다 (4.0s)");
    expect(text("Pulled", 'Container image "r/web:1" already present on machine')).toBe("이미지가 이미 노드에 있어 받지 않았습니다");
    expect(text("Created")).toBe("컨테이너를 만들었습니다");
    expect(text("Started")).toBe("컨테이너를 시작했습니다");
    expect(text("Killing")).toBe("컨테이너를 멈추고 있습니다");
    expect(text("Unhealthy", "Readiness probe failed: HTTP 503")).toBe("준비 상태 검사(readiness)에 실패했습니다");
    expect(text("BackOff", 'Back-off pulling image "r/web:1"')).toMatch(/^이미지 받기에 실패해/);
    expect(text("BackOff", "Back-off restarting failed container")).toMatch(/^컨테이너가 계속 죽어/);
    expect(text("Failed", 'Failed to pull image "r/web:1": not found')).toBe("이미지를 받지 못했습니다");
    expect(text("FailedScheduling", "0/2 nodes are available")).toBe("배정할 노드를 찾지 못했습니다");
    // 모르는 reason 은 원문 그대로, 번역하지 않았다고 알린다
    expect(describeStep(ev(0, "x", "LeaderElection", freshPod))).toEqual({ text: "LeaderElection", translated: false });
  });

  it("관측된 상태 변화", () => {
    expect(describeStep(steps[5] as StoryStep).text).toBe("상태가 대기에서 정상(으)로 바뀌었습니다");
    expect(describeStep(steps[7] as StoryStep).text).toBe("지워졌습니다");
    expect(describeStep({ ...(steps[5] as StoryStep), change: "Created", status: "pending", reason: "NoAvailableReplicas", prevStatus: undefined }).text).toBe("만들어졌습니다 — 상태: 대기 (NoAvailableReplicas)");
  });

  it("누가·대상으로 거른다", () => {
    expect(filterSteps(steps, "kubelet", null).map((s) => s.reason)).toEqual(["Pulling", "Pulled", "Killing"]);
    expect(filterSteps(steps, "", null)).toHaveLength(2);
    expect(filterSteps(steps, null, oldPod.uid).map((s) => s.reason)).toEqual(["Killing", "Terminating"]);
    expect(filterSteps(steps, "kubelet", oldPod.uid)).toHaveLength(1);
    expect(filterSteps(steps, null, null)).toHaveLength(steps.length);
  });
});

describe("재생", () => {
  it("커서 시각까지의 마지막 단계", () => {
    expect(stepIndexAt(steps, T0 + 100_000)).toBe(-1);
    expect(stepIndexAt(steps, T0 + 120_000)).toBe(2); // 같은 초의 세 단계 중 마지막
    expect(stepIndexAt(steps, T0 + 130_000)).toBe(4);
    expect(stepIndexAt(steps, win.to)).toBe(steps.length - 1);
  });

  it("단계별 이동: 같은 시각은 한 번에 지나고, 더 없으면 구간 끝/처음", () => {
    expect(adjacentStepTime(steps, T0, 1, win)).toBe(T0 + 120_000);
    expect(adjacentStepTime(steps, T0 + 120_000, 1, win)).toBe(T0 + 121_000);
    expect(adjacentStepTime(steps, T0 + 165_000, 1, win)).toBe(win.to);
    expect(adjacentStepTime(steps, T0 + 121_000, -1, win)).toBe(T0 + 120_000);
    expect(adjacentStepTime(steps, T0 + 120_000, -1, win)).toBe(win.from);
    expect(adjacentStepTime(steps, win.to, -1, win)).toBe(T0 + 165_000);
  });


  it("이 시각의 상태: 파드 수와, 그때 있는 Pod 가 어느 단계인지", () => {
    const before = stateAt(story, win, T0 + 60_000);
    expect(before).toMatchObject({ desired: 1, ready: 1, stepIndex: -1 });
    expect(before.pods.map((p) => [p.name, p.kind])).toEqual([["web-old-zzz", "ready"]]);

    const pulling = stateAt(story, win, T0 + 123_000);
    expect(pulling.pods.map((p) => [p.name, p.kind, p.status])).toEqual([["web-new-aaa", "pulling", "pending"], ["web-old-zzz", "ready", "healthy"]]);
    expect(summarizePods(pulling.pods)).toBe("이미지 받는 중 1 · 준비 완료 1");

    const overlap = stateAt(story, win, T0 + 134_000);
    expect(overlap).toMatchObject({ ready: 2, desired: 1 });
    expect(summarizePods(overlap.pods)).toBe("준비 완료 1 · 종료 중 1");

    const after = stateAt(story, win, T0 + 200_000);
    expect(after.pods.map((p) => p.name)).toEqual(["web-new-aaa"]); // 지워진 Pod 는 없다
    expect(after).toMatchObject({ ready: 1, stepIndex: steps.length - 1 });
    expect(stateAt(story, win, win.to).pods[0]?.kind).toBe("ready");
    expect(summarizePods([])).toBe("Pod 없음");
  });

  it("Pod 하나를 재연하면 그 Pod 자신이 이 시각의 상태와 생애 줄에 나온다", () => {
    const self = { ...freshPod, owner: "web-new" };
    const one = { ...story, workload: self, members: [] };
    expect(storyPods(one).map((p) => p.name)).toEqual(["web-new-aaa"]);
    expect(stateAt(one, win, T0 + 123_000).pods.map((p) => [p.name, p.kind])).toEqual([["web-new-aaa", "pulling"]]);
    expect(stateAt(one, win, T0 + 60_000).pods).toEqual([]);
    const lanes = laneGroups(one, win).groups;
    expect(lanes.map((g) => [g.owner.uid, g.pods.map((p) => p.name)])).toEqual([["web-new-aaa", ["web-new-aaa"]]]);
    expect(storyPods(story).some((p) => p.kind !== "Pod")).toBe(false);
  });

  it("이 시각의 상태 패널: 그때 있는 Pod 를 소유자별로, Pod 줄과 같은 순서로 묶는다", () => {
    // 교체 중: 새 ReplicaSet 의 Pod 가 먼저, 그다음 예전 것
    const overlap = stateAt(story, win, T0 + 134_000);
    expect(podsAtByOwner(story, win, overlap.pods).map((g) => [g.owner.name, g.pods.map((p) => `${p.name}:${p.kind}`)])).toEqual([
      ["web-new", ["web-new-aaa:ready"]],
      ["web-old", ["web-old-zzz:killing"]],
    ]);
    // 교체 전: 새 ReplicaSet 에는 아직 Pod 가 없으므로 묶음도 없다
    const before = stateAt(story, win, T0 + 60_000);
    expect(podsAtByOwner(story, win, before.pods).map((g) => g.owner.name)).toEqual(["web-old"]);
    // 예전 Pod 가 지워진 뒤
    const after = stateAt(story, win, T0 + 200_000);
    expect(podsAtByOwner(story, win, after.pods).map((g) => [g.owner.name, g.pods.length])).toEqual([["web-new", 1]]);
    expect(podsAtByOwner(story, win, [])).toEqual([]);
  });

  it("경고만: WARN 단계만 시간순 그대로 남긴다", () => {
    const warn = (s: number, reason: string) => ev(s, "kubelet", reason, freshPod, "", "WARN");
    const mixed = [steps[0], warn(128, "Unhealthy"), steps[3], warn(140, "BackOff"), { ...steps[4], severity: undefined }].filter((s): s is StoryStep => s !== undefined);
    expect(warnSteps(mixed).map((s) => s.reason)).toEqual(["Unhealthy", "BackOff"]);
    expect(warnSteps([])).toEqual([]);
    expect(warnSteps(steps.filter((s) => s.severity !== "WARN"))).toEqual([]);
  });
});

describe("링크와 표기", () => {
  it("재연할 수 있는 종류와 질의 문자열", () => {
    expect(["Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob"].every(canReplay)).toBe(true);
    expect(["Pod", "ReplicaSet", "Service", "Node"].some(canReplay)).toBe(false);
    expect(replaySearch({ namespace: "shop", from: at(0), to: at(60) })).toBe(`?namespace=shop&from=${encodeURIComponent(at(0))}&to=${encodeURIComponent(at(60))}`);
    expect(replaySearch({ namespace: null, from: null, to: null })).toBe("");
  });

  it("묶음은 처음부터 끝까지를 재연하고, 24시간을 넘기지 않는다", () => {
    const dep = { uid: "d", kind: "Deployment" };
    const sp = (first: number, latest: number) => new URLSearchParams(groupReplay(dep, first, latest, T0 + 1e9, null)?.search);
    expect(sp(T0, T0 + 600_000).get("from")).toBe(new Date(T0 - 120_000).toISOString().replace(".000Z", "Z"));
    const long = sp(T0 - 50 * 3_600_000, T0);
    expect(Date.parse(long.get("to") ?? "") - Date.parse(long.get("from") ?? "")).toBeLessThanOrEqual(24 * 3_600_000);
    expect(groupReplay({ uid: "n", kind: "Node" }, T0, T0, T0, null)).toBeNull();
  });

  it("이미지 이름 줄이기", () => {
    expect(shortImage("registry.example/shop/web:1.4.2")).toBe("web:1.4.2");
    expect(shortImage("ghcr.io/org/load-gen@sha256:ac4ab16469a124878b8da193e41ea65e1bb6c8012c")).toBe("load-gen@ac4ab16469a1");
  });
});
