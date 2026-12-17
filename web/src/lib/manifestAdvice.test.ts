import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { adviseManifest, usageStat } from "./manifestAdvice";
import type { UsageResponse } from "../api/types";

const MI = 1024 * 1024;
const DEPLOY = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: demo
spec:
  template:
    spec:
      serviceAccountName: web-sa
      containers:
        - name: web
          # 웹 서버
          image: nginx:latest
          ports:
            - containerPort: 8080
          envFrom:
            - configMapRef: { name: web-config }
            - secretRef: { name: maybe, optional: true }
          resources:
            requests: { cpu: "2", memory: 64Mi }
            limits: { memory: 512Mi }
`;
const SAFE = `apiVersion: v1
kind: Pod
metadata: { name: ok, namespace: demo }
spec:
  securityContext: { runAsNonRoot: true }
  containers:
    - name: app
      image: ghcr.io/a/app:1.2.3
      securityContext:
        allowPrivilegeEscalation: false
        capabilities: { drop: [ALL] }
`;

const usage = { cpuMilli: 120, memoryBytes: 180 * MI, hours: 168, pods: 2 };
const exists = async (_ns: string, resource: string) => resource !== "configmaps";

describe("값 추천", () => {
  it("지킬 것을 지킨 Pod 에는 추천이 없다", async () => {
    expect(await adviseManifest(SAFE, { exists })).toEqual([]);
  });

  it("이미지·준비 확인·보안·요청량·없는 참조를 찾고, 그 자리를 알려 준다", async () => {
    const got = await adviseManifest(DEPLOY, { exists, usage });
    const ids = got.map((a) => a.id);
    expect(ids).toEqual(["web/image", "web/probe", "web/escalation", "web/capabilities", "web/root", "web/cpu", "web/memory", "ref/configmaps/web-config"]);
    const byId = Object.fromEntries(got.map((a) => [a.id, a]));
    expect(byId["web/image"]?.title).toBe("이미지가 latest 태그");
    expect(DEPLOY.slice(byId["web/image"]?.at)).toMatch(/^nginx:latest/);
    expect(byId["web/cpu"]?.title).toBe("CPU 요청이 실제 사용보다 많이 큼");
    expect(byId["web/cpu"]?.detail).toContain("지난 7일 Pod 2개의 사용량 p95 는 120m 입니다 (지금 요청 2)");
    expect(byId["web/memory"]?.title).toBe("메모리 요청이 실제 사용보다 작음");
    expect(byId["web/memory"]?.fix?.label).toBe("224Mi 로");
    expect(byId["ref/configmaps/web-config"]?.title).toBe("envFrom ConfigMap `web-config` 를 찾지 못함");
    expect(DEPLOY.slice(byId["ref/configmaps/web-config"]?.at)).toMatch(/^web-config/);
  });

  it("넣기는 그 자리만 바꾸고 주석과 다른 값은 둔다", async () => {
    const got = await adviseManifest(DEPLOY, { exists, usage });
    let text = DEPLOY;
    for (const id of ["web/probe", "web/escalation", "web/capabilities", "web/cpu"]) {
      const fix = got.find((a) => a.id === id)?.fix;
      if (!fix) throw new Error(id);
      text = fix.apply(text);
    }
    expect(text).toContain("# 웹 서버");
    const c = parse(text).spec.template.spec.containers[0];
    expect(c.readinessProbe).toEqual({ tcpSocket: { port: 8080 }, periodSeconds: 10 });
    expect(c.securityContext).toEqual({ allowPrivilegeEscalation: false, capabilities: { drop: ["ALL"] } });
    expect(c.resources).toEqual({ requests: { cpu: "150m", memory: "64Mi" }, limits: { memory: "512Mi" } });
    // 고친 곳은 다시 추천하지 않는다
    const again = (await adviseManifest(text, { exists, usage })).map((a) => a.id);
    expect(again).not.toContain("web/probe");
    expect(again).not.toContain("web/cpu");
  });

  it("요청은 제한을 넘겨 권하지 않는다. 컨테이너가 여럿이면 요청량은 권하지 않는다", async () => {
    const tight = DEPLOY.replace("limits: { memory: 512Mi }", "limits: { memory: 192Mi }");
    const mem = (await adviseManifest(tight, { usage })).find((a) => a.id === "web/memory");
    expect(mem?.fix?.label).toBe("192Mi 로");
    expect(mem?.detail).toContain("(제한에 맞춤)");
    // 요청이 이미 제한만큼이면 더 권할 것이 없다 (넣어도 그대로라 추천이 남는 일을 막는다)
    const capped = tight.replace(/memory: 64Mi/, "memory: 192Mi");
    expect(capped).not.toBe(tight);
    expect((await adviseManifest(capped, { usage })).some((a) => a.id === "web/memory")).toBe(false);
    const two = DEPLOY.replace("      containers:\n", "      containers:\n        - name: side\n          image: busybox:1.36\n");
    expect((await adviseManifest(two, { usage })).some((a) => a.group === "usage")).toBe(false);
  });

  it("Job 에는 준비 확인을 권하지 않고, 이름을 못 찾으면(권한 등) 없다고 하지 않는다", async () => {
    const job = DEPLOY.replace("kind: Deployment", "kind: Job");
    const ids = (await adviseManifest(job, { exists: async () => Promise.reject(new Error("403")) })).map((a) => a.id);
    expect(ids).not.toContain("web/probe");
    expect(ids.some((i) => i.startsWith("ref/"))).toBe(false);
    // 모름(null)도 없다고 하지 않는다
    expect((await adviseManifest(DEPLOY, { exists: async () => null })).some((a) => a.group === "reference")).toBe(false);
  });

  it("비어 있는 자리에도 넣고, 특권 컨테이너에는 권한 줄이기를 권하지 않는다", async () => {
    const empty = DEPLOY.replace(/resources:[^\n]*\n(\s+(requests|limits):[^\n]*\n)*/, "resources:\n");
    expect(empty).toContain("resources:\n");
    const cpu = (await adviseManifest(empty, { usage })).find((a) => a.id === "web/cpu");
    if (!cpu?.fix) throw new Error("cpu");
    expect(parse(cpu.fix.apply(empty)).spec.template.spec.containers[0].resources).toEqual({ requests: { cpu: "150m" } });
    const priv = DEPLOY.replace("image: nginx:latest", "image: nginx:latest\n          securityContext: { privileged: true }");
    expect((await adviseManifest(priv, {})).filter((a) => a.group === "security")).toEqual([]);
  });

  it("사용량은 하루가 넘어야 요약한다", () => {
    const res = (hours: number): UsageResponse => ({
      from: "", to: "", stepSeconds: 600, truncated: false,
      items: [{ uid: "p", namespace: "demo", name: "p", deleted: false, points: Array.from({ length: 20 }, (_, i) => [Math.round((i * hours * 3600) / 19), (i + 1) * 10_000, (i + 1) * MI] as [number, number, number]) }],
    });
    expect(usageStat(res(23))).toBeNull();
    const s = usageStat(res(48));
    expect(s?.cpuMilli).toBe(200);
    expect(s?.memoryBytes).toBe(20 * MI);
    expect(s?.pods).toBe(1);
  });
});
