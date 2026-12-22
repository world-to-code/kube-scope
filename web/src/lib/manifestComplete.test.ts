import { describe, expect, it } from "vitest";
import type { ManifestFacts } from "../api/types";
import type { CompleteResult } from "./policyComplete";
import { pathAt, suggestManifest, type ManifestHints, type SchemaField } from "./manifestComplete";

const asked: string[] = [];
const hints: ManifestHints = {
  namespaces: ["demo", "shop"],
  names: async (ns, resource, prefix) => [`${ns}-${resource}-a`, `${ns}-${resource}-b`].filter((n) => n.includes(prefix)),
  facts: async (ns): Promise<ManifestFacts> => {
    asked.push(ns);
    return {
      nodeLabels: { "kubernetes.io/hostname": ["n1", "n2"], disk: ["ssd", "hdd"] },
      taints: [{ key: "gpu", value: "yes", effect: "NoSchedule" }, { key: "node-role.kubernetes.io/control-plane", effect: "NoSchedule" }],
      podLabels: ns === "demo" ? { app: ["web", "api"], tier: ["front"] } : ns === "shop" ? { app: ["cart"] } : ns === "*" ? { app: ["web", "api", "cart"], tier: ["front"] } : {},
      namespaceLabels: { "kubernetes.io/metadata.name": ["demo", "shop"], team: ["store"] },
      images: ["ghcr.io/me/web:1.2", "ghcr.io/me/web:1.3", "nginx:1.27"],
    };
  },
};

/** | 가 커서 자리다 */
async function at(doc: string): Promise<CompleteResult | null> {
  const pos = doc.indexOf("|");
  return await suggestManifest(doc.replace("|", ""), pos, hints);
}
const labels = (r: CompleteResult | null) => r?.options.map((o) => o.label) ?? [];

const deploy = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: demo
spec:
  template:
    spec:
      containers:
        - name: app
          image: nginx
`;

describe("pathAt", () => {
  it("들여쓰기와 목록 항목으로 경로를 짐작한다", () => {
    const lines = deploy.split("\n");
    expect(pathAt(lines, 10, 10)).toEqual(["spec", "template", "spec", "containers", "[]"]);
    expect(pathAt(lines, 4, 2)).toEqual(["metadata"]);
    // 목록을 부모 키와 같은 들여쓰기에 쓴 경우
    expect(pathAt(["spec:", "  containers:", "  - name: a", "    image: b"], 3, 4)).toEqual(["spec", "containers", "[]"]);
  });
});

describe("suggestManifest", () => {
  it("맨 위에서는 apiVersion, kind, metadata, spec 중 아직 쓰지 않은 것", async () => {
    expect(labels(await at("apiVersion: v1\nkind: Pod\n|"))).toEqual(["metadata", "spec"]);
  });

  it("컨테이너 안의 키를 추천하고, 이미 쓴 것은 빼며, 객체는 줄을 바꿔 넣는다", async () => {
    const r = await at(deploy + "          res|");
    expect(labels(r)).toEqual(["resources"]);
    expect(r?.options[0]?.apply).toBe("resources:\n            ");
    const all = labels(await at(deploy + "          |"));
    expect(all).toContain("ports");
    expect(all).not.toContain("image");
    expect(all).not.toContain("name");
  });

  it("목록은 '- ' 까지 넣고, 새 항목의 첫 키도 추천한다", async () => {
    const r = await at(deploy + "          por|");
    expect(r?.options[0]?.apply).toBe("ports:\n            - ");
    expect(labels(await at(deploy + "          ports:\n            - cont|"))).toEqual(["containerPort"]);
  });

  it("정해진 값을 추천한다", async () => {
    expect(labels(await at(deploy + "          imagePullPolicy: |"))).toEqual(["IfNotPresent", "Always", "Never"]);
    expect(labels(await at("kind: Service\nspec:\n  type: N|"))).toEqual(["NodePort"]);
    expect(labels(await at(deploy + "          securityContext:\n            capabilities:\n              drop:\n                - |"))).toEqual(["ALL"]);
    expect(labels(await at("kind: CronJob\nspec:\n  concurrencyPolicy: |"))).toEqual(["Allow", "Forbid", "Replace"]);
  });

  it("Job 의 Pod 는 다시 시작 방식이 OnFailure 와 Never 뿐이다", async () => {
    expect(labels(await at("kind: Job\nspec:\n  template:\n    spec:\n      restartPolicy: |"))).toEqual(["OnFailure", "Never"]);
  });

  it("네임스페이스와, 쓰는 네임스페이스에 있는 ConfigMap 이름", async () => {
    expect(labels(await at("kind: Pod\nmetadata:\n  namespace: |"))).toEqual(["demo", "shop"]);
    const env = deploy + "          envFrom:\n            - configMapRef:\n                name: |";
    expect(labels(await at(env))).toEqual(["demo-configmaps-a", "demo-configmaps-b"]);
  });

  it("Secret 이름은 그 네임스페이스에서, 우선순위·런타임 클래스는 클러스터에서 찾는다", async () => {
    const secret = deploy + "          env:\n            - name: TOKEN\n              valueFrom:\n                secretKeyRef:\n                  name: |";
    expect(labels(await at(secret))).toEqual(["demo-secrets-a", "demo-secrets-b"]);
    const pull = deploy + "      imagePullSecrets:\n        - name: |";
    expect(labels(await at(pull))).toEqual(["demo-secrets-a", "demo-secrets-b"]);
    const prio = await at(deploy + "      priorityClassName: |");
    expect(labels(prio)).toEqual(["-priorityclasses-a", "-priorityclasses-b"]);
    expect(prio?.options[0]?.detail).toBe("클러스터에 있는 것");
    expect(labels(await at(deploy + "      runtimeClassName: |"))).toEqual(["-runtimeclasses-a", "-runtimeclasses-b"]);
  });

  it("apiVersion 은 종류에 맞는 것", async () => {
    expect(labels(await at("kind: CronJob\napiVersion: |"))).toEqual(["batch/v1"]);
  });

  it("모르는 자리에서는 추천하지 않는다", async () => {
    expect(await at("kind: Deployment\nspec:\n  template:\n    metadata:\n      labels:\n        |")).toBeNull();
    expect(await at("kind: Deployment\nspec:\n  nothing:\n    |")).toBeNull();
  });

  it("NetworkPolicy 의 namespaceSelector 에서 네임스페이스 이름 라벨과 네임스페이스", async () => {
    const np = "kind: NetworkPolicy\nspec:\n  ingress:\n    - from:\n        - namespaceSelector:\n            matchLabels:\n";
    const key = await at(np + "              kub|");
    expect(labels(key)).toEqual(["kubernetes.io/metadata.name"]);
    expect(key?.options[0]?.apply).toBe("kubernetes.io/metadata.name: ");
    expect(labels(await at(np + "              kubernetes.io/metadata.name: |"))).toEqual(["demo", "shop"]);
    expect(labels(await at(np + "              kubernetes.io/metadata.name: sh|"))).toEqual(["shop"]);
  });
});

describe("suggestManifest (있는 리소스 고치기)", () => {
  const edit: ManifestHints = { ...hints, edit: true, namespace: "shop" };
  const atEdit = async (doc: string) => await suggestManifest(doc.replace("|", ""), doc.indexOf("|"), edit);

  it("바꿀 수 없는 맨 위 키와 metadata 의 이름·네임스페이스는 추천하지 않는다", async () => {
    expect(await atEdit("apiVersion: v1\nkind: Pod\n|")).toBeNull();
    expect(await atEdit("kind: Deployment\nmetadata:\n  namespace: |")).toBeNull();
    expect(labels(await atEdit("kind: Deployment\nmetadata:\n  name: web\n  |"))).toEqual(["labels", "annotations"]);
  });

  it("이름은 고치는 리소스의 네임스페이스에서 찾는다", async () => {
    const env = deploy + "          envFrom:\n            - configMapRef:\n                name: |";
    expect(labels(await atEdit(env))).toEqual(["shop-configmaps-a", "shop-configmaps-b"]);
  });

  it("spec 안은 만들 때와 같다", async () => {
    expect(labels(await atEdit(deploy + "          imagePullPolicy: |"))).toEqual(["IfNotPresent", "Always", "Never"]);
  });
});

describe("지금 클러스터의 값", () => {
  const pod = deploy + "      nodeSelector:\n";
  it("nodeSelector 는 노드 라벨의 키와 그 키의 값", async () => {
    expect(labels(await at(pod + "        |"))).toEqual(["kubernetes.io/hostname", "disk"]);
    expect(labels(await at(pod + "        disk: ssd\n        d|"))).toEqual([]);
    expect(labels(await at(pod + "        disk: |"))).toEqual(["ssd", "hdd"]);
    expect((await at(pod + "        kubernetes.io/hostname: |"))?.options[0]?.detail).toBe("노드에 있는 값");
  });

  it("셀렉터는 그 네임스페이스 Pod 의 라벨", async () => {
    expect(labels(await at(deploy.replace("spec:\n  template:", "spec:\n  selector:\n    matchLabels:\n      |\n  template:")))).toEqual(["app", "tier"]);
    expect(labels(await at("kind: Service\nmetadata:\n  namespace: demo\nspec:\n  selector:\n    app: a|"))).toEqual(["api"]);
    expect(labels(await at("kind: Deployment\nmetadata:\n  namespace: demo\nspec:\n  selector:\n    matchExpressions:\n      - key: t|"))).toEqual(["tier"]);
    // 네임스페이스를 모르면 Pod 라벨은 묻지 않는다
    asked.length = 0;
    expect(await at("kind: Service\nspec:\n  selector:\n    |")).toBeNull();
    expect(asked).toEqual([]);
  });

  it("namespaceSelector 는 네임스페이스 라벨, 이름 라벨이 먼저", async () => {
    const np = "kind: NetworkPolicy\nmetadata:\n  namespace: demo\nspec:\n  ingress:\n    - from:\n        - namespaceSelector:\n            matchLabels:\n";
    expect(labels(await at(np + "              |"))).toEqual(["kubernetes.io/metadata.name", "team"]);
    expect(labels(await at(np + "              team: |"))).toEqual(["store"]);
    const ex = "kind: NetworkPolicy\nmetadata:\n  namespace: demo\nspec:\n  egress:\n    - to:\n        - namespaceSelector:\n            matchExpressions:\n              - key: kubernetes.io/metadata.name\n                operator: In\n                values:\n                  - |";
    expect(labels(await at(ex))).toEqual(["demo", "shop"]);
  });

  it("상대의 podSelector 는 같은 항목의 namespaceSelector 가 고른 곳의 Pod 라벨", async () => {
    const head = "kind: NetworkPolicy\nmetadata:\n  namespace: demo\nspec:\n  ingress:\n    - from:\n";
    // 이름으로 고른 네임스페이스
    const named = head + "        - namespaceSelector:\n            matchLabels:\n              kubernetes.io/metadata.name: shop\n          podSelector:\n            matchLabels:\n              app: |";
    const r = await at(named);
    expect(labels(r)).toEqual(["cart"]);
    expect(r?.options[0]?.detail).toBe("shop Pod 에 있는 값");
    // podSelector 가 먼저 와도 같다
    expect(labels(await at(head + "        - podSelector:\n            matchLabels:\n              app: |\n          namespaceSelector:\n            matchLabels:\n              kubernetes.io/metadata.name: shop\n"))).toEqual(["cart"]);
    // 모든 네임스페이스
    expect(labels(await at(head + "        - namespaceSelector: {}\n          podSelector:\n            matchLabels:\n              app: |"))).toEqual(["web", "api", "cart"]);
    // namespaceSelector 가 없으면 정책의 네임스페이스, 다음 항목의 것은 보지 않는다
    expect(labels(await at(head + "        - podSelector:\n            matchLabels:\n              app: |\n        - namespaceSelector:\n            matchLabels:\n              kubernetes.io/metadata.name: shop\n"))).toEqual(["web", "api"]);
    // 조건의 키와 값
    const ex = head + "        - namespaceSelector:\n            matchLabels:\n              kubernetes.io/metadata.name: shop\n          podSelector:\n            matchExpressions:\n              - key: app\n                operator: In\n                values:\n                  - |";
    expect(labels(await at(ex))).toEqual(["cart"]);
  });

  it("toleration 은 노드의 taint 키와 값", async () => {
    const tol = deploy + "      tolerations:\n        - ";
    expect(labels(await at(tol + "key: |"))).toEqual(["gpu", "node-role.kubernetes.io/control-plane"]);
    expect(labels(await at(tol + "key: gpu\n          value: |"))).toEqual(["yes"]);
  });

  it("image 는 돌고 있는 이미지, 같은 저장소의 다른 태그", async () => {
    const r = await at(deploy.replace("image: nginx", "image: ghcr.io/me/web:|"));
    expect(labels(r)).toEqual(["ghcr.io/me/web:1.2", "ghcr.io/me/web:1.3"]);
    expect(r?.options[0]?.apply).toBe("ghcr.io/me/web:1.2");
  });
});


describe("API 서버 스키마", () => {
  const sch: SchemaField = {
    t: "o",
    f: {
      apiVersion: { t: "s" },
      kind: { t: "s" },
      metadata: { t: "o", f: { labels: { t: "o", d: "Map of string keys and values." }, name: { t: "s" } } },
      spec: {
        t: "o",
        r: ["selector", "template"],
        f: {
          replicas: { t: "n", d: "Number of desired pods." },
          paused: { t: "b", d: "Indicates that the deployment is paused." },
          selector: { t: "o", f: { matchLabels: { t: "o" } } },
          template: { t: "o", f: { spec: { t: "o", f: { containers: { t: "a", r: ["name"], f: { name: { t: "s" }, stdin: { t: "b", v: ["true", "false"] } } } } } } },
          strategy: { t: "o", f: { type: { t: "s", v: ["Recreate", "RollingUpdate"] } } },
        },
      },
    },
  };
  const asks: string[] = [];
  const withSchema: ManifestHints = {
    ...hints,
    schema: async (apiVersion, kind) => {
      asks.push(`${apiVersion} ${kind}`);
      return kind === "Deployment" || kind === "HorizontalPodAutoscaler" ? sch : null;
    },
  };
  const on = async (doc: string, h = withSchema) => {
    const pos = doc.indexOf("|");
    return await suggestManifest(doc.replace("|", ""), pos, h);
  };

  it("손으로 쓴 표의 칸이 먼저, 표에 없는 칸은 스키마의 영어 설명으로 뒤에. 필수 칸을 적는다", async () => {
    const r = await on("apiVersion: apps/v1\nkind: Deployment\nspec:\n  |");
    const names = labels(r);
    expect(names).toContain("paused");
    expect(names.indexOf("replicas")).toBeLessThan(names.indexOf("paused"));
    const opt = (n: string) => r?.options.find((o) => o.label === n);
    expect(opt("paused")?.detail).toBe("Indicates that the deployment is paused. · 참/거짓");
    expect(opt("selector")?.detail?.startsWith("필수 · ")).toBe(true);
    expect(opt("replicas")?.detail).not.toContain("Number of desired pods");
    expect(asks).toContain("apps/v1 Deployment");
  });

  it("목록 항목 안에서도 스키마의 칸과 값", async () => {
    expect(labels(await on(deploy + "          st|"))).toEqual(["startupProbe", "stdin"]);
    expect(labels(await on(deploy + "          stdin: |"))).toEqual(["true", "false"]);
  });

  it("손으로 쓴 표에 없는 종류도 스키마로 추천한다", async () => {
    expect(labels(await on("apiVersion: autoscaling/v2\nkind: HorizontalPodAutoscaler\nspec:\n  pau|"))).toEqual(["paused"]);
  });

  it("라벨 칸은 스키마가 아니라 지금 클러스터의 라벨로", async () => {
    expect(labels(await on("apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  namespace: demo\nspec:\n  selector:\n    matchLabels:\n      |"))).toEqual(["app", "tier"]);
  });

  it("스키마를 못 읽으면 손으로 쓴 표만", async () => {
    const failing: ManifestHints = { ...hints, schema: () => Promise.reject(new Error("x")) };
    expect(labels(await on("apiVersion: apps/v1\nkind: Deployment\nspec:\n  pau|", failing))).toEqual([]);
    expect(labels(await on("apiVersion: apps/v1\nkind: Deployment\nspec:\n  repl|", failing))).toEqual(["replicas"]);
  });
});
