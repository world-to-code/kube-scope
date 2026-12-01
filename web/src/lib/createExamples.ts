import type { CREATE_KINDS } from "./changeKinds";

export type CreateKind = (typeof CREATE_KINDS)[number];

const API: Record<CreateKind, string> = {
  Deployment: "apps/v1", StatefulSet: "apps/v1", DaemonSet: "apps/v1", Job: "batch/v1", CronJob: "batch/v1",
  Pod: "v1", Service: "v1", NetworkPolicy: "networking.k8s.io/v1", PodDisruptionBudget: "policy/v1",
};

const pad = (n: number, text: string) => text.replace(/^(?=.)/gm, " ".repeat(n));

// 엄격한 Pod 보안 기준(restricted)에서도 만들 수 있게 적는다. 이미지만 바꾸면 된다.
const POD = `securityContext:
  runAsNonRoot: true
  runAsUser: 10001
  seccompProfile:
    type: RuntimeDefault
containers:
  - name: app
    image: registry.example.com/my-app:1.0.0
    resources:
      requests:
        cpu: 50m
        memory: 64Mi
      limits:
        memory: 128Mi
    securityContext:
      allowPrivilegeEscalation: false
      capabilities:
        drop: [ALL]
`;
const SELECTOR = "selector:\n  matchLabels:\n    app: my-app\n";
const TEMPLATE = `template:\n  metadata:\n    labels:\n      app: my-app\n  spec:\n${pad(4, POD)}`;
const ONCE = `template:\n  spec:\n    restartPolicy: Never\n${pad(4, POD)}`;

const SPEC: Record<CreateKind, string> = {
  Deployment: `replicas: 1\n${SELECTOR}${TEMPLATE}`,
  StatefulSet: `serviceName: my-app\nreplicas: 1\n${SELECTOR}${TEMPLATE}`,
  DaemonSet: `${SELECTOR}${TEMPLATE}`,
  Job: `backoffLimit: 2\nttlSecondsAfterFinished: 3600\n${ONCE}`,
  CronJob: `schedule: "0 3 * * *"\nconcurrencyPolicy: Forbid\njobTemplate:\n  spec:\n    backoffLimit: 2\n${pad(4, ONCE)}`,
  Pod: POD,
  Service: "type: ClusterIP\nselector:\n  app: my-app\nports:\n  - name: http\n    port: 80\n    targetPort: 8080\n",
  NetworkPolicy: "podSelector:\n  matchLabels:\n    app: my-app\npolicyTypes: [Ingress]\ningress:\n  - from:\n      - podSelector: {}\n",
  PodDisruptionBudget: "maxUnavailable: 1\nselector:\n  matchLabels:\n    app: my-app\n",
};

/** 만들 때 시작하는 예시. 네임스페이스를 고르지 않았으면 비워 둔다 (그대로는 만들 수 없다). */
export function createExample(kind: CreateKind, namespace: string): string {
  return `apiVersion: ${API[kind]}\nkind: ${kind}\nmetadata:\n  name: my-app\n  namespace: ${namespace || '""'}\n  labels:\n    app: my-app\nspec:\n${pad(2, SPEC[kind])}`;
}
