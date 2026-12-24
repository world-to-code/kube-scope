import { describe, expect, it } from "vitest";
import type { Kind, Resource, Status, Summary } from "../api/types";
import {
  RESOURCE_GROUPS,
  columnsFor,
  createdAtOf,
  filterRows,
  formatAge,
  formatCpu,
  formatMemory,
  groupOfKind,
  isClusterScoped,
  nextSort,
  parseQuantity,
  readyCell,
  sortResources,
  summaryFacts,
  shortImage,
  tableMinWidth,
} from "./resourceTable";

const REF = Date.parse("2026-11-30T12:00:00Z");
const ctx = { refTime: REF };

function res(name: string, kind: Kind, summary?: Summary | null, status: Status = "healthy", reason = ""): Resource {
  return { uid: `${kind}-${name}`, kind, namespace: "shop", name, status, reason, observedAt: "2026-11-30T11:00:00Z", firstSeenAt: "2026-11-30T10:00:00Z", owner: null, ...(summary === undefined ? {} : { summary }) };
}
const cellOf = (r: Resource, id: string) => {
  const c = columnsFor(r.kind).find((x) => x.id === id);
  if (!c) throw new Error(`열 없음: ${id}`);
  return c.cell(r, ctx);
};

describe("수량 변환", () => {
  it("쿠버네티스 수량 표기를 읽는다", () => {
    expect(parseQuantity("8")).toBe(8);
    expect(parseQuantity("500m")).toBe(0.5);
    expect(parseQuantity("1Ki")).toBe(1024);
    expect(parseQuantity("64Gi")).toBe(64 * 2 ** 30);
    expect(parseQuantity("2G")).toBe(2e9);
    expect(parseQuantity("abc")).toBeNull();
    expect(parseQuantity(undefined)).toBeNull();
  });

  it("메모리는 사람이 읽는 단위로, CPU 는 코어 수로", () => {
    expect(formatMemory("29336340Ki")).toBe("28.0Gi");
    expect(formatMemory("64Gi")).toBe("64.0Gi");
    expect(formatMemory("512Mi")).toBe("512.0Mi");
    expect(formatMemory("1536Mi")).toBe("1.5Gi");
    expect(formatMemory(undefined)).toBe("—");
    expect(formatMemory("많음")).toBe("많음"); // 못 읽는 값은 그대로 보여 준다
    expect(formatCpu("8")).toBe("8");
    expect(formatCpu("11800m")).toBe("11.8");
    expect(formatCpu("500m")).toBe("0.5");
    expect(formatCpu(null)).toBe("—");
  });
});

describe("열 표기", () => {
  it("준비 n/m: 모자라면 강조하고, 값이 없으면 —", () => {
    expect(readyCell({ ready: 3, desired: 3 })).toMatchObject({ text: "3/3" });
    expect(readyCell({ ready: 3, desired: 3 }).tone).toBeUndefined();
    expect(readyCell({ ready: 1, desired: 2 })).toMatchObject({ text: "1/2", tone: "warn" });
    expect(readyCell({ ready: 0, desired: 0 }).tone).toBeUndefined();
    expect(readyCell({ ready: 0, desired: 1, phase: "Succeeded" }).tone).toBeUndefined(); // 끝난 Job 의 Pod
    expect(readyCell(null)).toEqual({ text: "—", sort: null });
    expect(readyCell(undefined)).toEqual({ text: "—", sort: null });
    expect(readyCell({ ready: 1 })).toEqual({ text: "—", sort: null });
  });

  it("재시작이 있으면 강조한다", () => {
    expect(cellOf(res("a", "Pod", { restarts: 0 }), "restarts")).toEqual({ text: "0", sort: 0 });
    expect(cellOf(res("a", "Pod", { restarts: 7 }), "restarts")).toMatchObject({ text: "7", tone: "warn" });
    expect(cellOf(res("a", "Pod", {}), "restarts").text).toBe("—");
  });

  it("나이: createdAt 을 쓰고, 없으면(옛 백엔드·옛 관측) firstSeenAt 으로 대신한다", () => {
    const withCreated = res("a", "Pod", { createdAt: "2026-11-27T12:00:00Z" });
    expect(cellOf(withCreated, "age").text).toBe("3일");
    expect(cellOf(withCreated, "age").title).toMatch(/생성$/);
    for (const summary of [undefined, null, {}] as const) {
      const r = res("a", "Pod", summary);
      expect(createdAtOf(r)).toBe(Date.parse("2026-11-30T10:00:00Z"));
      expect(cellOf(r, "age").text).toBe("2시간");
      expect(cellOf(r, "age").title).toMatch(/처음 관측/);
    }
    expect(formatAge(40_000)).toBe("40초");
    expect(formatAge(12 * 60_000)).toBe("12분");
    expect(formatAge(45 * 86_400_000)).toBe("45일");
  });

  it("summary 가 없어도 모든 종류의 모든 열이 값을 낸다 (빈 칸은 —)", () => {
    for (const g of RESOURCE_GROUPS) {
      for (const kind of g.kinds) {
        for (const summary of [undefined, null] as const) {
          const r = res("x", kind, summary);
          for (const c of columnsFor(kind)) expect(typeof c.cell(r, ctx).text).toBe("string");
        }
      }
    }
    expect(cellOf(res("x", "Pod", null), "node").text).toBe("—");
    expect(cellOf(res("x", "Service", undefined), "clusterIP").text).toBe("—");
  });

  it("종류마다 맞는 열을 가진다", () => {
    const labels = (k: Kind) => columnsFor(k).map((c) => c.label);
    expect(labels("Pod")).toEqual(["상태", "이름", "네임스페이스", "준비", "재시작", "CPU", "메모리", "노드", "나이"]);
    expect(labels("Deployment")).toEqual(["상태", "이름", "네임스페이스", "준비", "이미지", "마지막 배포", "나이"]);
    // 새 버전으로 바꾸는 중이면 준비 칸에 진행, 최신·가용은 툴팁
    const dep = (upToDate: number) => cellOf(res("d", "Deployment", { ready: 3, desired: 3, upToDate, available: 3, images: ["ghcr.io/acme/shop/web:a3f9c21", "envoy:1.30"] }), "ready");
    expect([dep(1).text, dep(1).tone, dep(1).title]).toEqual(["3/3 · 1/3 새 버전", "warn", "최신 1 · 가용 3"]);
    expect([dep(3).text, dep(3).tone]).toEqual(["3/3", undefined]);
    expect(cellOf(res("d", "Deployment", { images: ["ghcr.io/acme/shop/web:a3f9c21", "envoy:1.30"] }), "image").text).toBe("shop/web:a3f9c21 외 1");
    expect(shortImage("docker.io/library/nginx@sha256:abcdef0123")).toBe("library/nginx@abcdef0");
    expect(labels("Service")).toEqual(["이름", "네임스페이스", "엔드포인트", "종류", "ClusterIP", "포트", "나이"]);
    // HTTPRoute 가는 곳: Service 와 비율, 없으면 경고
    expect(labels("HTTPRoute")).toEqual(["상태", "이름", "네임스페이스", "호스트", "가는 곳", "Gateway", "나이"]);
    expect(cellOf(res("r", "HTTPRoute", { backends: ["web:80 90%", "web-canary:80 10%"] }), "backends").text).toBe("web:80 90%, web-canary:80 10%");
    expect([cellOf(res("r", "HTTPRoute", { hosts: ["a"] }), "backends").text, cellOf(res("r", "HTTPRoute", { hosts: ["a"] }), "backends").tone]).toEqual(["Service 없음", "warn"]);
    expect(cellOf(res("r", "HTTPRoute", undefined), "backends").text).toBe("—");
    expect(labels("HorizontalPodAutoscaler")).toEqual(["상태", "이름", "네임스페이스", "대상", "개수 (최소~최대)", "목표"]);
    const ep = (ready: number, desired: number) => cellOf(res("s", "Service", { ready, desired }), "endpoints");
    expect([ep(0, 0).text, ep(0, 0).tone]).toEqual(["0 · 맞는 Pod 없음", "error"]);
    expect([ep(0, 2).tone, ep(1, 2).tone, ep(2, 2).tone]).toEqual(["error", "warn", undefined]);
    expect(cellOf(res("s", "Service", { type: "ClusterIP" }), "endpoints").text).toBe("—");
    const hpa = (ready: number) => cellOf(res("h", "HorizontalPodAutoscaler", { ready, min: 1, max: 5 }), "scale");
    expect([hpa(3).text, hpa(3).meter, hpa(3).tone]).toEqual(["3 · 1~5", 0.5, undefined]);
    expect([hpa(5).text, hpa(5).tone]).toEqual(["5 · 1~5 · 최대", "warn"]);
    expect(labels("PersistentVolumeClaim")).toEqual(["상태", "이름", "네임스페이스", "사용", "쓰는 Pod", "볼륨", "StorageClass", "나이"]);
    const pvc = res("p", "PersistentVolumeClaim", { pods: 0 });
    pvc.namespace = "db";
    expect([cellOf(pvc, "pods").text, cellOf(pvc, "pods").tone]).toEqual(["없음", "warn"]);
    const used = columnsFor("PersistentVolumeClaim").find((c) => c.id === "used")?.cell(pvc, { refTime: 0, volumeUsage: new Map([["db/p", { usedBytes: 9 * 2 ** 30, capacityBytes: 10 * 2 ** 30 }]]) });
    expect([used?.text, used?.tone]).toEqual(["9.0Gi / 10.0Gi · 90%", "warn"]);
    expect(labels("PersistentVolume")).toEqual(["상태", "이름", "단계", "클레임", "StorageClass", "나이"]);
    expect(labels("Node")).toEqual(["상태", "이름", "CPU 사용 (코어)", "메모리 사용", "CPU (코어)", "메모리", "나이"]);
    const node = res("n", "Node", { cpu: "8", memory: "8Gi" });
    const ctx = { refTime: 0, nodeUsage: new Map([["n", { cpuMilli: 2000, memoryBytes: 7 * 1024 ** 3 }]]) };
    const cols = columnsFor("Node");
    const cpu = cols.find((c) => c.id === "cpuUsage")?.cell(node, ctx);
    const mem = cols.find((c) => c.id === "memoryUsage")?.cell(node, ctx);
    expect(cpu).toMatchObject({ text: "2.00 / 8.00 · 25%", meter: 0.25 });
    expect(cpu?.tone).toBeUndefined();
    expect(mem).toMatchObject({ text: "7.0Gi / 8.0Gi · 88%", tone: "warn" });
    expect(cols.find((c) => c.id === "cpuUsage")?.cell(node, { refTime: 0 }).sort).toBeNull();
    expect(labels("ConfigMap")).toEqual(["이름", "네임스페이스", "키 수", "나이"]);
    expect(cellOf(res("n", "Node", { cpu: "8", memory: "29336340Ki" }), "memory").text).toBe("28.0Gi");
    expect(cellOf(res("j", "Job", { succeeded: 0, failed: 3 }), "result")).toMatchObject({ text: "0/3", tone: "warn" });
    expect(cellOf(res("j", "Job", { succeeded: 1, failed: 0, completedAt: "2026-11-30T11:48:00Z" }), "completedAt").text).toBe("12분 전");
    expect(tableMinWidth(columnsFor("Pod"))).toBeGreaterThan(900);
  });

  it("묶음: 종류가 속한 메뉴와 클러스터 범위 여부", () => {
    expect(RESOURCE_GROUPS.map((g) => g.label)).toEqual(["워크로드", "네트워크", "구성", "저장소", "애드온", "클러스터"]);
    expect(groupOfKind("Pod")?.key).toBe("workloads");
    expect(groupOfKind("PersistentVolume")?.key).toBe("storage");
    expect(groupOfKind("Endpoints")).toBeNull();
    expect(isClusterScoped("Node")).toBe(true);
    expect(isClusterScoped("PersistentVolumeClaim")).toBe(false);
  });

  it("상세 패널의 요약은 표와 같은 표기를 쓰고, 없는 값은 뺀다", () => {
    const facts = summaryFacts(res("a", "Pod", { ready: 1, desired: 2, restarts: 4, node: "worker-1", phase: "Running" }), ctx);
    expect(facts.map((f) => `${f.label}=${f.value}`)).toEqual(["단계=Running", "준비=1/2", "재시작=4", "노드=worker-1"]);
    expect(facts.find((f) => f.label === "준비")?.tone).toBe("warn");
    expect(summaryFacts(res("a", "Pod", null), ctx)).toEqual([]);
  });
});

describe("정렬과 거르기", () => {
  const rows = [
    res("zeta", "Pod", { restarts: 0, ready: 1, desired: 1, createdAt: "2026-11-29T12:00:00Z" }),
    res("alpha", "Pod", { restarts: 12, ready: 0, desired: 1, createdAt: "2026-11-30T11:30:00Z" }, "error", "CrashLoopBackOff"),
    res("mid-10", "Pod", { restarts: 2, ready: 1, desired: 2 }, "degraded", "ContainersNotReady"),
    res("mid-9", "Pod", null),
    res("beta", "Pod", { restarts: 0, ready: 2, desired: 2 }, "pending", "Unschedulable"),
  ];
  const names = (sort: string, dir: "asc" | "desc" = "asc") => sortResources(rows, columnsFor("Pod"), sort, dir, ctx).map((r) => r.name);

  it("기본: 문제 먼저(오류 → 저하 → 대기), 그다음 이름 (숫자는 숫자로)", () => {
    expect(names("")).toEqual(["alpha", "mid-10", "beta", "mid-9", "zeta"]);
    expect(names("모르는열")).toEqual(names(""));
  });

  it("열로 정렬: 값이 없는 행은 방향과 상관없이 맨 아래", () => {
    expect(names("restarts", "desc")).toEqual(["alpha", "mid-10", "beta", "zeta", "mid-9"]);
    expect(names("restarts", "asc")).toEqual(["beta", "zeta", "mid-10", "alpha", "mid-9"]);
    expect(names("name", "desc")).toEqual(["zeta", "mid-10", "mid-9", "beta", "alpha"]);
    expect(names("ready", "asc").slice(0, 2)).toEqual(["alpha", "mid-10"]); // 덜 준비된 것부터
    expect(names("age", "asc")[0]).toBe("alpha"); // 가장 어린 것부터
    expect(names("status", "asc")[0]).toBe("alpha");
  });

  it("머리글을 누를 때마다 오름 → 내림 → 기본", () => {
    expect(nextSort({ sort: "", dir: "asc" }, "name")).toEqual({ sort: "name", dir: "asc" });
    expect(nextSort({ sort: "name", dir: "asc" }, "name")).toEqual({ sort: "name", dir: "desc" });
    expect(nextSort({ sort: "name", dir: "desc" }, "name")).toEqual({ sort: "", dir: "asc" });
    expect(nextSort({ sort: "name", dir: "desc" }, "age")).toEqual({ sort: "age", dir: "asc" });
  });

  it("이름 검색과 상태 필터", () => {
    expect(filterRows(rows, "MID", []).map((r) => r.name)).toEqual(["mid-10", "mid-9"]);
    expect(filterRows(rows, "", ["error", "pending"]).map((r) => r.name)).toEqual(["alpha", "beta"]);
    expect(filterRows(rows, "", [])).toHaveLength(5);
  });
});

describe("표가 모르는 종류", () => {
  it("모르는 사용자 리소스가 와도 깨지지 않고 공통 열만 쓴다", () => {
    const r = { uid: "a", kind: "Widget" as Kind, namespace: "shop", name: "web", status: "healthy", reason: "", observedAt: "2026-12-03T00:00:00Z", firstSeenAt: "2026-12-01T00:00:00Z", owner: null } as Resource;
    expect(columnsFor(r.kind).map((c) => c.id)).toEqual(["status", "name", "namespace", "age"]);
    expect(summaryFacts(r, { refTime: Date.parse("2026-12-03T00:00:00Z") })).toEqual([]);
  });
});
