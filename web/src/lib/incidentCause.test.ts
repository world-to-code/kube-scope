import { describe, expect, it } from "vitest";
import type { IncidentFinding } from "../api/types";
import { causeChange, commandOf, commitOf, findingText } from "./incidents";
import { formatDated } from "./time";

const START = "2026-12-22T10:30:00Z";
const at = (min: number) => new Date(Date.parse(START) - min * 60_000).toISOString();
const commit = { repo: "acme/deploy", sha: "9c41e7d2b8a0", title: "메모리 한도 4Gi → 2Gi", author: "park", at: at(25), url: "u", pulls: [] };

describe("원인이 된 변경", () => {
  it("시작에 가장 가까운 변경, 같은 때 누가 했는지 아는 근거가 있으면 그것", () => {
    const fs: IncidentFinding[] = [
      { code: "oom", level: "cause", at: at(0), data: {} },
      { code: "deploy", level: "likely", at: at(25), data: { revision: "9c41e7d", commit } },
      { code: "spec", level: "likely", at: at(3), data: { tools: ["kubescope"] } },
      { code: "kubescope", level: "likely", at: at(3.5), data: { actor: "김운영", login: "kim", action: "resource.patch" } },
      { code: "manual", level: "context", at: at(1), data: { manager: "kubectl-patch" } },
    ];
    expect(causeChange(fs)?.code).toBe("kubescope");
    expect(causeChange(fs.slice(0, 2))?.code).toBe("deploy");
    expect(causeChange(fs.slice(0, 1))).toBeNull();
  });
  it("커밋 제목과 작성자를 문장에, 경로를 바꾼 커밋이 있으면 그것", () => {
    const f: IncidentFinding = { code: "deploy", level: "likely", at: at(25), data: { revision: "9c41e7d", commit, username: "lee" } };
    expect(findingText(f, START).title).toBe('시작 25분 전: Argo CD 가 커밋 9c41e7d "메모리 한도 4Gi → 2Gi" (park) 배포 · lee 가 수동 동기화');
    expect(commitOf({ ...f, data: { ...f.data, change: { ...commit, sha: "aaaa111", title: "경로" } } })?.sha).toBe("aaaa111");
    expect(commitOf({ ...f, data: { revision: "x" } })).toBeNull();
  });
  it("KubeScope 에서 바꾼 사람과 한 일", () => {
    const f: IncidentFinding = { code: "kubescope", level: "likely", at: at(3), data: { actor: "김운영", login: "kim", action: "configmap.value.edit", key: "DB_HOST", target: "shop/ledger" } };
    expect(findingText(f, START).title).toBe("시작 3분 전: 김운영(kim) 이 KubeScope 에서 ConfigMap 값 수정 (DB_HOST)");
  });
  it("manager 를 명령 이름으로", () => {
    expect(commandOf("kubectl-patch")).toBe("kubectl patch");
    expect(commandOf("kubectl-client-side-apply")).toBe("kubectl apply");
    expect(commandOf("helm")).toBe("helm");
  });
  it("오늘이어도 날짜를 붙이고, 해가 다르면 연도까지", () => {
    const ms = new Date(2026, 11, 22, 19, 18, 4).getTime();
    expect(formatDated(ms, ms)).toBe("12-22 19:18:04");
    expect(formatDated(ms, new Date(2027, 0, 2).getTime())).toBe("2026-12-22 19:18:04");
  });
});

describe("API 서버 감사 로그", () => {
  it("사람, 그룹(system: 제외), 명령, 바꾼 칸", () => {
    const f: IncidentFinding = { code: "k8saudit", level: "likely", at: at(6), data: { user: "lee", groups: ["sre", "system:authenticated"], command: "kubectl set", resource: "deployments", name: "web", sourceIP: "10.0.0.5", changes: ["a.image=web:2"] } };
    const t = findingText(f, START);
    expect(t.title).toBe("시작 6분 전: lee (그룹 sre) 이 kubectl set 로 deployments/web 변경");
    expect(t.detail).toContain("바꾼 칸: a.image=web:2");
    expect(causeChange([{ code: "spec", level: "likely", at: at(5.5), data: {} }, f])?.code).toBe("k8saudit");
  });
});
