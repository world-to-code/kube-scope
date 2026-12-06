import { describe, expect, it } from "vitest";
import type { StoryMember, StoryStep } from "../api/types";
import { entryOf, episodeAt, linesAt, securityEpisodes } from "./securityScene";

const pod = { uid: "q", kind: "Pod" as const, namespace: "demo", name: "demo-app-958dm" };
const T = (s: number) => new Date(Date.parse("2026-12-04T08:37:00Z") + s * 1000).toISOString();
const sec = (s: number, reason: string, message: string, extra: Partial<StoryStep> = {}): StoryStep => ({ at: T(s), type: "security", source: "tetragon", object: pod, reason, message, ...extra });
const jail: StoryStep = { at: T(119), type: "event", source: "n8n (격리 라벨)", object: pod, reason: "Quarantined", message: "보안 탐지로 격리됨 (DemoCompromiseBlocked). 원래 라벨을 떼어", severity: "WARN" };
const steps: StoryStep[] = [
  sec(0, "EXEC", '/usr/bin/sh -c "cp /code/* /var/www/html/"', { parent: "/usr/bin/containerd-shim-runc-v2" }),
  sec(48, "EXEC", '/usr/bin/sh -c "echo; TERM=xterm-256color; exec bash"', { parent: "/usr/bin/containerd-shim-runc-v2", userId: 10001 }),
  sec(49, "EXEC", "/usr/bin/bash", { parent: "/usr/bin/sh" }),
  sec(69, "SIGKILL", "/usr/bin/bash", { target: "/usr/bin/su", hook: "security_bprm_creds_for_exec", policies: ["privesc-audit", "privesc-block"], count: 28, until: T(95) }),
  sec(94, "EXEC", "/usr/bin/rm -rf /", { parent: "/usr/bin/bash" }),
  jail,
];
const members = [{ uid: "n", kind: "Pod", name: "demo-app-dc67d", createdAt: T(119) } as unknown as StoryMember];

describe("보안 장면", () => {
  it("터미널 접속: 시작 명령은 빼고, 접속은 제목이 되고, 명령만 줄로", () => {
    const [ep] = securityEpisodes({ members, steps });
    expect(ep?.entry).toBe("terminal");
    expect(ep?.user).toBe("uid 10001");
    expect(ep?.alert).toBe("DemoCompromiseBlocked");
    expect(ep?.jailer).toBe("n8n");
    expect(ep?.lines.map((l) => [l.command, l.outcome])).toEqual([
      ["bash", "ran"],
      ["su", "blocked"],
      ["rm -rf /", "ran"],
    ]);
    expect(ep?.replacement?.name).toBe("demo-app-dc67d");
    expect(ep?.start).toBe(Date.parse(T(48)));
  });
  it("커서에 따라 침입·대응, 잇단 차단은 횟수가 자란다", () => {
    const eps = securityEpisodes({ members, steps });
    expect(episodeAt(eps, Date.parse(T(30)))).toBeNull();
    expect(episodeAt(eps, Date.parse(T(70)))?.phase).toBe("intrude");
    expect(episodeAt(eps, Date.parse(T(120)))?.phase).toBe("respond");
    const ep = eps[0];
    if (!ep) throw new Error("장면 없음");
    expect(linesAt(ep, Date.parse(T(69))).at(-1)?.shownCount).toBe(1);
    expect(linesAt(ep, Date.parse(T(95))).find((l) => l.command === "su")?.shownCount).toBe(28);
  });
  it("웹 서버가 셸을 띄우면 웹 경로 (명령 주입·웹셸)", () => {
    expect(entryOf([sec(0, "EXEC", "/bin/sh -c id", { parent: "/usr/local/bin/python3" })])).toEqual({ entry: "web", launcher: "python3" });
    expect(entryOf([sec(0, "EXEC", "/tmp/x", { parent: "/usr/bin/bash" })]).entry).toBe("dropper");
    // attack-lab 시나리오: Java 는 jspawnhelper 를 거치고, PHP 는 apache2 가 올라온 /tmp 파일을 직접 실행하다 막힌다
    expect(entryOf([sec(0, "EXEC", "/opt/java/openjdk/lib/jspawnhelper 21.0.13", { parent: "/opt/java/openjdk/bin/java -Xmx64m" })])).toEqual({ entry: "web", launcher: "java" });
    expect(entryOf([sec(0, "SIGKILL", "/usr/sbin/apache2 -DFOREGROUND", { parent: "/usr/sbin/apache2 -DFOREGROUND", target: "/tmp/x" })])).toEqual({ entry: "web", launcher: "apache2" });
  });
});
