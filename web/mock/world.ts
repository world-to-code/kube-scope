// 개발용 목 클러스터. 시드가 고정된 난수로 매번 같은 구조를 만들고,
// 시각만 서버 시작 시각(base)에 상대적으로 놓는다. 프로덕션 번들에는 들어가지 않는다.
import type { ChangeType, EdgeType, Kind, ResourceRef, Severity, Status } from "../src/api/types";

export interface Obs {
  t: number;
  change: ChangeType;
  status: Status;
  reason: string;
  /** 에이전트 시작 시의 현재 상태 스냅샷 (변화 목록에서 뺀다) */
  snapshot: boolean;
}

export interface MockResource {
  ref: ResourceRef;
  ownerUid: string | null;
  obs: Obs[];
  detail: unknown;
  app: string | null;
}

export interface MockEdge {
  source: string;
  target: string;
  type: Exclude<EdgeType, "owns">;
}

export interface MockEvent {
  id: string;
  /** 발생 시각들 (오름차순). 조회 시점까지의 것만 세어 count/ts 를 만든다. */
  occurrences: number[];
  severity: Severity;
  reason: string;
  message: string;
  component: string;
  object: ResourceRef;
}

export interface MockChange {
  id: string;
  t: number;
  change: ChangeType;
  uid: string;
  status: Status;
  reason: string;
  prevStatus: Status | null;
}

export interface World {
  clusterId: string;
  base: number;
  oldest: number;
  resources: Map<string, MockResource>;
  list: MockResource[];
  children: Map<string, string[]>;
  edges: MockEdge[];
  events: MockEvent[];
  changes: MockChange[];
}

const MIN = 60_000;
const HOUR = 60 * MIN;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALNUM = "bcdfghjklmnpqrstvwxz2456789";
const HEX = "0123456789abcdef";

export function buildWorld(now: number): World {
  const rand = mulberry32(20261130);
  const base = Math.floor(now / MIN) * MIN;
  const oldest = base - 26 * HOUR;
  const horizon = base + 4 * HOUR; // LIVE 로 켜 두면 계속 일이 벌어지도록 앞날도 미리 만든다.
  const ago = (minutes: number) => base - Math.round(minutes * MIN);

  const resources = new Map<string, MockResource>();
  const list: MockResource[] = [];
  const edges: MockEdge[] = [];
  const events: MockEvent[] = [];
  let eventSeq = 0;

  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)] as T;
  const str = (alphabet: string, n: number) => Array.from({ length: n }, () => alphabet[Math.floor(rand() * alphabet.length)]).join("");
  const uid = () => `${str(HEX, 8)}-${str(HEX, 4)}-4${str(HEX, 3)}-a${str(HEX, 3)}-${str(HEX, 12)}`;

  function add(
    kind: Kind,
    namespace: string,
    name: string,
    opts: { owner?: MockResource; t?: number; status?: Status; reason?: string; detail?: unknown; app?: string } = {},
  ): MockResource {
    const t = opts.t ?? oldest;
    const res: MockResource = {
      ref: { uid: uid(), kind, namespace, name },
      ownerUid: opts.owner?.ref.uid ?? null,
      obs: [{ t, change: "Created", status: opts.status ?? "healthy", reason: opts.reason ?? "", snapshot: t === oldest }],
      detail: opts.detail ?? {},
      app: opts.app ?? null,
    };
    resources.set(res.ref.uid, res);
    list.push(res);
    return res;
  }

  function observe(res: MockResource, t: number, status: Status, reason: string, change: ChangeType = "Updated"): void {
    res.obs.push({ t, change, status, reason, snapshot: false });
  }

  function remove(res: MockResource, t: number): void {
    const last = res.obs[res.obs.length - 1];
    observe(res, t, last?.status ?? "unknown", last?.reason ?? "", "Deleted");
  }

  function event(
    occurrences: number[],
    severity: Severity,
    reason: string,
    message: string,
    res: MockResource,
    component: string,
  ): void {
    // 쿠버네티스처럼 반복이 길어지면 새 Event 로 끊는다.
    for (let i = 0; i < occurrences.length; i += 12) {
      eventSeq += 1;
      events.push({
        id: `ev-${String(eventSeq).padStart(5, "0")}`,
        occurrences: occurrences.slice(i, i + 12),
        severity,
        reason,
        message,
        component,
        object: res.ref,
      });
    }
  }

  const every = (from: number, stepMs: number, to: number = horizon): number[] => {
    const out: number[] = [];
    for (let t = from; t <= to; t += stepMs) out.push(t);
    return out;
  };

  // ---- 노드 ----
  const nodes = ["worker-1", "worker-2"].map((name, i) =>
    add("Node", "", name, {
      detail: {
        meta: {
          labels: {
            "kubernetes.io/hostname": name,
            "kubernetes.io/os": "linux",
            "kubernetes.io/arch": "amd64",
            ...(i === 0 ? { "node-role.kubernetes.io/control-plane": "" } : {}),
          },
        },
        spec: { podCIDR: `10.244.${i}.0/24`, taints: i === 0 ? [{ key: "node-role.kubernetes.io/control-plane", effect: "PreferNoSchedule" }] : [] },
        status: {
          capacity: { cpu: "12", memory: "64Gi", pods: "110", "ephemeral-storage": "480Gi" },
          allocatable: { cpu: "11800m", memory: "62.6Gi", pods: "110", "ephemeral-storage": "442Gi" },
          conditions: [
            { type: "Ready", status: "True", reason: "KubeletReady" },
            { type: "MemoryPressure", status: "False", reason: "KubeletHasSufficientMemory" },
            { type: "DiskPressure", status: "False", reason: "KubeletHasNoDiskPressure" },
            { type: "PIDPressure", status: "False", reason: "KubeletHasSufficientPID" },
          ],
          nodeInfo: { kubeletVersion: "v1.35.2", containerRuntimeVersion: "containerd://2.2.2", osImage: "Rocky Linux 10.1 (Red Quartz)", kernelVersion: "6.12.0-124.56.1.el10_1.x86_64", architecture: "amd64" },
          addresses: [{ type: "InternalIP", address: `10.10.10.${11 + i}` }, { type: "Hostname", address: name }],
        },
        roles: i === 0 ? ["control-plane", "worker"] : ["worker"],
      },
    }),
  );
  const nodeOf = (i: number) => nodes[i % nodes.length] as MockResource;

  let podSeq = 0;
  function addPod(
    ns: string,
    name: string,
    owner: MockResource,
    app: string,
    image: string,
    opts: { t?: number; status?: Status; reason?: string; node?: MockResource | null } = {},
  ): MockResource {
    podSeq += 1;
    const node = opts.node === undefined ? nodeOf(podSeq) : opts.node;
    const pod = add("Pod", ns, name, {
      owner,
      app,
      t: opts.t,
      status: opts.status,
      reason: opts.reason,
      detail: {
        phase: "Running",
        podIP: `10.42.${podSeq % 2}.${(podSeq % 250) + 2}`,
        nodeName: node?.ref.name ?? null,
        qosClass: "Burstable",
        containers: [{ name: app, image, ready: true, restartCount: 0, state: "running" }],
      },
    });
    if (node) edges.push({ source: pod.ref.uid, target: node.ref.uid, type: "runsOn" });
    return pod;
  }

  interface App {
    deploy: MockResource;
    rs: MockResource;
    pods: MockResource[];
    svc: MockResource | null;
    image: string;
    name: string;
    ns: string;
  }

  function addService(ns: string, name: string, pods: MockResource[]): MockResource {
    const svc = add("Service", ns, name, {
      status: "unknown",
      app: name,
      detail: { spec: { type: "ClusterIP", clusterIP: `10.43.${Math.floor(rand() * 250)}.${Math.floor(rand() * 250)}`, sessionAffinity: "None", ports: [{ name: "http", port: 80, targetPort: "http", protocol: "TCP" }], selector: { app: name } } },
    });
    for (const p of pods) edges.push({ source: svc.ref.uid, target: p.ref.uid, type: "selects" });
    add("Endpoints", ns, name, { status: "unknown", detail: { addresses: pods.length } });
    add("EndpointSlice", ns, `${name}-${str(ALNUM, 5)}`, { status: "unknown", detail: {
      addressType: "IPv4",
      ports: [{ name: "http", port: 8080, protocol: "TCP" }],
      endpoints: pods.map((p, i) => ({ addresses: [`10.42.${i % 2}.${20 + i}`], ready: true, serving: true, terminating: false, nodeName: `worker-${(i % 2) + 1}`, target: { kind: "Pod", namespace: ns, name: p.ref.name, uid: p.ref.uid } })),
    } });
    return svc;
  }

  function addApp(ns: string, name: string, replicas: number, opts: { ingress?: boolean; oldRs?: number; configMaps?: number; service?: boolean } = {}): App {
    const image = `registry.example.com/${ns}/${name}:${1 + Math.floor(rand() * 4)}.${Math.floor(rand() * 20)}.${Math.floor(rand() * 9)}`;
    const deploy = add("Deployment", ns, name, {
      app: name,
      detail: {
        replicas,
        readyReplicas: replicas,
        updatedReplicas: replicas,
        image,
        status: { revision: String((opts.oldRs ?? 2) + 1) },
        spec: {
          strategy: { type: "RollingUpdate", maxSurge: "25%", maxUnavailable: 0 },
          selector: { matchLabels: { app: name } },
          template: {
            restartPolicy: "Always",
            terminationGracePeriodSeconds: 30,
            volumes: [{ type: "configMap", source: `${name}-config` }, { type: "emptyDir" }],
            otherVolumes: 1,
            containers: [{ name, image, imagePullPolicy: "IfNotPresent", resources: { requests: { cpu: "100m", memory: "256Mi" } }, ports: [{ name: "http", containerPort: 8080, protocol: "TCP" }], readinessProbe: { type: "httpGet", path: "/ready", port: "http", periodSeconds: 5, failureThreshold: 3 } }],
          },
        },
      },
    });
    for (let i = 0; i < (opts.oldRs ?? 2); i += 1) {
      add("ReplicaSet", ns, `${name}-${str(ALNUM, 9)}`, { owner: deploy, app: name, detail: { replicas: 0, readyReplicas: 0, revision: i + 1 } });
    }
    const hash = str(ALNUM, 9);
    const rs = add("ReplicaSet", ns, `${name}-${hash}`, { owner: deploy, app: name, detail: { replicas, readyReplicas: replicas, revision: (opts.oldRs ?? 2) + 1 } });
    const pods = Array.from({ length: replicas }, () => addPod(ns, `${name}-${hash}-${str(ALNUM, 5)}`, rs, name, image));
    const svc = opts.service === false ? null : addService(ns, name, pods);
    for (let i = 0; i < (opts.configMaps ?? 1); i += 1) {
      add("ConfigMap", ns, i === 0 ? `${name}-config` : `${name}-env-${i}`, { status: "unknown", detail: { keys: ["application.yaml", "logback.xml"].slice(0, 1 + (i % 2)) } });
    }
    if (opts.ingress) {
      add("Ingress", ns, name, { detail: { className: "nginx", hosts: [`${name}.example.com`], backend: `${name}:80` } });
    }
    return { deploy, rs, pods, svc, image, name, ns };
  }

  function addStateful(ns: string, name: string, replicas: number, storage: string): { sts: MockResource; pods: MockResource[] } {
    const image = `registry.example.com/${ns}/${name}:2.${Math.floor(rand() * 9)}`;
    const sts = add("StatefulSet", ns, name, { app: name, detail: { replicas, readyReplicas: replicas, serviceName: `${name}-headless` } });
    const pods: MockResource[] = [];
    for (let i = 0; i < replicas; i += 1) {
      const pod = addPod(ns, `${name}-${i}`, sts, name, image);
      pods.push(pod);
      const pv = add("PersistentVolume", "", `pvc-${uid()}`, { detail: { capacity: storage, storageClass: "local-path", reclaimPolicy: "Delete", phase: "Bound" } });
      const pvc = add("PersistentVolumeClaim", ns, `data-${name}-${i}`, { detail: { phase: "Bound", storageClass: "local-path", requested: storage, volumeName: pv.ref.name } });
      edges.push({ source: pvc.ref.uid, target: pv.ref.uid, type: "binds" });
    }
    addService(ns, name, pods);
    add("ConfigMap", ns, `${name}-config`, { status: "unknown", detail: { keys: [`${name}.conf`] } });
    return { sts, pods };
  }

  function addDaemonSet(ns: string, name: string): MockResource[] {
    const image = `registry.example.com/${ns}/${name}:1.${Math.floor(rand() * 30)}`;
    const ds = add("DaemonSet", ns, name, { app: name, detail: { desiredNumberScheduled: nodes.length, numberReady: nodes.length } });
    return nodes.map((node) => addPod(ns, `${name}-${str(ALNUM, 5)}`, ds, name, image, { node }));
  }

  // ---- 기본 구성 ----
  const apps = new Map<string, App>();
  const def = (ns: string, name: string, replicas: number, opts?: Parameters<typeof addApp>[3]) => {
    apps.set(`${ns}/${name}`, addApp(ns, name, replicas, opts));
  };

  def("kube-system", "coredns", 2);
  def("kube-system", "metrics-server", 1);
  def("kube-system", "local-path-provisioner", 1, { service: false });
  addDaemonSet("kube-system", "kube-proxy");
  addDaemonSet("kube-system", "cilium");
  for (const cm of ["kube-root-ca.crt", "kubeadm-config", "kubelet-config", "cluster-info", "extension-apiserver-authentication"]) {
    add("ConfigMap", "kube-system", cm, { status: "unknown", detail: { keys: ["data"] } });
  }

  def("ingress-nginx", "ingress-nginx-controller", 2, { configMaps: 2 });
  def("ingress-nginx", "default-backend", 1);

  def("cert-manager", "cert-manager", 1);
  def("cert-manager", "cert-manager-webhook", 1);
  def("cert-manager", "cert-manager-cainjector", 1, { service: false });

  def("argocd", "argocd-server", 2, { ingress: true, configMaps: 3 });
  def("argocd", "argocd-repo-server", 2);
  def("argocd", "argocd-applicationset-controller", 1);
  def("argocd", "argocd-notifications-controller", 1, { service: false });
  def("argocd", "argocd-dex-server", 1);
  def("argocd", "argocd-redis", 1);

  def("monitoring", "grafana", 1, { ingress: true, configMaps: 3 });
  def("monitoring", "kube-state-metrics", 1);
  def("monitoring", "prometheus-operator", 1);
  def("monitoring", "blackbox-exporter", 1);
  const prometheus = addStateful("monitoring", "prometheus", 2, "50Gi");
  addStateful("monitoring", "alertmanager", 2, "2Gi");
  addDaemonSet("monitoring", "node-exporter");

  def("logging", "loki-gateway", 2);
  def("logging", "loki-query-frontend", 2);
  def("logging", "loki-distributor", 2);
  addStateful("logging", "loki-ingester", 3, "20Gi");
  addDaemonSet("logging", "fluent-bit");

  def("shop", "storefront", 3, { ingress: true, configMaps: 2 });
  def("shop", "cart", 2);
  def("shop", "catalog", 3);
  def("shop", "recommendation", 2);
  def("shop", "inventory", 2);
  def("shop", "notification", 1);
  def("shop", "image-resizer", 2);
  addStateful("shop", "redis", 3, "5Gi");

  def("payments", "checkout-api", 3, { ingress: true, configMaps: 2 });
  def("payments", "ledger", 2);
  def("payments", "fraud-scorer", 2);
  def("payments", "pg-gateway", 2);
  def("payments", "settlement-worker", 1, { service: false });
  addStateful("payments", "postgres", 2, "30Gi");
  add("ResourceQuota", "payments", "compute", {
    detail: { spec: {}, status: { hard: { "requests.cpu": "8", "requests.memory": "16Gi", pods: "40" }, used: { "requests.cpu": "5200m", "requests.memory": "14Gi", pods: "23" } } } });

  def("search", "search-api", 3, { ingress: true });
  def("search", "indexer", 2, { service: false });
  def("search", "suggest", 2);
  addStateful("search", "opensearch", 3, "40Gi");
  add("ResourceQuota", "search", "compute", { detail: { spec: {}, status: { hard: { "requests.cpu": "12", "requests.memory": "48Gi" }, used: { "requests.cpu": "5", "requests.memory": "21Gi" } } } });

  def("batch", "scheduler", 1);
  def("batch", "worker", 3, { service: false });

  def("ml", "feature-store", 2);
  def("ml", "model-server", 2, { ingress: true });
  def("ml", "trainer-gpu", 1, { service: false });
  def("ml", "mlflow", 1, { ingress: true });
  addStateful("ml", "minio", 2, "100Gi");

  def("platform", "backstage", 2, { ingress: true, configMaps: 2 });
  def("platform", "harbor-core", 2, { ingress: true });
  def("platform", "harbor-registry", 2);
  def("platform", "harbor-jobservice", 1);
  def("platform", "keycloak", 2, { ingress: true });
  def("platform", "vault-agent-injector", 1);
  const artifactCache = addStateful("platform", "artifact-cache", 1, "20Gi");

  def("kubescope", "kubescope-backend", 1, { ingress: true });
  def("kubescope", "kubescope-agent", 1, { service: false });
  def("kubescope", "kubescope-web", 2);
  addStateful("kubescope", "kubescope-postgres", 1, "20Gi");

  const getApp = (key: string): App => {
    const a = apps.get(key);
    if (!a) throw new Error(`mock: unknown app ${key}`);
    return a;
  };


  // ---- 사건 1: payments/checkout-api 가 95분 전부터 CrashLoopBackOff (진행 중) ----
  {
    const a = getApp("payments/checkout-api");
    const pod = a.pods[0] as MockResource;
    event([ago(97), ago(96.5)], "WARN", "Unhealthy", "Liveness probe failed: Get \"http://10.42.0.31:8080/actuator/health\": context deadline exceeded", pod, "kubelet");
    event([ago(96)], "INFO", "Killing", "Container checkout-api failed liveness probe, will be restarted", pod, "kubelet");
    observe(pod, ago(95), "error", "CrashLoopBackOff");
    observe(a.rs, ago(95) + 4000, "degraded", "ReplicasNotReady");
    observe(a.deploy, ago(94), "degraded", "MinimumReplicasUnavailable");
    event(every(ago(95), 5 * MIN), "WARN", "BackOff", `Back-off restarting failed container checkout-api in pod ${pod.ref.name}_payments`, pod, "kubelet");
    pod.detail = {
      phase: "Running",
      podIP: "10.42.0.31",
      nodeName: "worker-1",
      qosClass: "Burstable",
      containers: [
        {
          name: "checkout-api",
          image: a.image,
          ready: false,
          restartCount: 19,
          state: "waiting",
          reason: "CrashLoopBackOff",
          lastState: { terminated: { exitCode: 1, reason: "Error", message: "org.postgresql.util.PSQLException: FATAL: remaining connection slots are reserved" } },
        },
      ],
    };
  }

  // ---- 사건 2: shop/storefront 롤아웃 (4시간 전, 성공) ----
  {
    const a = getApp("shop/storefront");
    const t = ago(240);
    const hash = str(ALNUM, 9);
    // 지금의 RS/Pod 는 "예전 것" 이 되고, 새 RS 가 뜬다.
    const newRs = add("ReplicaSet", "shop", `storefront-${hash}`, { owner: a.deploy, app: "storefront", t, detail: { replicas: 3, readyReplicas: 3, revision: 4 } });
    event([t], "INFO", "ScalingReplicaSet", `Scaled up replica set storefront-${hash} from 0 to 1`, a.deploy, "deployment-controller");
    observe(a.deploy, t + 1000, "healthy", "ReplicaSetUpdated");
    a.pods.forEach((old, i) => {
      const start = t + i * 40_000;
      const pod = addPod("shop", `storefront-${hash}-${str(ALNUM, 5)}`, newRs, "storefront", a.image, { t: start, status: "pending", reason: "ContainerCreating" });
      if (a.svc) edges.push({ source: a.svc.ref.uid, target: pod.ref.uid, type: "selects" });
      event([start], "INFO", "SuccessfulCreate", `Created pod: ${pod.ref.name}`, newRs, "replicaset-controller");
      event([start + 1000], "INFO", "Scheduled", `Successfully assigned shop/${pod.ref.name} to worker-${(i % 2) + 1}`, pod, "default-scheduler");
      event([start + 9000], "INFO", "Pulled", "Successfully pulled image in 7.9s", pod, "kubelet");
      event([start + 10_000], "INFO", "Started", "Started container storefront", pod, "kubelet");
      observe(pod, start + 22_000, "healthy", "");
      observe(old, start + 24_000, "terminating", "Terminating");
      event([start + 24_000], "INFO", "Killing", "Stopping container storefront", old, "kubelet");
      remove(old, start + 54_000);
    });
    observe(a.rs, t + 140_000, "healthy", "ScaledDown");
    observe(a.deploy, t + 150_000, "healthy", "NewReplicaSetAvailable");
  }

  // ---- 사건 3: search/search-api 롤아웃 실패 (50분 전부터, 진행 중) ----
  {
    const a = getApp("search/search-api");
    const t = ago(50);
    const hash = str(ALNUM, 9);
    const badImage = "registry.example.com/search/search-api:3.2.0-rc1";
    const newRs = add("ReplicaSet", "search", `search-api-${hash}`, { owner: a.deploy, app: "search-api", t, status: "degraded", reason: "ReplicasNotReady", detail: { replicas: 1, readyReplicas: 0, revision: 4, image: badImage } });
    const pod = addPod("search", `search-api-${hash}-${str(ALNUM, 5)}`, newRs, "search-api", badImage, { t: t + 2000, status: "pending", reason: "ContainerCreating" });
    event([t], "INFO", "ScalingReplicaSet", `Scaled up replica set search-api-${hash} from 0 to 1`, a.deploy, "deployment-controller");
    event([t + 2000], "INFO", "SuccessfulCreate", `Created pod: ${pod.ref.name}`, newRs, "replicaset-controller");
    event([t + 2000], "INFO", "Scheduled", `Successfully assigned search/${pod.ref.name} to worker-2`, pod, "default-scheduler");
    event([t + 3000, t + 24_000, t + 62_000], "INFO", "Pulling", `Pulling image "${badImage}"`, pod, "kubelet");
    event([t + 9000, t + 30_000, t + 70_000], "WARN", "Failed", `Failed to pull image "${badImage}": rpc error: code = NotFound desc = failed to pull and unpack image: not found`, pod, "kubelet");
    observe(pod, t + 12_000, "error", "ErrImagePull");
    observe(pod, t + 45_000, "error", "ImagePullBackOff");
    event(every(t + 45_000, 5 * MIN), "WARN", "BackOff", `Back-off pulling image "${badImage}"`, pod, "kubelet");
    observe(a.deploy, t + 15_000, "degraded", "ReplicaSetUpdated");
    observe(a.deploy, ago(40), "degraded", "ProgressDeadlineExceeded");
    event([ago(40)], "WARN", "ProgressDeadlineExceeded", `Deployment "search-api" has timed out progressing.`, a.deploy, "deployment-controller");
    pod.detail = { phase: "Pending", podIP: null, nodeName: "worker-2", containers: [{ name: "search-api", image: badImage, ready: false, restartCount: 0, state: "waiting", reason: "ImagePullBackOff" }] };
  }

  // ---- 사건 4: ml/trainer-gpu 스케줄 불가 (20분 전부터) ----
  {
    const a = getApp("ml/trainer-gpu");
    const t = ago(20);
    const rsName = a.rs.ref.name;
    const pod = addPod("ml", `${rsName}-${str(ALNUM, 5)}`, a.rs, "trainer-gpu", a.image, { t, status: "pending", reason: "Unschedulable", node: null });
    event([t - 2000], "INFO", "ScalingReplicaSet", `Scaled up replica set ${rsName} from 1 to 2`, a.deploy, "deployment-controller");
    event(every(t, 5 * MIN), "WARN", "FailedScheduling", "0/2 nodes are available: 2 Insufficient memory. preemption: 0/2 nodes are available: 2 No preemption victims found for incoming pod.", pod, "default-scheduler");
    observe(a.rs, t + 3000, "degraded", "ReplicasNotReady");
    observe(a.deploy, t + 5000, "degraded", "MinimumReplicasUnavailable");
    pod.detail = { phase: "Pending", podIP: null, nodeName: null, conditions: [{ type: "PodScheduled", status: "False", reason: "Unschedulable" }], containers: [{ name: "trainer-gpu", image: a.image, ready: false, restartCount: 0, state: "waiting" }] };
  }

  // ---- 사건 5: batch CronJob 이 30분마다 Job 을 만든다 (한 번은 실패) ----
  {
    const cron = add("CronJob", "batch", "report-export", { status: "unknown", detail: { schedule: "*/30 * * * *", suspend: false, concurrencyPolicy: "Forbid" } });
    add("CronJob", "batch", "db-vacuum", { status: "unknown", detail: { schedule: "0 3 * * *", suspend: false } });
    add("CronJob", "platform", "harbor-gc", { status: "unknown", detail: { schedule: "0 4 * * 0", suspend: false } });
    add("ConfigMap", "batch", "report-export-config", { status: "unknown", detail: { keys: ["export.yaml"] } });
    const first = Math.ceil(ago(6 * 60 + 20) / (30 * MIN)) * 30 * MIN;
    const runs: Array<{ job: MockResource; pod: MockResource; t: number }> = [];
    let n = 0;
    for (let t = first; t <= horizon; t += 30 * MIN) {
      n += 1;
      const stamp = Math.floor(t / MIN);
      const fails = n === 9;
      const job = add("Job", "batch", `report-export-${stamp}`, { owner: cron, t, status: "healthy", reason: "Running", detail: { completions: 1, backoffLimit: 2 } });
      const pod = addPod("batch", `report-export-${stamp}-${str(ALNUM, 5)}`, job, "report-export", "registry.example.com/batch/report-export:1.8.2", { t: t + 2000, status: "pending", reason: "ContainerCreating" });
      event([t], "INFO", "SuccessfulCreate", `Created job report-export-${stamp}`, cron, "cronjob-controller");
      event([t + 2000], "INFO", "SuccessfulCreate", `Created pod: ${pod.ref.name}`, job, "job-controller");
      observe(pod, t + 9000, "healthy", "Running");
      if (fails) {
        observe(pod, t + 48_000, "error", "Error");
        observe(job, t + 95_000, "error", "BackoffLimitExceeded");
        event([t + 95_000], "WARN", "BackoffLimitExceeded", "Job has reached the specified backoff limit", job, "job-controller");
      } else {
        observe(pod, t + 70_000, "healthy", "Completed");
        observe(job, t + 72_000, "healthy", "Complete");
        event([t + 72_000], "INFO", "Completed", "Job completed", job, "job-controller");
        event([t + 73_000], "INFO", "SawCompletedJob", `Saw completed job: report-export-${stamp}, condition: Complete`, cron, "cronjob-controller");
      }
      runs.push({ job, pod, t });
      // 성공한 Job 은 3개만 남긴다.
      const expired = runs[runs.length - 4];
      if (expired && runs.length - 4 !== 8) {
        remove(expired.pod, t + 80_000);
        remove(expired.job, t + 81_000);
      }
    }
  }

  // ---- 사건 6: monitoring/prometheus-0 OOMKilled 후 회복 (3시간 전) ----
  {
    const pod = prometheus.pods[0] as MockResource;
    observe(pod, ago(180), "error", "OOMKilled");
    observe(prometheus.sts, ago(180) + 5000, "degraded", "ReplicasNotReady");
    event([ago(180)], "WARN", "OOMKilling", "Memory cgroup out of memory: Killed process 31337 (prometheus) total-vm:9123456kB", nodes[0] as MockResource, "kernel-monitor");
    event([ago(179), ago(177), ago(174)], "WARN", "BackOff", `Back-off restarting failed container prometheus in pod ${pod.ref.name}_monitoring`, pod, "kubelet");
    observe(pod, ago(170), "healthy", "");
    observe(prometheus.sts, ago(170) + 5000, "healthy", "");
  }

  // ---- 사건 7: worker-2 NotReady 6분 (5시간 10분 전) ----
  {
    const node = nodes[1] as MockResource;
    const t = ago(310);
    observe(node, t, "error", "NodeNotReady");
    event([t], "WARN", "NodeNotReady", "Node worker-2 status is now: NodeNotReady", node, "node-controller");
    const onNode = new Set(edges.filter((e) => e.type === "runsOn" && e.target === node.ref.uid).map((e) => e.source));
    let touched = 0;
    for (const res of list) {
      if (!onNode.has(res.ref.uid) || res.obs.length > 1 || touched >= 14) continue;
      touched += 1;
      observe(res, t + 8000 + touched * 700, "degraded", "NodeNotReady");
      observe(res, ago(304) + touched * 900, "healthy", "");
    }
    observe(node, ago(304), "healthy", "");
    event([ago(304)], "INFO", "NodeReady", "Node worker-2 status is now: NodeReady", node, "kubelet");
  }

  // ---- 사건 8: platform PVC 프로비저닝 지연 (70분 전 ~ 55분 전) ----
  {
    const t = ago(70);
    const pvc = add("PersistentVolumeClaim", "platform", "data-artifact-cache-1", { t, status: "pending", reason: "Pending", detail: { phase: "Pending", storageClass: "local-path", requested: "20Gi" } });
    const pod = addPod("platform", "artifact-cache-1", artifactCache.sts, "artifact-cache", "registry.example.com/platform/artifact-cache:2.3", { t: t + 1000, status: "pending", reason: "Unschedulable", node: null });
    observe(artifactCache.sts, t + 3000, "degraded", "ReplicasNotReady");
    event(every(t + 5000, 3 * MIN, ago(56)), "WARN", "ProvisioningFailed", "failed to provision volume with StorageClass \"local-path\": no node with enough free space", pvc, "rancher.io/local-path");
    event(every(t + 6000, 4 * MIN, ago(56)), "WARN", "FailedScheduling", "0/2 nodes are available: pod has unbound immediate PersistentVolumeClaims.", pod, "default-scheduler");
    const pv = add("PersistentVolume", "", `pvc-${uid()}`, { t: ago(55), detail: { capacity: "20Gi", storageClass: "local-path", reclaimPolicy: "Delete", phase: "Bound" } });
    edges.push({ source: pvc.ref.uid, target: pv.ref.uid, type: "binds" });
    edges.push({ source: pod.ref.uid, target: (nodes[1] as MockResource).ref.uid, type: "runsOn" });
    observe(pvc, ago(55) + 2000, "healthy", "Bound");
    observe(pod, ago(55) + 9000, "pending", "ContainerCreating");
    observe(pod, ago(54), "healthy", "");
    observe(artifactCache.sts, ago(54) + 4000, "healthy", "");
  }

  // ---- 사건 9: shop/cart readiness 가 3분마다 30초씩 흔들린다 (30분 전부터 계속) ----
  {
    const a = getApp("shop/cart");
    const pod = a.pods[1] as MockResource;
    const starts = every(ago(30), 3 * MIN);
    for (const t of starts) {
      observe(pod, t, "degraded", "ContainersNotReady");
      observe(pod, t + 30_000, "healthy", "");
    }
    event(starts, "WARN", "Unhealthy", "Readiness probe failed: HTTP probe failed with statuscode: 503", pod, "kubelet");
  }

  // ---- 사건 10: argocd 의 Pod 하나가 종료에서 멈춰 있다 ----
  {
    const a = getApp("argocd/argocd-repo-server");
    const pod = addPod("argocd", `${a.rs.ref.name}-${str(ALNUM, 5)}`, a.rs, "argocd-repo-server", a.image, { t: ago(400) });
    observe(pod, ago(12), "terminating", "Terminating");
    event([ago(12)], "INFO", "Killing", "Stopping container argocd-repo-server", pod, "kubelet");
    event(every(ago(10), 4 * MIN), "WARN", "FailedKillPod", "error killing pod: failed to \"KillPodSandbox\": rpc error: code = DeadlineExceeded", pod, "kubelet");
  }

  // ---- 사건 11·12: 깨끗한 배포 두 건 (재연 화면용). 스케줄러와 kubelet 의 Event 까지 남긴다 ----
  function cleanRollout(key: string, t: number, opts: { gapMs: number; pullMs: number }): void {
    const a = getApp(key);
    const hash = str(ALNUM, 9);
    const replicas = a.pods.length;
    const image = a.image.replace(/\.(\d+)$/, (_m, patch: string) => `.${Number(patch) + 1}`);
    const newRs = add("ReplicaSet", a.ns, `${a.name}-${hash}`, { owner: a.deploy, app: a.name, t, status: replicas > 0 ? "pending" : "healthy", reason: "NoAvailableReplicas", detail: { replicas, readyReplicas: replicas, revision: 4, image } });
    observe(a.deploy, t, "healthy", "RollingUpdate");
    a.pods.forEach((old, i) => {
      const start = t + i * opts.gapMs;
      const node = nodeOf(i + 1);
      const pod = addPod(a.ns, `${a.name}-${hash}-${str(ALNUM, 5)}`, newRs, a.name, image, { t: start + 200, status: "pending", reason: "Pending", node });
      if (a.svc) edges.push({ source: a.svc.ref.uid, target: pod.ref.uid, type: "selects" });
      event([start], "INFO", "ScalingReplicaSet", `Scaled up replica set ${newRs.ref.name} from ${i} to ${i + 1}`, a.deploy, "deployment-controller");
      event([start], "INFO", "SuccessfulCreate", `Created pod: ${pod.ref.name}`, newRs, "replicaset-controller");
      event([start], "INFO", "Scheduled", `Successfully assigned ${a.ns}/${pod.ref.name} to ${node.ref.name}`, pod, "default-scheduler");
      let at = start + 1000;
      if (opts.pullMs > 0) {
        event([at], "INFO", "Pulling", `Pulling image "${image}"`, pod, "kubelet");
        at += opts.pullMs;
        event([at], "INFO", "Pulled", `Successfully pulled image "${image}" in ${(opts.pullMs / 1000).toFixed(1)}s. Image size: 148213904 bytes.`, pod, "kubelet");
      } else {
        event([at], "INFO", "Pulled", `Container image "${image}" already present on machine`, pod, "kubelet");
      }
      event([at], "INFO", "Created", `Created container ${a.name}`, pod, "kubelet");
      event([at + 1000], "INFO", "Started", `Started container ${a.name}`, pod, "kubelet");
      const ready = at + 8400;
      observe(pod, ready, "healthy", "");
      if (i === 0) observe(newRs, ready + 100, "healthy", "");
      const kill = ready + 1000;
      event([kill], "INFO", "ScalingReplicaSet", `Scaled down replica set ${a.rs.ref.name} from ${replicas - i} to ${replicas - i - 1}`, a.deploy, "deployment-controller");
      event([kill], "INFO", "SuccessfulDelete", `Deleted pod: ${old.ref.name}`, a.rs, "replicaset-controller");
      event([kill], "INFO", "Killing", `Stopping container ${a.name}`, old, "kubelet");
      observe(old, kill + 300, "terminating", "Terminating");
      remove(old, kill + 31_000);
      if (i === replicas - 1) observe(a.deploy, kill + 400, "healthy", "");
    });
  }
  // 3개짜리 Deployment 의 순차 교체 (22분 전, 이미지 받는 데 4초)
  cleanRollout("shop/catalog", ago(22), { gapMs: 24_000, pullMs: 4000 });
  // 1개짜리의 재시작 (8분 전, 이미지는 이미 노드에 있다)
  cleanRollout("shop/notification", ago(8), { gapMs: 0, pullMs: 0 });

  // ---- 배경 소음: 상태가 안 바뀌는 갱신과 INFO 이벤트 ----
  {
    const steady = list.filter((r) => r.obs.length === 1 && (r.ref.kind === "Deployment" || r.ref.kind === "Endpoints" || r.ref.kind === "ConfigMap"));
    for (let t = ago(6 * 60); t <= horizon; t += (1.5 + rand() * 3) * MIN) {
      const res = pick(steady);
      const last = res.obs[res.obs.length - 1] as Obs;
      observe(res, Math.round(t), last.status, last.reason);
    }
    const pods = list.filter((r) => r.ref.kind === "Pod" && r.obs.length === 1);
    const info: Array<[string, string, string]> = [
      ["Pulled", "Container image already present on machine", "kubelet"],
      ["Started", "Started container", "kubelet"],
      ["Created", "Created container", "kubelet"],
      ["LeaderElection", "successfully acquired lease", "leader-elector"],
    ];
    for (let t = ago(6 * 60); t <= horizon; t += (0.6 + rand() * 1.6) * MIN) {
      const [reason, message, component] = pick(info);
      event([Math.round(t)], "INFO", reason, message, pick(pods), component);
    }
    const warn: Array<[string, string, string]> = [
      ["FailedMount", "MountVolume.SetUp failed for volume \"config\": configmap references non-existent config key", "kubelet"],
      ["Unhealthy", "Liveness probe failed: Get \"http://10.42.1.17:8080/healthz\": dial tcp: connect: connection refused", "kubelet"],
      ["DNSConfigForming", "Nameserver limits were exceeded, some nameservers have been omitted", "kubelet"],
      ["FailedGetResourceMetric", "failed to get cpu utilization: unable to fetch metrics from resource metrics API", "horizontal-pod-autoscaler"],
    ];
    for (let t = ago(6 * 60); t <= horizon; t += (9 + rand() * 16) * MIN) {
      const [reason, message, component] = pick(warn);
      event([Math.round(t)], "WARN", reason, message, pick(pods), component);
    }
  }

  // ---- 색인 ----
  const children = new Map<string, string[]>();
  for (const res of list) {
    res.obs.sort((a, b) => a.t - b.t);
    if (res.ownerUid) {
      const arr = children.get(res.ownerUid);
      if (arr) arr.push(res.ref.uid);
      else children.set(res.ownerUid, [res.ref.uid]);
    }
  }

  const changes: MockChange[] = [];
  for (const res of list) {
    res.obs.forEach((o, i) => {
      if (o.snapshot) return;
      const prev = res.obs[i - 1];
      changes.push({
        id: `ch-${res.ref.uid.slice(0, 8)}-${i}`,
        t: o.t,
        change: o.change,
        uid: res.ref.uid,
        status: o.status,
        reason: o.reason,
        prevStatus: prev ? prev.status : null,
      });
    });
  }
  changes.sort((a, b) => b.t - a.t || (a.id < b.id ? -1 : 1));

  // 생태계 프로젝트(렌즈) 리소스: Istio, KEDA, Flux, cert-manager, External Secrets, Prometheus Operator, Velero.
  // detail 은 에이전트가 담는 모양({ lens: { fields } , status: { conditions } })이고, 선은 백엔드가 refs 로 긋는 것과 같다.
  {
    const ready = (ok: boolean, reason = "") => ({ conditions: [{ type: "Ready", status: ok ? "True" : "False", ...(reason ? { reason } : {}) }] });
    const lens = (kind: Kind, ns: string, name: string, fields: Record<string, unknown>, opts: { status?: Status; reason?: string; ok?: boolean } = {}) =>
      add(kind, ns, name, { status: opts.status ?? "healthy", reason: opts.reason ?? "", detail: { lens: { fields }, ...(opts.ok === undefined ? {} : { status: ready(opts.ok, opts.reason) }) } });
    const link = (source: MockResource, target: MockResource | null | undefined, type: MockEdge["type"]) => {
      if (target) edges.push({ source: source.ref.uid, target: target.ref.uid, type });
    };
    const catalog = getApp("shop/catalog");
    const storefront = getApp("shop/storefront");
    const checkout = getApp("payments/checkout-api");
    const worker = getApp("batch/worker");

    // Istio: 입구 → 경로 규칙(90/10) → catalog Service, 대상 규칙의 판
    const gw = lens("Gateway.networking.istio.io", "shop", "shop-gateway", { "spec.servers[].hosts[]": ["shop.example.com"], "spec.servers[].port.number": [443], "spec.servers[].port.protocol": ["HTTPS"], "spec.servers[].tls.mode": ["SIMPLE"] });
    const vs = lens("VirtualService", "shop", "catalog", {
      "spec.hosts[]": ["catalog", "shop.example.com"], "spec.gateways[]": ["shop-gateway", "mesh"], "spec.http[].match[].uri": [{ prefix: "/catalog" }],
      "spec.http[].route[].destination.host": ["catalog"], "spec.http[].route[].destination.subset": ["v1", "v2"], "spec.http[].route[].weight": [90, 10],
      "spec.http[].route[]{destination.host,destination.subset,weight}": [{ "destination.host": "catalog", "destination.subset": "v1", weight: "90" }, { "destination.host": "catalog", "destination.subset": "v2", weight: "10" }],
      "spec.http[].timeout": ["3s"], "spec.http[].retries.attempts": [2],
    });
    const dr = lens("DestinationRule", "shop", "catalog", { "spec.host": "catalog", "spec.subsets[].name": ["v1", "v2"], "spec.subsets[].labels": [{ version: "v1" }, { version: "v2" }], "spec.trafficPolicy.tls.mode": "ISTIO_MUTUAL", "spec.trafficPolicy.outlierDetection.consecutive5xxErrors": 5 });
    link(gw, vs, "routes");
    link(vs, catalog.svc, "routes");
    link(dr, catalog.svc, "refers");
    lens("ServiceEntry", "shop", "payment-provider", { "spec.hosts[]": ["api.payment-provider.example"], "spec.ports[].number": [443], "spec.ports[].protocol": ["TLS"], "spec.location": "MESH_EXTERNAL", "spec.resolution": "DNS" });
    // 결제는 storefront 의 서비스 계정에서 오는 POST 만 받는다. 상호 TLS 는 STRICT.
    const ap = lens("AuthorizationPolicy.security.istio.io", "payments", "checkout-from-storefront", {
      "spec.action": "ALLOW", "spec.selector.matchLabels": { app: "checkout-api" }, "spec.rules[].from[].source.principals[]": ["cluster.local/ns/shop/sa/storefront"],
      "spec.rules[].to[].operation.methods[]": ["POST"], "spec.rules[].to[].operation.paths[]": ["/api/checkout/*"],
    });
    for (const pod of checkout.pods) link(ap, pod, "protects");
    const pa = lens("PeerAuthentication", "payments", "strict", { "spec.mtls.mode": "STRICT" });
    for (const pod of list.filter((r) => r.ref.kind === "Pod" && r.ref.namespace === "payments")) link(pa, pod, "protects");

    // KEDA: Kafka 지연으로 batch/worker 를 늘린다
    const so = lens("ScaledObject", "batch", "worker", { "spec.scaleTargetRef.name": "worker", "spec.minReplicaCount": 1, "spec.maxReplicaCount": 20, "spec.triggers[].type": ["kafka"], "status.hpaName": "keda-hpa-worker" }, { ok: true });
    link(so, worker.deploy, "scales");

    // Flux: Git 소스 → Kustomization, Helm 저장소 → HelmRelease
    const git = lens("GitRepository", "platform", "platform-config", { "spec.url": "https://github.com/example-org/platform-config", "spec.ref.branch": "main", "spec.interval": "1m", "status.artifact.revision": "main@sha1:4f2a9c1" }, { ok: true });
    const ks = lens("Kustomization", "platform", "apps", { "spec.path": "./clusters/demo/apps", "spec.interval": "10m", "spec.sourceRef.kind": "GitRepository", "spec.sourceRef.name": "platform-config", "status.lastAppliedRevision": "main@sha1:4f2a9c1" }, { ok: true });
    link(ks, git, "refers");
    const repo = lens("HelmRepository", "platform", "bitnami", { "spec.url": "oci://registry-1.docker.io/bitnamicharts", "spec.type": "oci", "spec.interval": "1h" }, { ok: true });
    const hr = lens("HelmRelease", "platform", "keycloak", { "spec.chart.spec.chart": "keycloak", "spec.chart.spec.version": "24.4.x", "spec.chart.spec.sourceRef.name": "bitnami", "status.lastAttemptedRevision": "24.4.3" }, { status: "pending", reason: "Progressing", ok: false });
    link(hr, repo, "refers");

    // cert-manager 발급처, External Secrets: Vault 에서 Keycloak DB 비밀을 가져오다 실패
    lens("ClusterIssuer", "", "letsencrypt", { "spec.acme.server": "https://acme-v02.api.letsencrypt.org/directory" }, { ok: true });
    const store = lens("ClusterSecretStore", "", "vault", { "spec.provider.vault.server": "https://vault.platform.svc:8200" }, { ok: true });
    const es = lens("ExternalSecret", "platform", "keycloak-db", { "spec.secretStoreRef.kind": "ClusterSecretStore", "spec.secretStoreRef.name": "vault", "spec.target.name": "keycloak-db", "spec.refreshInterval": "1h", "status.refreshTime": new Date(base - 26 * 3_600_000).toISOString() }, { status: "error", reason: "SecretSyncedError", ok: false });
    link(es, store, "refers");

    // Prometheus Operator: storefront·catalog Service 의 지표, 경보 규칙
    const sm = lens("ServiceMonitor", "shop", "shop-apps", { "spec.selector.matchLabels": { "app.kubernetes.io/part-of": "shop" }, "spec.endpoints[].port": ["metrics"], "spec.endpoints[].interval": ["30s"] });
    link(sm, storefront.svc, "selects");
    link(sm, catalog.svc, "selects");
    lens("PrometheusRule", "monitoring", "shop-alerts", { "spec.groups[].name": ["shop"], "spec.groups[].rules[].alert": ["CatalogHighLatency", "CheckoutErrors", "CartDown"] });

    // Velero: 날마다 결제 네임스페이스 백업
    lens("Schedule", "platform", "payments-daily", { "spec.schedule": "0 3 * * *", "spec.template.includedNamespaces[]": ["payments"], "status.phase": "Enabled", "status.lastBackup": new Date(base - 9 * 3_600_000).toISOString() });
    lens("Backup", "platform", "payments-daily-20261222", { "spec.includedNamespaces[]": ["payments"], "spec.ttl": "720h0m0s", "status.phase": "Completed", "status.completionTimestamp": new Date(base - 9 * 3_600_000 + 240_000).toISOString() });
  }
  return { clusterId: "demo-cluster", base, oldest, resources, list, children, edges, events, changes };
}
