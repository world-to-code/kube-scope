import { describe, expect, it } from "vitest";
import type {
  ProblemContext,
  ResourceRef,
  StoryResponse,
  StoryStep,
} from "../api/types";
import { buildChain } from "./chain";

const T = Date.parse("2026-12-03T10:00:00Z");
const iso = (minutes: number) => new Date(T + minutes * 60_000).toISOString();
const ref = (kind: string, name: string, namespace = "shop"): ResourceRef => ({
  uid: `${kind}-${name}`,
  kind: kind as ResourceRef["kind"],
  namespace,
  name,
});
const web = ref("Deployment", "web");
const step = (minutes: number, s: Partial<StoryStep>): StoryStep => ({
  at: iso(minutes),
  type: "event",
  object: web,
  reason: "",
  source: "",
  ...s,
});

function story(
  steps: StoryStep[],
  extra: Partial<StoryResponse> = {},
): StoryResponse {
  return {
    from: iso(-60),
    to: iso(30),
    truncated: false,
    workload: {
      ...web,
      owner: "",
      createdAt: null,
      deletedAt: null,
      phases: [],
      points: [],
    },
    members: [],
    steps,
    ...extra,
  };
}

describe("buildChain", () => {
  it("문제 앞의 배포·설정 변경과 문제 뒤의 첫 경고를 시간 순서로 나눈다", () => {
    const c = buildChain({
      workload: web,
      since: T,
      reason: "CrashLoopBackOff",
      context: undefined,
      story: story([
        step(-90, {
          type: "deploy",
          object: ref("Application", "shop", "argocd"),
          message: "abcdef1234",
        }), // 창 밖
        step(-20, {
          type: "deploy",
          object: ref("Application", "shop", "argocd"),
          message: "abcdef1234",
        }),
        step(-19, {
          type: "change",
          object: ref("ReplicaSet", "web-2"),
          change: "Created",
        }),
        step(-18, {
          type: "change",
          object: ref("Pod", "web-2-a"),
          change: "Created",
        }), // 사슬에 넣지 않는다
        step(-5, {
          type: "config",
          object: ref("ConfigMap", "web-config"),
          keys: ["app.yaml"],
          keysHidden: true,
        }),
        step(1, {
          type: "event",
          object: ref("Pod", "web-2-a"),
          reason: "BackOff",
          severity: "WARN",
          message: "Back-off restarting",
        }),
        step(2, {
          type: "event",
          object: ref("Pod", "web-2-b"),
          reason: "BackOff",
          severity: "WARN",
        }), // 같은 이유는 한 번
        step(3, {
          type: "event",
          object: ref("Pod", "web-2-b"),
          reason: "Pulled",
          severity: "INFO",
        }),
      ]),
    });
    expect(c.before.map((i) => i.kind)).toEqual([
      "deploy",
      "rollout",
      "config",
    ]);
    expect(c.before[0]?.detail).toBe("커밋 abcdef1");
    expect(c.before[0]?.via).toBe("이 워크로드를 배포하는 Argo CD Application");
    expect(c.before[2]?.detail).toBe(
      "바뀐 키: app.yaml (볼 권한이 없는 키 있음)",
    );
    expect(c.after.map((i) => i.kind)).toEqual(["warning"]);
    expect(c.after[0]?.via).toBe("이 워크로드의 Pod");
    expect(c.start.at).toBe(T);
  });

  it("공용 노드의 문제와, 같은 것을 쓰다가 뒤이어 문제가 시작된 다른 워크로드를 잇는다", () => {
    const node = {
      ...ref("Node", "w1", ""),
      status: "error",
      reason: "NotReady",
    } as ProblemContext["shared"][number]["resource"];
    const api = ref("Deployment", "api");
    const old = ref("Deployment", "old");
    const ctx: ProblemContext = {
      at: iso(30),
      since: {},
      shared: [
        {
          resource: node,
          since: iso(-3),
          affected: [
            { root: web, status: "error", pods: 1, since: iso(0) },
            { root: api, status: "error", pods: 2, since: iso(4) },
            { root: old, status: "error", pods: 1, since: iso(-30) }, // 먼저 시작한 것은 번진 것이 아니다
          ],
        },
      ],
      changed: [
        {
          resource: ref("ConfigMap", "shared-config"),
          at: iso(-8),
          keys: [],
          keysMore: false,
          keysHidden: true,
          affected: [
            { root: web, status: "error", pods: 1, since: iso(0) },
            {
              root: ref("Deployment", "cart"),
              status: "degraded",
              pods: 1,
              since: iso(6),
            },
          ],
        },
      ],
    };
    const c = buildChain({
      workload: web,
      since: T,
      reason: "",
      story: undefined,
      context: ctx,
    });
    expect(c.before.map((i) => `${i.kind}:${i.object.name}`)).toEqual([
      "config:shared-config",
      "shared:w1",
    ]);
    expect(c.before[0]?.detail).toBe(
      "바뀐 키: 볼 수 있는 키 없음 (볼 권한이 없는 키 있음)",
    );
    expect(c.before[1]?.via).toBe("Pod 가 있는 노드");
    expect(c.after.map((i) => `${i.object.name} ${i.via}`)).toEqual([
      "api 같은 노드(w1)를 쓰는 워크로드",
      "cart 같은 ConfigMap(shared-config)을 쓰는 워크로드",
    ]);
  });

  it("재연과 문제 맥락에 같은 설정 변경이 있으면 하나만 둔다", () => {
    const cm = ref("ConfigMap", "web-config");
    const c = buildChain({
      workload: web,
      since: T,
      reason: "",
      context: {
        at: iso(0),
        since: {},
        shared: [],
        changed: [
          {
            resource: cm,
            at: iso(-5),
            keys: ["a"],
            keysMore: false,
            keysHidden: false,
            affected: [{ root: web, status: "error", pods: 1, since: iso(0) }],
          },
        ],
      },
      story: story([step(-5, { type: "config", object: cm, keys: ["a"] })], {
        recordedFrom: iso(-40),
        truncated: true,
      }),
    });
    expect(c.before).toHaveLength(1);
    expect(c.recordedFrom).toBe(T - 40 * 60_000);
    expect(c.truncated).toBe(true);
  });

  it("남은 것이 없어도 문제의 시작은 있다", () => {
    const c = buildChain({
      workload: web,
      since: T,
      reason: "CrashLoopBackOff",
      story: story([]),
      context: undefined,
    });
    expect(c.before).toEqual([]);
    expect(c.after).toEqual([]);
    expect(c.start.title).toBe("이 워크로드의 문제가 시작됐습니다");
  });
});
