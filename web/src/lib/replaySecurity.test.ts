import { describe, expect, it } from "vitest";
import type { StoryMember, StoryStep } from "../api/types";
import { describeStep, readVia, replaySearch, securityHeadline } from "./replay";

const pod = { uid: "q", kind: "Pod" as const, namespace: "demo", name: "demo-app-958dm" };
const sec = (at: string, reason: string, message: string, extra: Partial<StoryStep> = {}): StoryStep => ({ at, type: "security", source: "tetragon", object: pod, reason, message, ...extra });
const steps: StoryStep[] = [
  sec("2026-12-04T08:37:48Z", "EXEC", "/usr/bin/sh -c exec bash", { parent: "/usr/bin/containerd-shim-runc-v2" }),
  sec("2026-12-04T08:38:09Z", "SIGKILL", "/usr/bin/bash", { target: "/usr/bin/su", hook: "security_bprm_creds_for_exec", count: 29 }),
  sec("2026-12-04T08:38:34Z", "EXEC", "/usr/bin/rm -rf /", { parent: "/usr/bin/bash" }),
  { at: "2026-12-04T08:38:59Z", type: "event", source: "n8n (격리 라벨)", object: pod, reason: "Quarantined", severity: "WARN" },
];
const member = (uid: string, name: string, createdAt: string | null): StoryMember =>
  ({ uid, kind: "Pod", namespace: "demo", name, createdAt, deletedAt: null, phases: [], points: [], owner: "rs" }) as unknown as StoryMember;

describe("재연의 보안 흐름", () => {
  it("요약: 들어온 길 → 차단 → 못 막은 것 → 누가 언제 격리 → 새 Pod", () => {
    const text = securityHeadline({ workload: member("d", "demo-app", null), members: [member("q", "demo-app-958dm", null), member("n", "demo-app-dc67d", "2026-12-04T08:38:59Z")], steps });
    expect(text).toBe("demo-app: 보안 위협 — demo-app-958dm 에서 컨테이너 밖에서 셸 접속 → Tetragon 이 su 29번 차단 → rm 실행은 막지 못함 → 격리 (n8n, 1분 11초 뒤) → 새 Pod demo-app-dc67d 로 교체.");
  });
  it("격리가 없으면 요약을 바꾸지 않는다", () => {
    expect(securityHeadline({ workload: member("d", "demo-app", null), members: [], steps: steps.slice(0, 3) })).toBeNull();
  });
  it("단계 문장", () => {
    expect(describeStep(steps[0] as StoryStep).text).toBe("컨테이너 밖에서 셸에 접속했습니다 (kubectl exec 등)");
    expect(describeStep(steps[1] as StoryStep).text).toBe("Tetragon 이 막았습니다 (프로세스 종료) — su 실행");
    expect(describeStep(steps[2] as StoryStep).text).toBe("컨테이너 안에서 rm 을(를) 실행했습니다");
  });
  it("파일을 건드린 기록은 경로로, 여럿을 묶었으면 등", () => {
    expect(describeStep(sec("2026-12-04T08:38:43Z", "POST", "/usr/bin/rm -rf /", { target: "/sys/class/mem", hook: "security_file_open", targetsMore: true, count: 40 })).text).toBe("막지 않고 기록만 했습니다 — /sys/class/mem 등 열기");
  });
  it("들어온 곳은 주소에 남고, 모르는 값은 배포 기록", () => {
    expect(replaySearch({ from: "a", via: "incidents" })).toBe("?from=a&via=incidents");
    expect(replaySearch({ from: "a", via: "rollouts" })).toBe("?from=a");
    expect(readVia("events")).toBe("events");
    expect(readVia("nope")).toBe("rollouts");
  });
});
