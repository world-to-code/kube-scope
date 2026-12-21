import { describe, expect, it } from "vitest";
import type { GraphEdge, GraphNode, Kind, KubeEvent, Resource, ResourceRef, Status, TimelineBucket } from "../api/types";
import { NODE_H, NODE_W, focusViewport } from "../features/explorer/layout";
import { problemChains, problemOrder } from "./graph";
import { explainReason, groupProblems, latestEventFor, sinceIsKnown, summarize, unresolvedOwners } from "./problems";
import { adjacentBadTime, formatDuration, formatSpan } from "./time";
import { groupSize, niceMax, warnBars, warningTakeaway } from "./warnings";

const MIN = 60_000;

function ref(kind: Kind, name: string, namespace = "shop"): ResourceRef {
  return { uid: `${kind}-${name}`, kind, namespace, name };
}
function res(kind: Kind, name: string, status: Status, reason: string, owner: ResourceRef | null = null, observedAt = "2026-11-30T10:00:00Z"): Resource {
  return { ...ref(kind, name), status, reason, observedAt, firstSeenAt: "2026-11-30T09:00:00Z", owner };
}

const startsOf = (rs: readonly Resource[]) => Object.fromEntries(rs.map((r) => [r.uid, r.observedAt]));

describe("groupProblems", () => {
  const deploy = ref("Deployment", "cart");
  const rs = ref("ReplicaSet", "cart-7d9");

  it("Pod 만 아프고 소유자는 멀쩡해도, 조상 사슬을 따라 최상위 워크로드 한 건으로 묶는다", () => {
    const pods = [
      res("Pod", "cart-7d9-a", "error", "CrashLoopBackOff", rs, "2026-11-30T10:05:00Z"),
      res("Pod", "cart-7d9-b", "error", "CrashLoopBackOff", rs, "2026-11-30T10:02:00Z"),
    ];
    expect(unresolvedOwners(pods)).toEqual([rs.uid]);
    const groups = groupProblems(pods, new Map([[rs.uid, [deploy]]]), startsOf(pods));
    expect(groups).toHaveLength(1);
    const g = groups[0];
    expect(g?.root).toEqual(deploy);
    expect(g?.rootStatus).toBeNull();
    expect(g?.pods).toHaveLength(2);
    expect(g?.since).toBe(Date.parse("2026-11-30T10:02:00Z")); // 가장 먼저 나빠진 때
    // 준비 상태가 오락가락해 상태가 방금 바뀌었어도, 이어지는 장애의 시작을 말한다. 더 늦은 것은 쓰지 않는다
    const began = (iso: string) => groupProblems(pods, new Map([[rs.uid, [deploy]]]), startsOf(pods), new Map([[deploy.uid, Date.parse(iso)]]))[0]?.since;
    expect(began("2026-11-30T09:40:00Z")).toBe(Date.parse("2026-11-30T09:40:00Z"));
    expect(began("2026-11-30T10:04:00Z")).toBe(Date.parse("2026-11-30T10:02:00Z"));
    expect(groupProblems(pods, new Map(), {})[0]?.since).toBeNull(); // 시작 시각을 모르면 observedAt 으로 대신하지 않는다
    expect(g && summarize(g)).toBe("Pod 2개 CrashLoopBackOff");
    expect(g?.focusUid).toBe("Pod-cart-7d9-a");
  });

  it("소유자도 문제 목록에 있으면 따로 묻지 않고 그 사슬로 묶는다. 조상을 모르면 직속 소유자가 묶음의 이름이 된다", () => {
    const d = res("Deployment", "cart", "degraded", "MinimumReplicasUnavailable");
    const r = res("ReplicaSet", "cart-7d9", "degraded", "ReplicasNotReady", deploy);
    const p = res("Pod", "cart-7d9-a", "pending", "Unschedulable", rs);
    const orphan = res("Pod", "job-x-1", "error", "Error", ref("Job", "job-x"));
    expect(unresolvedOwners([d, r, p, orphan])).toEqual(["Job-job-x"]);
    const groups = groupProblems([d, r, p, orphan], new Map(), {});
    expect(groups.map((g) => g.root.name)).toEqual(["job-x", "cart"]); // 오류가 저하보다 먼저
    const cart = groups[1];
    expect(cart?.members).toHaveLength(3);
    expect(cart?.rootStatus).toBe("degraded");
    expect(cart?.worst).toBe("degraded");
    expect(cart && summarize(cart)).toBe("Pod 1개 Unschedulable"); // 가장 구체적인 Pod 의 이유
  });

  it("소유자가 없는 리소스는 자기 자신이 한 건이고, 정상인 것은 버린다", () => {
    const pv = res("PersistentVolume", "pvc-1", "degraded", "Released");
    const ok = res("Pod", "fine", "healthy", "");
    const groups = groupProblems([pv, ok], new Map(), {});
    expect(groups).toHaveLength(1);
    expect(groups[0] && summarize(groups[0])).toBe("Released");
    expect(explainReason("Released")).toMatch(/볼륨/);
    expect(explainReason("SomethingNew")).toBeNull();
  });

  it("묶음에 속한 리소스의 가장 최근 경고 이벤트를 찾는다", () => {
    const p = res("Pod", "cart-7d9-a", "error", "CrashLoopBackOff", rs);
    const [g] = groupProblems([p], new Map([[rs.uid, [deploy]]]), {});
    const ev = (id: string, object: ResourceRef, severity: "WARN" | "INFO" = "WARN"): KubeEvent => ({ id, ts: "2026-11-30T10:00:00Z", firstTs: null, count: 1, severity, reason: "BackOff", message: id, component: "kubelet", object });
    const events = [ev("other", ref("Pod", "else")), ev("info", p, "INFO"), ev("on-root", deploy), ev("older", p)];
    expect(g && latestEventFor(g, events)?.id).toBe("on-root");
    expect(g && latestEventFor(g, [])).toBeNull();
  });
});

describe("그래프의 문제 사슬", () => {
  const n = (uid: string, kind: Kind, status: Status = "healthy"): GraphNode => ({ uid, kind, namespace: "ns", name: uid, status, reason: "" });
  const owns = (source: string, target: string): GraphEdge => ({ source, target, type: "owns" });

  it("멀쩡한 소유자에게 아래의 가장 나쁜 상태를 달아 준다", () => {
    const nodes = [n("d", "Deployment"), n("rs", "ReplicaSet"), n("p1", "Pod", "pending"), n("p2", "Pod", "error"), n("d2", "Deployment"), n("p3", "Pod")];
    const edges = [owns("d", "rs"), owns("rs", "p1"), owns("rs", "p2"), owns("d2", "p3"), { source: "p2", target: "d2", type: "runsOn" } as GraphEdge];
    const chains = problemChains(nodes, edges);
    expect([...chains.entries()].sort()).toEqual([
      ["d", "error"],
      ["rs", "error"],
    ]);
  });

  it("문제를 도는 순서: 나쁜 것부터, 같은 상태면 Pod 부터", () => {
    const nodes = [n("a-deploy", "Deployment", "degraded"), n("z-pod", "Pod", "degraded"), n("ok", "Pod"), n("m-pod", "Pod", "error")];
    expect(problemOrder(nodes).map((x) => x.uid)).toEqual(["m-pod", "z-pod", "a-deploy"]);
  });

  it("focusViewport: 소유 사슬이 들어오면 묶음을 가운데에, 안 들어오면 고른 리소스를 오른쪽에 붙인다", () => {
    const target = { x: 1000, y: 200 };
    const fits = focusViewport(target, [{ x: 1000 - NODE_W - 72, y: 180 }], { width: 1200, height: 600 }, 1);
    expect(fits.x).toBeCloseTo(600 - (1000 - NODE_W - 72 + 1000 + NODE_W) / 2);
    expect(fits.y).toBeCloseTo(300 - (200 + NODE_H / 2));
    const tight = focusViewport(target, [{ x: 0, y: 0 }], { width: 500, height: 600 }, 1, 32);
    expect((target.x + NODE_W) * 1 + tight.x).toBeCloseTo(500 - 32); // 고른 리소스의 오른쪽 끝이 여백 안쪽에 온다
  });

  it("focusViewport: 사슬이 지금 배율로 안 들어오면 줄여서 넣는다 (0.8 까지는 보통 여백, 좁으면 0.62 까지 좁은 여백으로)", () => {
    const PITCH = NODE_W + 73; // 열 사이 간격
    const target = { x: 2 * PITCH, y: 200 };
    const chain = [{ x: 0, y: 200 }, { x: PITCH, y: 190 }]; // Deployment → ReplicaSet → Pod
    const chainWidth = 2 * PITCH + NODE_W;
    const visible = (vp: { zoom: number; x: number }, width: number) => vp.x >= 0 && chainWidth * vp.zoom + vp.x <= width + 0.001;

    // 0.9 배율이면 들어온다 → 그 배율로 줄이고 가운데에
    const wide = (chainWidth * 0.9 + 64) | 0;
    const a = focusViewport(target, chain, { width: wide, height: 600 }, 1);
    expect(a.zoom).toBeGreaterThanOrEqual(0.8);
    expect(a.zoom).toBeLessThan(1);
    expect(visible(a, wide)).toBe(true);
    expect(a.x + (chainWidth / 2) * a.zoom).toBeCloseTo(wide / 2);

    // 상세 패널이 열린 1440px 의 그래프 폭(약 620px): 0.8 로는 안 되지만 0.62 이상이면 사슬 전체가 보인다
    const b = focusViewport(target, chain, { width: 620, height: 600 }, 1);
    expect(b.zoom).toBeLessThan(0.8);
    expect(b.zoom).toBeGreaterThanOrEqual(0.62);
    expect(visible(b, 620)).toBe(true);
    expect(b.y).toBeCloseTo(300 - (200 + NODE_H / 2) * b.zoom);

    // 그보다도 좁으면 배율을 건드리지 않고 고른 리소스를 오른쪽에 붙인다
    const c = focusViewport(target, chain, { width: 480, height: 600 }, 1);
    expect(c.zoom).toBe(1);
    expect((target.x + NODE_W) + c.x).toBeCloseTo(480 - 32);

    // 이미 작게 보고 있으면 키우지 않는다
    expect(focusViewport(target, chain, { width: 2000, height: 600 }, 0.7).zoom).toBe(0.7);
  });
});

describe("시간 막대와 경고 차트의 계산", () => {
  const T0 = Date.parse("2026-11-30T10:00:00Z");
  const bucket = (i: number, warnings: number, bad = 0): TimelineBucket => ({ t: new Date(T0 + i * 30_000).toISOString(), warnings, events: warnings, changes: 0, bad });

  it("adjacentBadTime: 커서 앞뒤에서 가장 가까운, 경고가 있었거나 나빠진 구간의 끝", () => {
    const buckets = [bucket(0, 0, 1), bucket(1, 0), bucket(2, 0, 2), bucket(3, 0), bucket(4, 0, 1)];
    const cursor = T0 + 3 * 30_000; // 2번 구간의 끝에 서 있다
    expect(adjacentBadTime(buckets, 30_000, cursor, -1)).toBe(T0 + 30_000);
    expect(adjacentBadTime(buckets, 30_000, cursor, 1)).toBe(T0 + 5 * 30_000);
    expect(adjacentBadTime(buckets, 30_000, T0 + 30_000, -1)).toBeNull();
    expect(adjacentBadTime([bucket(0, 5)], 30_000, T0 + 10 * MIN, -1)).toBe(T0 + 30_000); // 경고만 있어도 간다
    expect(adjacentBadTime([bucket(0, 0)], 30_000, T0 + 10 * MIN, -1)).toBeNull();
  });

  it("groupSize: 막대가 말하기 쉬운 길이가 되게 합친다", () => {
    expect(groupSize(120, 30)).toBe(4); // 1시간 → 2분 막대 30개
    expect(groupSize(120, 180)).toBe(5); // 6시간 → 15분 막대 24개
    expect(groupSize(120, 7.5)).toBe(4); // 15분 → 30초 막대 30개
    expect(groupSize(120, 720)).toBe(5); // 24시간 → 1시간 막대 24개
    expect(groupSize(0, 30)).toBe(1);
  });

  it("warnBars 와 한 줄 결론", () => {
    const buckets = Array.from({ length: 8 }, (_, i) => bucket(i, i === 5 ? 7 : i === 1 ? 2 : 0));
    const bars = warnBars(buckets, 30, 4);
    expect(bars.map((b) => b.warnings)).toEqual([2, 7]);
    expect(bars[1]?.start).toBe(T0 + 2 * MIN);
    expect(bars[1]?.end).toBe(T0 + 4 * MIN);
    const text = warningTakeaway(bars, "1시간", T0 + 10 * MIN);
    expect(text).toMatch(/^최근 1시간: 경고 9건, \d\d:\d\d 무렵에 가장 많았음 \(7건\)$/);
    expect(warningTakeaway(warnBars(buckets.slice(0, 1), 30, 4), "1시간", T0)).toBe("최근 1시간: 경고 이벤트가 없었습니다");
    expect(warningTakeaway(bars.slice(1), "6시간", T0)).toMatch(/경고 7건, 모두 .* 무렵에 발생$/);
  });

  it("축과 길이 표기", () => {
    expect(niceMax(0)).toBe(4);
    expect(niceMax(7)).toBe(8);
    expect(niceMax(5)).toBe(6);
    expect(niceMax(27)).toBe(40);
    expect(niceMax(100)).toBe(100);
    expect(formatSpan(30)).toBe("30초");
    expect(formatSpan(120)).toBe("2분");
    expect(formatSpan(3600)).toBe("1시간");
    expect(formatDuration(20_000)).toBe("방금부터");
    expect(formatDuration(35 * MIN)).toBe("35분째");
    expect(formatDuration(95 * MIN)).toBe("1시간 35분째");
    expect(formatDuration(51 * 60 * MIN)).toBe("2일 3시간째");
  });
});

describe("문제가 시작된 때를 아는가", () => {
  const oldest = Date.parse("2026-11-30T10:00:00Z");
  it("관측 시각이 수집 시작에서 2분 안이면 시작을 모르는 것으로 본다", () => {
    expect(sinceIsKnown(oldest, oldest)).toBe(false);
    expect(sinceIsKnown(oldest + 90_000, oldest)).toBe(false);
    expect(sinceIsKnown(oldest + 121_000, oldest)).toBe(true);
    expect(sinceIsKnown(oldest + 3_600_000, null)).toBe(true); // 메타를 아직 못 받았으면 그대로 믿는다
    expect(sinceIsKnown(null, oldest)).toBe(false);
  });
});
