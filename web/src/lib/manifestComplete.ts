import type { ManifestFacts } from "../api/types";
/**
 * 리소스를 만들 때(YAML), 커서가 있는 자리에 올 수 있는 키와 값을 추천한다.
 * 정책 글의 추천(policyComplete)처럼 문서 전체를 해석하지 않고 줄과 들여쓰기로 자리를 짐작한다. 덜 쓴 글에서도 동작해야 한다.
 * 필드는 만들 수 있는 종류(CREATE_KINDS)에서 자주 쓰는 것만 담는다. 모르는 자리에서는 아무것도 추천하지 않는다.
 */
import { CREATE_KINDS } from "./changeKinds";
import type { CompleteResult, Suggestion } from "./policyComplete";

/** 필드 하나. o = 하위 필드가 있는 객체, a = 객체 목록, l = 값 목록, 그 밖은 값 하나 */
interface Field {
  t: "o" | "a" | "l" | "s" | "n" | "b";
  d: string;
  f?: Record<string, Field>;
  v?: readonly string[];
  /** 값을 찾을 때 쓰는 이름 목록 */
  names?: NameSource;
  /** 키·값을 지금 클러스터의 라벨에서 추천하는 map (node: 노드 라벨, pod: 이 네임스페이스 Pod 라벨, ns: 네임스페이스 라벨) */
  lab?: "node" | "pod" | "ns";
  /** 값을 지금 클러스터에서 추천하는 칸 */
  hint?: "taintKey" | "taintValue" | "image" | "podKey" | "nsKey";
  /** 꼭 써야 하는 하위 키 (API 서버 스키마) */
  r?: readonly string[];
}

/** API 서버 OpenAPI 에서 만든 필드 표 (backend `GET /live/schema`). 손으로 쓴 표와 같은 모양이고 설명은 영어 첫 문장이다. */
export interface SchemaField {
  t: Field["t"];
  d?: string;
  f?: Record<string, SchemaField>;
  v?: readonly string[];
  r?: readonly string[];
  /** 적힌 칸 말고 다른 키도 받는다 (CRD 의 x-kubernetes-preserve-unknown-fields 등). 검사가 모르는 키에 밑줄을 긋지 않는다 */
  u?: boolean;
}

/** 이름을 찾는 곳: 카탈로그의 그룹·리소스. cluster 면 네임스페이스 없이 클러스터 범위에서 찾는다. Secret 은 이름만 (값은 읽지 않음) */
export const NAME_SOURCES = {
  configmaps: { group: "", cluster: false },
  persistentvolumeclaims: { group: "", cluster: false },
  serviceaccounts: { group: "", cluster: false },
  secrets: { group: "", cluster: false },
  storageclasses: { group: "storage.k8s.io", cluster: true },
  priorityclasses: { group: "scheduling.k8s.io", cluster: true },
  runtimeclasses: { group: "node.k8s.io", cluster: true },
} as const;
export type NameSource = keyof typeof NAME_SOURCES;

export interface ManifestHints {
  namespaces: readonly string[];
  /** 라벨·taint·이미지를 찾는다 (namespace 는 Pod 라벨을 모을 곳. 쉼표로 여럿, "*" 면 모든 곳). 쓸 때만 부른다 */
  facts?: (namespace: string) => Promise<ManifestFacts>;
  /** 이름을 찾는다 (클러스터 범위 출처는 namespace 가 ""). 쓸 때만 부른다 */
  names?: (namespace: string, resource: NameSource, prefix: string) => Promise<string[]>;
  /** 이름을 찾을 네임스페이스. 없으면 글의 metadata.namespace 를 쓴다 */
  namespace?: string;
  /** 있는 리소스를 고친다: 종류·이름·네임스페이스는 바꿀 수 없으므로 그 자리는 추천하지 않는다 */
  edit?: boolean;
  /** API 서버의 스키마 (없거나 못 읽으면 null). 있으면 손으로 쓴 표에 없는 칸과 모르는 종류도 추천한다 */
  schema?: (apiVersion: string, kind: string) => Promise<SchemaField | null>;
}

/** 네임스페이스를 이름으로 고르는 라벨 (쿠버네티스가 네임스페이스마다 붙인다) */
const NS_LABEL = "kubernetes.io/metadata.name";
const nsMatch = (path: readonly string[]) => path.length >= 2 && path[path.length - 2] === "namespaceSelector" && path[path.length - 1] === "matchLabels";
/** 고칠 때 metadata 에서 바꿀 수 있는 칸 */
const EDIT_METADATA: ReadonlySet<string> = new Set(["labels", "annotations"]);

const s = (d: string, v?: readonly string[]): Field => (v ? { t: "s", d, v } : { t: "s", d });
const n = (d: string): Field => ({ t: "n", d });
const b = (d: string): Field => ({ t: "b", d, v: ["true", "false"] });
const o = (d: string, f: Record<string, Field>): Field => ({ t: "o", d, f });
const a = (d: string, f: Record<string, Field>): Field => ({ t: "a", d, f });
const l = (d: string, v?: readonly string[]): Field => (v ? { t: "l", d, v } : { t: "l", d });
const map = (d: string): Field => ({ t: "o", d });

const labels = map("라벨 (키: 값)");
const selector = o("고를 Pod 의 라벨", { matchLabels: { ...map("이 라벨이 모두 있는 것"), lab: "pod" }, matchExpressions: a("조건 목록", { key: { ...s("라벨 키"), hint: "podKey" }, operator: s("비교", ["In", "NotIn", "Exists", "DoesNotExist"]), values: l("값 목록") }) });
const nsSelector = o("고를 네임스페이스의 라벨", { matchLabels: { ...map("이 라벨이 모두 있는 네임스페이스"), lab: "ns" }, matchExpressions: a("조건 목록", { key: { ...s("라벨 키"), hint: "nsKey" }, operator: s("비교", ["In", "NotIn", "Exists", "DoesNotExist"]), values: l("값 목록") }) });
const metadata = o("이름, 네임스페이스, 라벨", { name: s("이름"), namespace: s("네임스페이스"), labels, annotations: map("주석 (키: 값)") });
const quantity = (what: string) => o(what, { cpu: s("CPU (예: 100m)"), memory: s("메모리 (예: 128Mi)"), "ephemeral-storage": s("임시 저장 공간") });
const probe = (d: string) =>
  o(d, {
    httpGet: o("HTTP 요청", { path: s("경로"), port: s("포트 번호나 이름"), scheme: s("HTTP 또는 HTTPS", ["HTTP", "HTTPS"]) }),
    tcpSocket: o("TCP 연결", { port: s("포트 번호나 이름") }),
    exec: o("명령 실행", { command: l("명령과 인자") }),
    grpc: o("gRPC 상태 확인", { port: n("포트") }),
    initialDelaySeconds: n("시작 후 기다릴 초"),
    periodSeconds: n("검사 간격(초)"),
    timeoutSeconds: n("응답을 기다릴 초"),
    failureThreshold: n("실패로 볼 연속 횟수"),
    successThreshold: n("성공으로 볼 연속 횟수"),
  });
const containerSecurity = o("컨테이너 보안 설정", {
  runAsNonRoot: b("root 로 실행하지 않음"),
  runAsUser: n("사용자 ID"),
  runAsGroup: n("그룹 ID"),
  allowPrivilegeEscalation: b("권한 상승 허용 (false 권장)"),
  readOnlyRootFilesystem: b("루트 파일 시스템 읽기 전용"),
  privileged: b("특권 컨테이너 (만들 수 없음)"),
  capabilities: o("커널 권한", { drop: l("뺄 것", ["ALL"]), add: l("더할 것", ["NET_BIND_SERVICE"]) }),
  seccompProfile: o("시스템 콜 제한", { type: s("종류", ["RuntimeDefault", "Localhost", "Unconfined"]) }),
});
const container = (d: string) =>
  a(d, {
    name: s("컨테이너 이름"),
    image: { ...s("이미지"), hint: "image" },
    imagePullPolicy: s("이미지 받는 때", ["IfNotPresent", "Always", "Never"]),
    command: l("실행할 명령 (ENTRYPOINT 대신)"),
    args: l("인자 (CMD 대신)"),
    workingDir: s("작업 폴더"),
    ports: a("여는 포트", { name: s("이름"), containerPort: n("포트 번호"), protocol: s("프로토콜", ["TCP", "UDP", "SCTP"]) }),
    env: a("환경 변수", {
      name: s("이름"),
      value: s("값"),
      valueFrom: o("다른 곳에서 읽은 값", {
        configMapKeyRef: o("ConfigMap 의 키", { name: { ...s("ConfigMap 이름"), names: "configmaps" }, key: s("키"), optional: b("없어도 됨") }),
        secretKeyRef: o("Secret 의 키", { name: { ...s("Secret 이름"), names: "secrets" }, key: s("키"), optional: b("없어도 됨") }),
        fieldRef: o("Pod 의 필드", { fieldPath: s("필드", ["metadata.name", "metadata.namespace", "status.podIP", "spec.nodeName", "spec.serviceAccountName"]) }),
      }),
    }),
    envFrom: a("모든 키를 환경 변수로", {
      configMapRef: o("ConfigMap", { name: { ...s("ConfigMap 이름"), names: "configmaps" }, optional: b("없어도 됨") }),
      secretRef: o("Secret", { name: { ...s("Secret 이름"), names: "secrets" }, optional: b("없어도 됨") }),
      prefix: s("이름 앞에 붙일 글"),
    }),
    resources: o("자원", { requests: quantity("보장받을 양"), limits: quantity("넘지 못할 양") }),
    volumeMounts: a("볼륨 연결", { name: s("볼륨 이름 (volumes 의 name)"), mountPath: s("컨테이너 안 경로"), subPath: s("볼륨 안 경로"), readOnly: b("읽기 전용") }),
    livenessProbe: probe("살아 있는지 (실패하면 다시 시작)"),
    readinessProbe: probe("요청을 받을 준비가 됐는지"),
    startupProbe: probe("시작이 끝났는지"),
    securityContext: containerSecurity,
    lifecycle: o("시작·종료 때 할 일", { preStop: o("멈추기 전", { exec: o("명령", { command: l("명령") }), sleep: o("기다리기", { seconds: n("초") }) }) }),
  });
const podSpec = (restart?: readonly string[]) =>
  o("Pod 의 내용", {
    containers: container("컨테이너 목록"),
    initContainers: container("먼저 실행할 컨테이너"),
    volumes: a("볼륨", {
      name: s("볼륨 이름"),
      configMap: o("ConfigMap", { name: { ...s("ConfigMap 이름"), names: "configmaps" }, items: a("고를 키", { key: s("키"), path: s("파일 이름") }), defaultMode: n("파일 권한") }),
      secret: o("Secret", { secretName: { ...s("Secret 이름"), names: "secrets" }, defaultMode: n("파일 권한") }),
      emptyDir: o("빈 폴더", { medium: s("Memory 면 메모리에", ["Memory"]), sizeLimit: s("크기 제한") }),
      persistentVolumeClaim: o("PVC", { claimName: { ...s("PVC 이름"), names: "persistentvolumeclaims" }, readOnly: b("읽기 전용") }),
      projected: o("여러 출처를 한 폴더로", { sources: a("출처", { configMap: o("ConfigMap", { name: { ...s("이름"), names: "configmaps" } }), secret: o("Secret", { name: { ...s("이름"), names: "secrets" } }) }) }),
    }),
    serviceAccountName: { ...s("서비스 계정"), names: "serviceaccounts" },
    automountServiceAccountToken: b("API 토큰을 붙일지 (false 권장)"),
    restartPolicy: s("다시 시작", restart ?? ["Always", "OnFailure", "Never"]),
    securityContext: o("Pod 보안 설정", {
      runAsNonRoot: b("root 로 실행하지 않음"),
      runAsUser: n("사용자 ID"),
      runAsGroup: n("그룹 ID"),
      fsGroup: n("볼륨 파일의 그룹 ID"),
      seccompProfile: o("시스템 콜 제한", { type: s("종류", ["RuntimeDefault", "Localhost", "Unconfined"]) }),
    }),
    nodeSelector: { ...map("이 라벨이 있는 노드에만"), lab: "node" },
    tolerations: a("견딜 taint", { key: { ...s("키"), hint: "taintKey" }, operator: s("비교", ["Equal", "Exists"]), value: { ...s("값"), hint: "taintValue" }, effect: s("효과", ["NoSchedule", "PreferNoSchedule", "NoExecute"]), tolerationSeconds: n("NoExecute 일 때 버틸 초") }),
    affinity: o("배치 선호", { nodeAffinity: map("노드 조건"), podAffinity: map("함께 둘 Pod"), podAntiAffinity: map("떨어뜨릴 Pod") }),
    topologySpreadConstraints: a("고르게 퍼뜨리기", { maxSkew: n("허용할 차이"), topologyKey: s("기준 라벨", ["kubernetes.io/hostname", "topology.kubernetes.io/zone"]), whenUnsatisfiable: s("못 지킬 때", ["DoNotSchedule", "ScheduleAnyway"]), labelSelector: selector }),
    imagePullSecrets: a("이미지 받을 때 쓸 Secret", { name: { ...s("Secret 이름"), names: "secrets" } }),
    priorityClassName: { ...s("우선순위 클래스"), names: "priorityclasses" },
    runtimeClassName: { ...s("런타임 클래스 (gVisor, Kata 등)"), names: "runtimeclasses" },
    terminationGracePeriodSeconds: n("멈출 때 기다릴 초"),
    hostNetwork: b("노드 네트워크 (만들 수 없음)"),
    dnsPolicy: s("DNS", ["ClusterFirst", "Default", "None", "ClusterFirstWithHostNet"]),
  });
const template = (restart?: readonly string[]) => o("만들 Pod 의 틀", { metadata: o("Pod 의 라벨과 주석", { labels, annotations: map("주석") }), spec: podSpec(restart) });
const jobSpec = o("Job 의 내용", {
  template: template(["OnFailure", "Never"]),
  backoffLimit: n("다시 시도할 횟수"),
  completions: n("성공해야 할 Pod 수"),
  parallelism: n("동시에 실행할 Pod 수"),
  activeDeadlineSeconds: n("이 시간(초)이 지나면 멈춤"),
  ttlSecondsAfterFinished: n("끝난 뒤 지울 때까지 초"),
});
const peer = a("상대", { podSelector: selector, namespaceSelector: nsSelector, ipBlock: o("IP 범위", { cidr: s("CIDR"), except: l("뺄 범위") }) });
const npPorts = a("포트", { port: s("포트 번호나 이름"), endPort: n("범위 끝"), protocol: s("프로토콜", ["TCP", "UDP", "SCTP"]) });

const SPEC: Record<string, Field> = {
  Deployment: o("Deployment 의 내용", {
    replicas: n("Pod 수"),
    selector,
    template: template(["Always"]),
    strategy: o("바꾸는 방식", { type: s("방식", ["RollingUpdate", "Recreate"]), rollingUpdate: o("하나씩 바꾸기", { maxSurge: s("더 띄울 수 (예: 25%)"), maxUnavailable: s("멈춰도 될 수 (예: 0)") }) }),
    minReadySeconds: n("준비된 뒤 기다릴 초"),
    revisionHistoryLimit: n("남길 이전 ReplicaSet 수"),
    progressDeadlineSeconds: n("진행이 멈췄다고 볼 초"),
  }),
  StatefulSet: o("StatefulSet 의 내용", {
    replicas: n("Pod 수"),
    selector,
    serviceName: s("이름을 주는 Service"),
    template: template(["Always"]),
    volumeClaimTemplates: a("Pod 마다 만들 PVC", {
      metadata: o("PVC 이름", { name: s("이름") }),
      spec: o("PVC 의 내용", { accessModes: l("접근 방식", ["ReadWriteOnce", "ReadOnlyMany", "ReadWriteMany", "ReadWriteOncePod"]), storageClassName: { ...s("스토리지 클래스"), names: "storageclasses" }, resources: o("크기", { requests: o("요청", { storage: s("크기 (예: 1Gi)") }) }) }),
    }),
    podManagementPolicy: s("Pod 를 만드는 순서", ["OrderedReady", "Parallel"]),
    updateStrategy: o("바꾸는 방식", { type: s("방식", ["RollingUpdate", "OnDelete"]), rollingUpdate: o("하나씩", { partition: n("이 번호 이상만 바꿈"), maxUnavailable: s("멈춰도 될 수") }) }),
    persistentVolumeClaimRetentionPolicy: o("PVC 를 남길지", { whenDeleted: s("지울 때", ["Retain", "Delete"]), whenScaled: s("줄일 때", ["Retain", "Delete"]) }),
    minReadySeconds: n("준비된 뒤 기다릴 초"),
    revisionHistoryLimit: n("남길 이전 판 수"),
  }),
  DaemonSet: o("DaemonSet 의 내용", {
    selector,
    template: template(["Always"]),
    updateStrategy: o("바꾸는 방식", { type: s("방식", ["RollingUpdate", "OnDelete"]), rollingUpdate: o("하나씩", { maxUnavailable: s("멈춰도 될 수"), maxSurge: s("더 띄울 수") }) }),
    minReadySeconds: n("준비된 뒤 기다릴 초"),
    revisionHistoryLimit: n("남길 이전 판 수"),
  }),
  Job: jobSpec,
  CronJob: o("CronJob 의 내용", {
    schedule: s("실행 일정 (cron, 예: \"0 3 * * *\")"),
    timeZone: s("시간대", ["Asia/Seoul", "Etc/UTC"]),
    concurrencyPolicy: s("앞의 것이 아직 돌 때", ["Allow", "Forbid", "Replace"]),
    suspend: b("멈춤"),
    startingDeadlineSeconds: n("늦게 시작해도 될 초"),
    successfulJobsHistoryLimit: n("남길 성공한 Job 수"),
    failedJobsHistoryLimit: n("남길 실패한 Job 수"),
    jobTemplate: o("만들 Job 의 틀", { metadata: o("Job 의 라벨", { labels }), spec: jobSpec }),
  }),
  Pod: podSpec(),
  Service: o("Service 의 내용", {
    type: s("종류", ["ClusterIP", "NodePort", "LoadBalancer", "ExternalName"]),
    selector: { ...map("보낼 Pod 의 라벨 (키: 값)"), lab: "pod" },
    ports: a("포트", { name: s("이름"), port: n("Service 의 포트"), targetPort: s("Pod 의 포트 번호나 이름"), protocol: s("프로토콜", ["TCP", "UDP", "SCTP"]), nodePort: n("노드 포트 (30000-32767)"), appProtocol: s("앱 프로토콜", ["http", "https", "h2c", "grpc"]) }),
    clusterIP: s("클러스터 IP (None 이면 headless)", ["None"]),
    sessionAffinity: s("같은 Pod 로 보내기", ["None", "ClientIP"]),
    externalName: s("ExternalName 일 때 이름"),
    externalTrafficPolicy: s("밖에서 온 요청", ["Cluster", "Local"]),
    internalTrafficPolicy: s("안에서 온 요청", ["Cluster", "Local"]),
    publishNotReadyAddresses: b("준비되지 않은 Pod 도 알림"),
  }),
  NetworkPolicy: o("NetworkPolicy 의 내용", {
    podSelector: selector,
    policyTypes: l("다룰 방향", ["Ingress", "Egress"]),
    ingress: a("들어오는 것 허용", { from: peer, ports: npPorts }),
    egress: a("나가는 것 허용", { to: peer, ports: npPorts }),
  }),
  PodDisruptionBudget: o("PodDisruptionBudget 의 내용", {
    selector,
    minAvailable: s("남겨 둘 수 (예: 1, 50%)"),
    maxUnavailable: s("멈춰도 될 수 (예: 1)"),
    unhealthyPodEvictionPolicy: s("준비되지 않은 Pod 를 내보낼 때", ["IfHealthyBudget", "AlwaysAllow"]),
  }),
};

const API_VERSION: Record<string, string> = {
  Deployment: "apps/v1",
  StatefulSet: "apps/v1",
  DaemonSet: "apps/v1",
  Job: "batch/v1",
  CronJob: "batch/v1",
  Pod: "v1",
  Service: "v1",
  NetworkPolicy: "networking.k8s.io/v1",
  PodDisruptionBudget: "policy/v1",
};

function rootOf(kind: string): Field {
  const f: Record<string, Field> = { apiVersion: s("API 판", [API_VERSION[kind] ?? "v1"]), kind: s("종류", CREATE_KINDS), metadata };
  const spec = SPEC[kind];
  if (spec) f.spec = spec;
  return o("", f);
}

/**
 * 손으로 쓴 표에 스키마를 더한다. 같은 칸은 손으로 쓴 것(한국어 설명, 이름·라벨 추천)을 쓰고,
 * 표에 없는 칸은 스키마의 것을 뒤에 붙인다. 아무 키나 쓰는 map(라벨 추천 칸 등)은 스키마로 키를 정하지 않는다.
 */
export function mergeSchema(hand: Field | undefined, sch: SchemaField | undefined): Field {
  if (!sch) return hand ?? { t: "o", d: "" };
  if (!hand) {
    const f = sch.f ? Object.fromEntries(Object.entries(sch.f).map(([k, v]) => [k, mergeSchema(undefined, v)])) : undefined;
    return { t: sch.t, d: sch.d ?? "", ...(f ? { f } : {}), ...(sch.v?.length ? { v: sch.v } : {}), ...(sch.r?.length ? { r: sch.r } : {}) };
  }
  const out: Field = { ...hand };
  if (!out.v && sch.v?.length) out.v = sch.v;
  if (sch.r?.length) out.r = sch.r;
  const mapLike = hand.t === "o" && !hand.f && (hand.lab !== undefined || sch.f === undefined);
  if (!mapLike && (hand.f || sch.f) && (hand.t === sch.t || (hand.t === "o" && sch.t === "a") || (hand.t === "a" && sch.t === "o"))) {
    const keys = [...Object.keys(hand.f ?? {}), ...Object.keys(sch.f ?? {}).filter((k) => !hand.f?.[k])];
    out.f = Object.fromEntries(keys.map((k) => [k, mergeSchema(hand.f?.[k], sch.f?.[k])]));
  }
  return out;
}

const indentOf = (line: string) => line.length - line.trimStart().length;
const KEY = /^(\s*)(?:-\s+)?([\w./-]+):\s*(.*)$/;
const DASH = /^(\s*)-(?:\s+|$)/;
const blank = (line: string) => !line.trim() || line.trimStart().startsWith("#");

/** row 줄의 indent 자리에 있는 키의 경로. 목록 항목은 "[]" */
export function pathAt(lines: readonly string[], row: number, indent: number, inItem = false): string[] {
  const out: string[] = [];
  let need = indent;
  let eq = inItem; // 목록은 부모 키와 같은 들여쓰기에도 쓸 수 있다
  for (let i = row - 1; i >= 0; i--) {
    const line = lines[i] ?? "";
    if (blank(line)) continue;
    const at = indentOf(line);
    const dash = DASH.exec(line);
    if (dash) {
      const content = (dash[0] ?? "").length;
      const key = KEY.exec(line);
      if (content === need) {
        out.push("[]");
      } else if (content < need && key && !(key[3] ?? "").trim()) {
        out.push(key[2] ?? "", "[]");
      } else {
        continue;
      }
      need = at;
      eq = true;
      continue;
    }
    if (at < need || (eq && at === need)) {
      const key = KEY.exec(line);
      if (!key || (key[3] ?? "").trim()) return []; // 값이 있는 키 아래는 알 수 없다
      out.push(key[2] ?? "");
      need = at;
      eq = false;
    }
  }
  return out.reverse();
}

function lookup(root: Field, path: readonly string[]): Field | null {
  let cur: Field | null = root;
  for (const p of path) {
    if (!cur) return null;
    if (p === "[]") {
      if (cur.t !== "a") return null;
      cur = { t: "o", d: cur.d, f: cur.f ?? {} };
      continue;
    }
    cur = cur.f?.[p] ?? null;
  }
  return cur;
}

/** 같은 묶음에 이미 쓴 키 */
function siblings(lines: readonly string[], row: number, indent: number): Set<string> {
  const out = new Set<string>();
  const add = (line: string) => {
    const m = KEY.exec(line);
    if (m) out.add(m[2] ?? "");
  };
  const scan = (step: 1 | -1) => {
    for (let i = row + step; i >= 0 && i < lines.length; i += step) {
      const line = lines[i] ?? "";
      if (blank(line)) continue;
      const dash = DASH.exec(line);
      const at = dash ? (dash[0] ?? "").length : indentOf(line);
      if (dash && at === indent) {
        if (step === -1) add(line); // 이 항목의 첫 키
        return; // 다른 항목
      }
      if (at < indent) return;
      if (at === indent) add(line);
    }
  };
  scan(-1);
  scan(1);
  return out;
}

function keyApply(name: string, f: Field, indent: number): string {
  const pad = " ".repeat(indent + 2);
  if (f.t === "o" && f.f) return `${name}:\n${pad}`;
  if (f.t === "o") return `${name}:\n${pad}`;
  if (f.t === "a" || f.t === "l") return `${name}:\n${pad}- `;
  return `${name}: `;
}

const TYPE: Record<Field["t"], string> = { o: "", a: "목록", l: "목록", s: "", n: "숫자", b: "참/거짓" };

function quote(v: string): string {
  return /^[*&!|>%@`{[]|: |^(yes|no|on|off|null|~)$/i.test(v) || /^\d+(\.\d+)?$/.test(v) ? `"${v}"` : v;
}

/** 만들 리소스의 YAML 에서 커서 자리의 추천. 스키마를 쓸 수 있으면 손으로 쓴 표에 더해서 찾는다. */
export function suggestManifest(text: string, pos: number, hints: ManifestHints): CompleteResult | Promise<CompleteResult | null> | null {
  const kind = /^kind:\s*["']?(\w+)/m.exec(text)?.[1] ?? "";
  const apiVersion = /^apiVersion:\s*["']?([\w./-]+)/m.exec(text)?.[1] ?? "";
  const hand = rootOf(kind);
  if (!hints.schema || !kind || !apiVersion) return suggestIn(text, pos, hints, hand);
  return hints.schema(apiVersion, kind).then(
    (sch) => suggestIn(text, pos, hints, sch ? mergeSchema(hand, sch) : hand),
    () => suggestIn(text, pos, hints, hand),
  );
}

/** 라벨을 고를 곳: 어떤 라벨 묶음에서, 어떤 설명으로 */
interface LabelSource {
  at: string;
  pick: (f: ManifestFacts) => Record<string, readonly string[]>;
  key: string;
  value: string;
}

/**
 * NetworkPolicy 상대(from/to 의 한 항목) 안의 podSelector 라면, 같은 항목의 namespaceSelector 가 고른 네임스페이스.
 * 이름으로 고르면 그 이름들(쉼표), 다른 라벨이나 {} 이면 "*", namespaceSelector 가 없거나 상대 안이 아니면 "" (정책의 네임스페이스).
 */
export function peerSpaces(lines: readonly string[], row: number, indent: number): string {
  // 커서를 품은 podSelector
  let need = indent;
  let at = -1;
  let c = 0;
  for (let i = row - 1; i >= 0; i--) {
    const line = lines[i] ?? "";
    if (blank(line)) continue;
    const dash = DASH.exec(line);
    const ci = dash ? (dash[0] ?? "").length : indentOf(line);
    if (ci >= need) continue;
    need = ci;
    const key = KEY.exec(line)?.[2];
    if (key === "podSelector") {
      at = i;
      c = ci;
      break;
    }
    if (key === "from" || key === "to" || key === "spec") return "";
  }
  if (at < 0) return "";
  // 그 항목의 처음 (- 로 시작하는 줄)
  let start = at;
  for (; start >= 0; start--) {
    const line = lines[start] ?? "";
    if (blank(line)) continue;
    const dash = DASH.exec(line);
    if (dash && (dash[0] ?? "").length === c) break;
    if (indentOf(line) < c) return "";
  }
  if (start < 0) return "";
  const item = [lines[start] ?? ""];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (blank(line)) continue;
    const dash = DASH.exec(line);
    if ((dash && (dash[0] ?? "").length === c) || indentOf(line) < c) break;
    item.push(line);
  }
  const text = item.join("\n");
  if (!/namespaceSelector:/.test(text)) return "";
  const names = new Set<string>();
  for (const m of text.matchAll(/kubernetes\.io\/metadata\.name:\s*["']?([\w.-]+)/g)) if (m[1]) names.add(m[1]);
  const ex = /key:\s*["']?kubernetes\.io\/metadata\.name["']?\s*\n\s*operator:\s*In\s*\n\s*values:\s*(\[[^\]]*\]|(?:\n\s*-\s*[^\n]+)+)/.exec(text);
  for (const v of (ex?.[1] ?? "").replace(/[[\]]/g, "").split(/[,\n]/)) {
    const t = v.replace(/^\s*-\s*/, "").replace(/["']/g, "").trim();
    if (t) names.add(t);
  }
  return names.size ? [...names].join(",") : "*";
}

/** 값 목록 항목(- 값) 위에 있는 같은 조건의 key */
function exprKey(lines: readonly string[], row: number): string {
  for (let i = row - 1; i >= Math.max(0, row - 30); i--) {
    const line = lines[i] ?? "";
    const m = /^\s*(?:-\s+)?key:\s*["']?([\w./-]+)/.exec(line);
    if (m) return m[1] ?? "";
    if (/^\s*(?:-\s+)?matchExpressions:/.test(line)) return "";
  }
  return "";
}

function suggestIn(text: string, pos: number, hints: ManifestHints, root: Field): CompleteResult | Promise<CompleteResult | null> | null {
  const all = text.split("\n");
  const lines = text.slice(0, pos).split("\n");
  const row = lines.length - 1;
  const before = lines[row] ?? "";
  const lineStart = pos - before.length;
  const nsOf = () => hints.namespace || (/^\s+namespace:\s*["']?([\w.-]+)/m.exec(text)?.[1] ?? "");
  const facts = hints.facts;
  /** 라벨을 고를 곳. Pod 라벨은 상대의 namespaceSelector 가 고른 곳, 없으면 정책의 네임스페이스에서 */
  const source = (lab: "node" | "pod" | "ns", indent: number): LabelSource | null => {
    if (lab === "node") return { at: "", pick: (f) => f.nodeLabels, key: "노드 라벨", value: "노드에 있는 값" };
    if (lab === "ns")
      return {
        at: "",
        pick: (f) => ({ [NS_LABEL]: hints.namespaces.length ? hints.namespaces : (f.namespaceLabels?.[NS_LABEL] ?? []), ...Object.fromEntries(Object.entries(f.namespaceLabels ?? {}).filter(([k]) => k !== NS_LABEL)) }),
        key: "네임스페이스 라벨",
        value: "네임스페이스",
      };
    const at = peerSpaces(all, row, indent) || nsOf();
    if (!at) return null;
    const where = at === "*" ? "모든 네임스페이스" : at.split(",").join(", ");
    return { at, pick: (f) => f.podLabels, key: `${where} Pod 의 라벨`, value: `${where} Pod 에 있는 값` };
  };
  const labOf = (path: readonly string[], f: Field | null): "node" | "pod" | "ns" | null => (nsMatch(path) ? "ns" : f?.lab && !f.f ? f.lab : null);

  // 키: 값
  const kv = /^(\s*)(-\s+)?([\w./-]+):\s+(["']?)([^"'#]*)$/.exec(before);
  if (kv) {
    const contentIndent = (kv[1] ?? "").length + (kv[2] ?? "").length;
    const base = kv[2] ? [...pathAt(all, row, (kv[1] ?? "").length, true), "[]"] : pathAt(all, row, contentIndent);
    const key = kv[3] ?? "";
    const prefix = kv[5] ?? "";
    const quoted = (kv[4] ?? "") !== "";
    const from = pos - prefix.length;
    const wrap = (values: readonly string[], detail?: string): CompleteResult | null => {
      const opts = values.filter((v) => v.toLowerCase().startsWith(prefix.toLowerCase()) && v !== prefix);
      return opts.length ? { from, options: opts.map((v) => ({ label: v, apply: quoted ? v : quote(v), ...(detail ? { detail } : {}) })) } : null;
    };
    if (nsMatch(base) && key === NS_LABEL && (hints.namespaces.length || !facts)) return wrap(hints.namespaces, "네임스페이스");
    const parent = lookup(root, base);
    const lab = labOf(base, parent);
    if (lab && facts) {
      const src = source(lab, contentIndent);
      if (!src) return null;
      return facts(src.at).then((f) => wrap(src.pick(f)[key] ?? [], src.value), () => null);
    }
    const field = lookup(root, [...base, key]);
    if (!field) return null;
    if (base.length === 1 && base[0] === "metadata" && key === "namespace") return hints.edit ? null : wrap(hints.namespaces, "네임스페이스");
    if (field.names && hints.names) {
      if (NAME_SOURCES[field.names].cluster) return hints.names("", field.names, prefix).then((names) => wrap(names, "클러스터에 있는 것"), () => null);
      const ns = nsOf();
      if (!ns) return null;
      return hints.names(ns, field.names, prefix).then((names) => wrap(names, "이 네임스페이스에 있는 것"), () => null);
    }
    if ((field.hint === "podKey" || field.hint === "nsKey") && facts) {
      const src = source(field.hint === "nsKey" ? "ns" : "pod", contentIndent);
      if (!src) return null;
      return facts(src.at).then((f) => wrap(Object.keys(src.pick(f)), src.key), () => null);
    }
    if (field.hint && facts) {
      const hint = field.hint;
      return facts(nsOf()).then((f) => {
        switch (hint) {
          case "taintKey":
            return wrap([...new Set(f.taints.map((t) => t.key))], "노드의 taint");
          case "taintValue":
            return wrap([...new Set(f.taints.flatMap((t) => (t.value ? [t.value] : [])))], "노드의 taint 값");
          case "image":
            return wrap(f.images, "돌고 있는 이미지");
          default:
            return null;
        }
      }, () => null);
    }
    return field.v ? wrap(field.v) : null;
  }

  // - 값 (값 목록의 항목)
  const item = /^(\s*)-\s+(["']?)([\w./*-]*)$/.exec(before);
  if (item) {
    const indent = (item[1] ?? "").length;
    const path = pathAt(all, row, indent, true);
    const field = lookup(root, path);
    const prefix = item[3] ?? "";
    const quoted = (item[2] ?? "") !== "";
    const from = pos - prefix.length;
    // 조건(matchExpressions)의 값: 같은 조건의 key 에 맞는 라벨 값
    if (path.length >= 3 && path[path.length - 1] === "values" && path[path.length - 3] === "matchExpressions" && facts) {
      const key = exprKey(all, row);
      const sel = path.slice(0, -3);
      const src = key ? source(sel[sel.length - 1] === "namespaceSelector" ? "ns" : "pod", indent) : null;
      if (!src) return null;
      return facts(src.at).then((f) => {
        const opts = (src.pick(f)[key] ?? []).filter((v) => v.toLowerCase().startsWith(prefix.toLowerCase()) && v !== prefix);
        return opts.length ? { from, options: opts.map((v) => ({ label: v, apply: quoted ? v : quote(v), detail: src.value })) } : null;
      }, () => null);
    }
    if (field?.t === "l" && field.v) return { from, options: field.v.filter((v) => v.startsWith(prefix)).map((v) => ({ label: v })) };
    if (field?.t === "a" && field.f) return { from, options: keyOptions(field.f, new Set(), indent + 2, prefix, field.r) };
    return null;
  }

  // 키를 쓰는 자리
  const key = /^(\s*)([\w./-]*)$/.exec(before);
  if (key) {
    const indent = (key[1] ?? "").length;
    const prefix = key[2] ?? "";
    const path = pathAt(all, row, indent);
    if (indent > 0 && path.length === 0) return null;
    if (hints.edit && path.length === 0) return null;
    const from = lineStart + indent;
    const field = lookup(root, path);
    const lab = labOf(path, field);
    if (lab) {
      const used = siblings(all, row, indent);
      const only: CompleteResult | null = lab === "ns" && NS_LABEL.startsWith(prefix) && !used.has(NS_LABEL) ? { from, options: [{ label: NS_LABEL, detail: "네임스페이스 이름으로 고르기", apply: `${NS_LABEL}: ` }] } : null;
      if (!facts) return only;
      const src = source(lab, indent);
      if (!src) return null;
      return facts(src.at).then(
        (f) => {
          const keys = Object.keys(src.pick(f)).filter((k) => !used.has(k) && k.toLowerCase().startsWith(prefix.toLowerCase()));
          return keys.length ? { from, options: keys.map((k) => ({ label: k, detail: k === NS_LABEL ? "네임스페이스 이름으로 고르기" : src.key, apply: `${k}: ` })) } : null;
        },
        () => only,
      );
    }
    if (!field?.f) return null;
    const fields = hints.edit && path.length === 1 && path[0] === "metadata" ? Object.fromEntries(Object.entries(field.f).filter(([k]) => EDIT_METADATA.has(k))) : field.f;
    return { from, options: keyOptions(fields, siblings(all, row, indent), indent, prefix, field.r) };
  }
  return null;
}

function keyOptions(fields: Record<string, Field>, used: ReadonlySet<string>, indent: number, prefix: string, required?: readonly string[]): Suggestion[] {
  const must = new Set(required ?? []);
  return Object.entries(fields)
    .filter(([name]) => !used.has(name) && name.toLowerCase().startsWith(prefix.toLowerCase()))
    .map(([name, f]) => ({ label: name, detail: [must.has(name) ? "필수" : "", f.d, TYPE[f.t]].filter(Boolean).join(" · "), apply: keyApply(name, f, indent) }));
}
