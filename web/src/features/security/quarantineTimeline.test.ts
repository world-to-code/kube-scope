import { describe, expect, it } from "vitest";
import type { QuarantineStory } from "../../api/types";
import { after, buildTimeline, facts, hookVerb, policyText } from "./quarantineTimeline";

const pod = { uid: "a", kind: "Pod" as const, namespace: "demo", name: "demo-app-958dm" };
const story: QuarantineStory = {
  quarantine: { pod, workload: null, app: "demo-app", reason: "bash 실행 차단", quarantinedAt: "2026-12-04T08:39:00Z", state: "held", stateAt: "2026-12-04T09:40:00Z", phase: "Running", node: "kube-master" },
  life: [
    { at: "2026-12-04T08:39:00Z", kind: "quarantined", by: "n8n" },
    { at: "2026-12-04T08:39:03Z", kind: "replaced", ref: { ...pod, uid: "b", name: "demo-app-dc67d" } },
    { at: "2026-12-04T08:39:52Z", kind: "restarted", count: 23, reason: "Completed", exitCode: 0, waiting: "CrashLoopBackOff", unhealthy: 174, probe: "Liveness probe failed: context deadline exceeded" },
  ],
  security: {
    state: "ok",
    truncated: false,
    from: "",
    to: "",
    events: [{ at: "2026-12-04T08:38:30Z", policies: ["privesc-block"], action: "SIGKILL", hook: "", process: "/bin/bash -c rm -rf /", parent: "/usr/bin/runc", target: "/bin/bash", container: "app", uid: 0 }],
  },
};

describe("격리 경과", () => {
  it("차단 → 격리(누가) → 새 파드 → 격리 뒤 재시작 순서", () => {
    const e = buildTimeline(story, []);
    expect(e.map((x) => x.key)).toEqual(["s-" + Date.parse("2026-12-04T08:38:30Z") + "-/bin/bash -c rm -rf /-/bin/bash", "l-jail", "l-new", "l-again"]);
    expect(e[1]?.title).toBe("파드 격리 · n8n 자동 대응 흐름 (보안 알림 → 격리 라벨)");
    expect(e[3]?.title).toBe("격리 뒤 재시작 23번 · 지금 CrashLoopBackOff");
    expect(e[3]?.meta).toBe("직전 종료 Completed (0) · 상태 검사 실패 경고 174회");
    expect(e[3]?.code).toMatch(/^Liveness/);
  });
  it("사람이 격리 버튼으로 격리했으면 그 사람 (도구는 meta)", () => {
    const human: QuarantineStory = { ...story, life: [{ at: "2026-12-04T08:39:00Z", kind: "quarantined", by: "n8n", person: "U0TESTUSER1" }] };
    const jail = buildTimeline(human, []).find((x) => x.key === "l-jail");
    expect(jail?.title).toBe("사람이 격리 (@U0TESTUSER1)");
    expect(jail?.meta).toMatch(/n8n/);
    expect(facts(human, [], after).find((x) => x.label === "격리한 쪽")?.value).toBe("사람이 격리 (@U0TESTUSER1)");
    const viaScope: QuarantineStory = { ...story, life: [{ at: "2026-12-04T08:39:00Z", kind: "quarantined", person: "kubescope:00000000-0000-0000-0000-000000000001" }] };
    expect(buildTimeline(viaScope, []).find((x) => x.key === "l-jail")?.title).toBe("사람이 격리 (KubeScope 사용자)");
  });
  it("한눈에 보기에 격리한 쪽과 격리 뒤", () => {
    const f = facts(story, [], after);
    expect(f.find((x) => x.label === "격리한 쪽")?.value).toMatch(/n8n/);
    expect(f.find((x) => x.label === "격리 뒤")?.value).toMatch(/재시작 23번/);
  });
});

it("커널 함수로 동작 이름", () => {
  expect(hookVerb("__x64_sys_execve")).toBe("실행");
  expect(hookVerb("security_file_open")).toBe("열기");
  expect(hookVerb("security_path_unlink")).toBe("지우기");
});

describe("학습 제안으로 승인한 정책", () => {
  it("이름에서 제안 번호를 읽어 뜻을 붙인다", () => {
    expect(policyText(["runtime-guard-learned-e3d669c0ab85-block", "dropper-block"])).toBe(
      "runtime-guard-learned-e3d669c0ab85-block (학습 제안 e3d669c0ab85 로 승인한 차단), dropper-block (임시 경로·웹 루트에 내려받은 파일 실행)",
    );
    expect(policyText(["runtime-guard-learned-zz-block"])).toBe("runtime-guard-learned-zz-block");
  });
});
