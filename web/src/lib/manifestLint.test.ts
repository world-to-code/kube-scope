import { describe, expect, it } from "vitest";
import { lintManifest } from "./manifestLint";
import type { SchemaField } from "./manifestComplete";

// apps/v1 Deployment 를 줄인 스키마 (backend GET /live/schema 의 모양)
const DEPLOY: SchemaField = {
  t: "o",
  f: {
    apiVersion: { t: "s" },
    kind: { t: "s" },
    metadata: { t: "o", f: { name: { t: "s" }, labels: { t: "o", u: true } } },
    spec: {
      t: "o",
      r: ["selector", "template"],
      f: {
        replicas: { t: "n" },
        paused: { t: "b", v: ["true", "false"] },
        selector: { t: "o", f: { matchLabels: { t: "o", u: true } } },
        strategy: { t: "o", f: { type: { t: "s", v: ["Recreate", "RollingUpdate"] }, rollingUpdate: { t: "o", f: { maxSurge: { t: "s" } } } } },
        template: {
          t: "o",
          f: {
            spec: {
              t: "o",
              f: {
                containers: { t: "a", r: ["name"], f: { name: { t: "s" }, image: { t: "s" }, imagePullPolicy: { t: "s", v: ["Always", "IfNotPresent", "Never"] }, args: { t: "l" }, resources: { t: "o", f: { limits: { t: "o", u: true } } } } },
                volumes: { t: "a", f: { name: { t: "s" }, emptyDir: { t: "o", f: { sizeLimit: { t: "o" } } } } },
              },
            },
          },
        },
        extra: { t: "o", u: true, f: { known: { t: "n" } } },
      },
    },
  },
};
const schema = async (apiVersion: string, kind: string) => (apiVersion === "apps/v1" && kind === "Deployment" ? DEPLOY : null);
const at = (text: string, word: string, nth = 0) => {
  let i = -1;
  for (let k = 0; k <= nth; k++) i = text.indexOf(word, i + 1);
  return i;
};

const GOOD = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  labels: { app: web, anything: goes }
spec:
  replicas: 2
  selector:
    matchLabels: { app: web }
  strategy:
    rollingUpdate: { maxSurge: 25% }
  template:
    spec:
      containers:
        - name: web
          image: nginx
          imagePullPolicy: IfNotPresent
          args: ["-v", 3]
          resources: { limits: { memory: 2Gi, cpu: 1 } }
      volumes:
        - name: tmp
          emptyDir: { sizeLimit: 1Gi }
status:
  replicas: 2
`;

describe("리소스 YAML 검사", () => {
  it("스키마에 맞으면 아무것도 없다: map, int-or-string, 수량, status 는 보지 않는다", async () => {
    expect(await lintManifest(GOOD, schema)).toEqual([]);
  });

  it("없는 칸에 밑줄과 가까운 이름, 틀린 형식과 값", async () => {
    const text = GOOD.replace("imagePullPolicy: IfNotPresent", "imagePullPolice: Allways")
      .replace("replicas: 2\n  selector", 'replicas: "2"\n  paused: yes\n  selector')
      .replace("name: web\n          image", "name: web\n          image: [a]\n          x");
    const got = await lintManifest(text, schema);
    const msg = (w: string) => got.find((g) => text.slice(g.from, g.to).startsWith(w))?.message;
    expect(msg("imagePullPolice")).toBe("`imagePullPolice` 는 이 자리에 없는 칸입니다. 혹시 `imagePullPolicy`?");
    expect(msg('"2"')).toBe("숫자가 와야 합니다 (따옴표 없이)");
    expect(msg("yes")).toBe("true 나 false 가 와야 합니다 (따옴표 없이)");
    expect(msg("[a]")).toBe("값 하나(글자)가 와야 합니다");
    const key = got.find((g) => g.message.startsWith("`imagePullPolice`"));
    expect(key && text.slice(key.from, key.to)).toBe("imagePullPolice");
  });

  it("쓸 수 없는 값은 쓸 수 있는 값을 알려 준다", async () => {
    const text = GOOD.replace("rollingUpdate: { maxSurge: 25% }", "type: Rolling");
    const [issue] = await lintManifest(text, schema);
    expect(issue?.message).toBe("쓸 수 없는 값입니다. 쓸 수 있는 값: Recreate, RollingUpdate");
    expect(issue?.from).toBe(at(text, "Rolling"));
  });

  it("빠진 필수 칸은 그 위 키에 알림으로, 목록 항목은 첫 키에", async () => {
    const text = GOOD.replace("  selector:\n    matchLabels: { app: web }\n", "").replace("- name: web\n          image: nginx", "- image: nginx");
    const got = await lintManifest(text, schema);
    expect(got).toContainEqual({ from: at(text, "spec"), to: at(text, "spec") + 4, severity: "info", message: "꼭 써야 하는 칸이 빠졌습니다: selector" });
    const img = at(text, "image: nginx");
    expect(got).toContainEqual({ from: img, to: img + 5, severity: "info", message: "꼭 써야 하는 칸이 빠졌습니다: name" });
  });

  it("다른 키도 받는 객체는 아는 칸만 본다. 쓰는 중인 빈 값은 넘어간다", async () => {
    const text = GOOD.replace("  replicas: 2\n", "  replicas:\n  extra:\n    whatever: 1\n    known: abc\n");
    const got = await lintManifest(text, schema);
    expect(got.map((g) => g.message)).toEqual(["숫자가 와야 합니다 (따옴표 없이)"]);
  });

  it("문법이 틀리면 그것만, 스키마를 모르면 문법만 본다", async () => {
    const bad = await lintManifest("a: 1\na: 2\n", schema);
    expect(bad[0]?.message).toBe("YAML 문법이 맞지 않습니다: 같은 키를 두 번 썼습니다");
    expect(bad[0]?.severity).toBe("error");
    expect(await lintManifest("apiVersion: v1\nkind: Mystery\nwhat: ever\n", schema)).toEqual([]);
    expect(await lintManifest(GOOD.replace("imagePullPolicy", "typo"), undefined)).toEqual([]);
  });
});
