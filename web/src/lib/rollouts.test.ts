import { describe, expect, it } from "vitest";
import type { Incident, Rollout } from "../api/types";
import { changeParts, changesText, resultOf, timeOfId } from "./rollouts";

const T = Date.parse("2026-12-22T03:00:00Z");
const at = (min: number) => new Date(T + min * 60_000).toISOString();
const ref = (kind: "Deployment" | "ReplicaSet", uid: string) => ({ uid, kind, namespace: "shop", name: uid });
const roll = (rs: string, start: number, end: number | null): Rollout => ({ workload: ref("Deployment", "web"), replicaSet: ref("ReplicaSet", rs), startedAt: at(start), finishedAt: end === null ? null : at(end), pods: 1 });
const trouble = (start: number, uid = "web"): Incident => ({ id: `${uid}@${start}`, root: ref("Deployment", uid), start: at(start), end: at(start + 5), severe: true, reasons: [], restarts: 0, oomKills: 0, members: [], memberCount: 0, warnings: null });

describe("배포의 결과", () => {
  const now = T + 180 * 60_000;
  const [a, b, c] = [roll("a", 0, 31), roll("b", 30, 31), roll("c", 175, null)];
  const all = [c, b, a];
  const of = (r: Rollout, incidents: Incident[] = []) => resultOf(r, all, incidents, now).outcome;
  it("완료, 진행 중, 기록 없음, 끝나기 전에 다음 배포로 바뀜을 가른다", () => {
    expect(all.map((r) => of(r))).toEqual(["running", "done", "replaced"]);
    expect(resultOf(roll("x", 10, null), [], [], now).outcome).toBe("unknown");
  });
  it("장애는 한 시간 안, 다음 배포 전, 같은 워크로드의 것만 잇는다", () => {
    expect(of(a, [trouble(10)])).toBe("trouble");
    expect(of(a, [trouble(40)])).toBe("replaced");
    expect(of(b, [trouble(40)])).toBe("trouble");
    expect(of(b, [trouble(95), trouble(40, "other")])).toBe("done");
  });
});

describe("바뀐 것", () => {
  it("이미지는 달라진 쪽만: 태그, 태그가 같으면 다이제스트, 저장소가 다르면 이름까지", () => {
    const img = (from: string, to: string) => changeParts({ what: "image", container: "app", from, to });
    expect(img("r.io:5000/a/web:1", "r.io:5000/a/web:2")).toMatchObject({ name: "web", from: "1", to: "2" });
    expect(img("r/web:1@sha256:aaaaaaaaaa", "r/web:1@sha256:bbbbbbbbbb")).toMatchObject({ from: "aaaaaaa", to: "bbbbbbb" });
    expect(img("r/web:1", "r/api:1")).toMatchObject({ name: "", from: "web:1", to: "api:1" });
    expect(img(`r/web:${"a".repeat(40)}`, "r/web:2").from).toBe("aaaaaaa");
  });
  it("한 줄로 줄이고, 모르면 비운다", () => {
    expect(changesText([{ what: "limits.memory", container: "app", from: "", to: "2Gi" }, { what: "image", from: "a:1", to: "a:2" }])).toBe("메모리 한도 app 없음 → 2Gi 외 1개");
    expect(changesText(null)).toBe("");
  });
});

it("번호에서 시각을 읽는다", () => {
  expect(timeOfId(`uid@${at(0)}`)).toBe(T);
  expect(timeOfId("uid")).toBeNull();
});
