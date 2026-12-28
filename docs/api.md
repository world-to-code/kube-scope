# KubeScope HTTP API (v1)

백엔드의 HTTP 포트(8080)에서 `/api/v1` 아래로 제공하는 JSON API 다. 저장된 기록을 읽는 조회가 대부분이고, 권한 관리(`/access/*`)와 채널(`/channels/*`)은 KubeScope 의 DB 만 바꾼다.
클러스터의 지금 값을 읽거나 클러스터를 바꾸는 것은 따로 실행하는 부품 `live`(`/api/v1/live/*`)만 한다. 그 밖에 `/api` 밖의 주소가 둘 있다: 알림과 챗봇이 글을 넣는 `/hooks/*`, AI 에이전트가 읽는 `/mcp` (맨 아래).

- 시간은 모두 RFC 3339 UTC 문자열이다 (`2026-11-30T10:39:39Z`).
- `at` 을 받는 엔드포인트는 "그 시각의 상태" 를 돌려준다. 없으면 지금이다. 응답의 `at` 은 실제로 쓴 시각이다.
- 목록은 `limit`(기본 100, 최대 500)과 `cursor` 로 넘긴다. 응답의 `nextCursor` 가 `null` 이면 끝이다.
- 오류는 HTTP 상태 코드와 `{"error": {"code": "bad_request", "message": "..."}}`.
- 클러스터 범위 리소스(Node, PersistentVolume, Namespace)의 `namespace` 는 빈 문자열이다. 질의에서 빈 네임스페이스만 고르려면 `namespace=_cluster`.

## 묶어서 묻기 GET /api/v1/batch?q=&q=

조회 여러 개를 요청 하나로 보낸다. `q` 는 `/api/v1` 아래의 경로와 질의(`/resources?kind=Pod`)이고 32개까지다. 저장된 기록을 읽는 조회만 된다. 권한 관리, 채널, `live` 는 묶지 않는다(404).

응답은 `text/event-stream` 이고 끝난 것부터 `data: {…}` 로 하나씩 온다. 느린 조회가 다른 답을 붙잡지 않는다.

```ts
{ i: number; status: number; body: unknown }   // i 는 q 의 순서, body 는 따로 물었을 때와 같다 (오류 모양도)
```

볼 수 있는 범위는 묶음마다 한 번 정해 안의 조회가 함께 쓴다. 로그인이 없거나 등록되지 않은 사람이면 묶음 전체가 401, 403 이다. `q` 가 없거나 너무 많으면 400.

## 공통 타입

```ts
type Status = "healthy" | "degraded" | "error" | "pending" | "terminating" | "unknown";
// unknown: 건강 신호가 없는 종류(ConfigMap, Service, Endpoints, EndpointSlice, CronJob, Ingress, ServiceAccount, LimitRange, PriorityClass, StorageClass, IngressClass).
// Node 는 Ready 가 False 거나 Unknown(노드가 꺼짐, kubelet 이 멈춤)이면 error, 메모리·디스크·PID 가 부족하면 degraded 다.
// ResourceQuota 는 가장 많이 찬 항목이 90% 이상이면 degraded(QuotaNearlyFull), 한도에 닿으면 degraded(QuotaExhausted) 다. 한도 0 인 항목은 뺀다.
// 대상 Pod 가 없는 PodDisruptionBudget, 멈춰 둔 InferenceService, 실패로 끝난 Workflow(지난 결과)도 unknown 이다. 문제로 세지 않는다.

type Kind = "Pod" | "Deployment" | "ReplicaSet" | "StatefulSet" | "DaemonSet" | "Job" | "CronJob"
  | "Service" | "Endpoints" | "EndpointSlice" | "Ingress" | "ConfigMap"
  | "PersistentVolumeClaim" | "PersistentVolume" | "Node"
  // 아래는 에이전트에서 켰을 때만 온다 (KUBESCOPE_EXTRA_RESOURCES). Application 은 Argo CD, Gateway·HTTPRoute 는 Gateway API
  | "Application" | "HorizontalPodAutoscaler" | "Gateway" | "HTTPRoute" | "Namespace" | "ServiceAccount"
  | "PodDisruptionBudget" | "ResourceQuota" | "LimitRange" | "PriorityClass" | "StorageClass" | "VolumeAttachment"
  | "IngressClass" | "GatewayClass" | "GRPCRoute"
  // 오퍼레이터: CloudNativePG 의 Cluster, KServe, cert-manager, Argo Workflows
  | "Cluster" | "InferenceService" | "Certificate" | "Workflow"
  // 생태계 프로젝트의 종류 (렌즈 표 internal/lens/lenses.json). 다른 종류와 Kind 가 같으면 그룹을 붙인다
  // (예: "Gateway.networking.istio.io", "Service.serving.knative.dev", "AuthorizationPolicy.security.istio.io")
  | LensKind;

interface ResourceRef { uid: string; kind: Kind; namespace: string; name: string; }

interface Resource extends ResourceRef {
  status: Status;
  reason: string;            // 상태의 이유 (CrashLoopBackOff, Pending ...). 없으면 ""
  observedAt: string;        // 마지막으로 기록된 변화의 시각. 상태는 그대로이고 내용만 바뀌어도 새로워진다. 문제가 시작된 시각은 /problems/context 의 since
  firstSeenAt: string;       // 이 리소스를 처음 본 시각
  owner: ResourceRef | null; // 직속 소유자 (controller ownerReference). 수집되지 않은 종류면 null
  summary: Summary | null;   // 표의 열로 쓰는 종류별 요약. 읽을 것이 없으면 null
}

// 해당하는 필드만 온다 (나머지는 키 자체가 없다). 예전에 수집된 관측에는 createdAt, images 가 없을 수 있다.
interface Summary {
  createdAt?: string;        // 쿠버네티스가 만든 시각 (나이). 없으면 firstSeenAt 을 대신 쓴다
  // Pod: 준비된 컨테이너 수 / 컨테이너 수. Deployment·ReplicaSet·StatefulSet·DaemonSet: 준비된 파드 / 원하는 파드.
  // EndpointSlice: 준비된 엔드포인트 / 전체
  ready?: number; desired?: number;
  upToDate?: number; available?: number;        // Deployment, DaemonSet
  restarts?: number; node?: string; ip?: string; images?: string[];   // Pod (restarts 는 컨테이너 합)
  phase?: string;                               // Pod, PersistentVolumeClaim, PersistentVolume
  succeeded?: number; failed?: number; completedAt?: string;          // Job
  lastSchedule?: string;                        // CronJob
  type?: string; clusterIP?: string;            // Service
  ports?: string[];                              // Service: "80→8080", "80:30080", "53/UDP". 선택자가 있으면 ready / desired = 준비된 엔드포인트 / 전체 (자기 EndpointSlice 합)
  storageClass?: string; volume?: string;       // PersistentVolumeClaim (volume = PV 이름)
  claim?: string;                               // PersistentVolume ("네임스페이스/PVC 이름")
  pods?: number;                                 // PersistentVolumeClaim 을 쓰는 Pod 수
  cpu?: string; memory?: string;                // Node (allocatable, 쿠버네티스 수량 표기 그대로: "8", "29336340Ki")
  keys?: number;                                // ConfigMap 의 키 수
  min?: number; max?: number; target?: string;  // HorizontalPodAutoscaler (target = "종류/이름", ready = 지금 개수, desired = 원하는 개수)
  metric?: string;                              // HorizontalPodAutoscaler 첫 목표 ("cpu 70%"). 지금 측정값은 자주 바뀌어 저장하지 않는다
  routes?: number;                              // Gateway 에 붙은 경로 수 (type = GatewayClass, ip = 첫 주소)
  hosts?: string[]; gateways?: string[]; backends?: string[]; // HTTPRoute·GRPCRoute (gateways = "네임스페이스/이름", backends = "이름:포트 비율%", 비율은 한 규칙에 백엔드가 여럿일 때만). phase 는 Namespace, Workflow 에도 온다
  // type 은 StorageClass(프로비저너), IngressClass·GatewayClass(컨트롤러), Ingress(IngressClass)에도, hosts 는 Ingress·GRPCRoute 에도,
  // node·volume 은 VolumeAttachment 에도, ready·desired 는 PodDisruptionBudget(정상/필요)·Cluster(인스턴스)에도 온다.
  // 한 종류에만 쓰는 값. PodDisruptionBudget: allowed, minAvailable, maxUnavailable. ResourceQuota: tightest, percent(한도에 가장
  // 가까운 항목과 사용률). PriorityClass: value, preemption, default. StorageClass: reclaim, binding, default. IngressClass: default.
  // Cluster: primary. Certificate: notAfter. Workflow: progress.
  // 렌즈 종류: 렌즈 표의 columns 의 key(경로, 예: "spec.hosts[]")가 키이고, 값은 글이다 (목록은 ", " 로, map 은 "키=값").
  extra?: Record<string, string>;
}

interface KubeEvent {
  id: string;
  ts: string;                // 가장 최근 발생 시각
  firstTs: string | null;
  count: number;             // 같은 Event 의 반복 횟수
  severity: "INFO" | "WARN";
  reason: string;            // BackOff, FailedScheduling, Killing ...
  message: string;
  component: string;         // 보고한 컨트롤러
  object: ResourceRef;       // 대상 리소스. uid 가 수집된 리소스와 맞지 않을 수 있다 (수집하지 않는 종류)
}
```

## 여러 클러스터 `?cluster=`

`/api/v1/` 의 조회(권한 관리 `/access/*` 와 로그인 `/auth/*` 를 뺀 것)는 모두 `cluster` 를 받는다. 없으면 이 KubeScope 가 설치된 클러스터다.
다른 클러스터는 등록돼 있어야 하고(`/access/clusters`), 지금은 최고 관리자만 고를 수 있다. 그 밖은 `404 cluster_not_found`.
`/live/*` 는 이 클러스터에만 닿는다. 다른 클러스터의 `cluster` 를 붙이면 `404 cluster_not_found` 로 거절한다.

## GET /api/v1/meta

```ts
{ clusterId: string; oldest: string | null; newest: string | null; retentionDays: number;
  kinds: Kind[]; namespaces: string[]; usageMaxMinutes: number; nodeHistory: boolean;
  local: boolean; }  // local: 이 KubeScope 가 설치된 클러스터인지 (아니면 live 기능이 없다)
```
`oldest`~`newest` 가 시간 여행이 가능한 범위다.

## GET /api/v1/namespaces?at=

```ts
{ at: string; items: Array<{
    namespace: string;                 // "" = 클러스터 범위
    total: number;
    byStatus: Record<Status, number>;
    worst: Status;                     // error > degraded > pending > terminating > healthy > unknown
    warnings: number;                  // at 직전 1시간의 WARN 이벤트 수(반복 포함하지 않은 건수)
}> }
```

## GET /api/v1/resources?namespace=&kind=&status=&q=&label=&annotation=&image=&node=&at=&limit=&cursor=

`kind`, `status` 는 쉼표로 여러 개. `q` 는 이름 부분 일치. 정렬: 상태 나쁜 순 → 종류 → 이름.

에이전트가 모은 상태로 거르는 조건 (모두 맞아야 나오고, 과거 시점에서도 된다):

| 질의 | 뜻 |
|---|---|
| `label` | 라벨 선택자, kubectl `-l` 과 같다: `app=web,tier!=db`, `env in (prod,stage)`, `canary`, `!canary` |
| `annotation` | 쉼표로 여러 개: `key`, `!key`, `key=value`, `key!=value`. 값에 `*` 가 있으면 아무 글자로 보고 대소문자를 가리지 않는다 |
| `image` | 컨테이너 이미지에 든 글자 (Pod 와 워크로드의 Pod 템플릿) |
| `node` | Pod 가 뜬 노드 이름에 든 글자. Pod 만 나온다 |

틀린 선택자는 400. 어노테이션은 에이전트가 싣는 것만 있다 (Secret·ServiceAccount·RBAC 등의 어노테이션과 `last-applied-configuration` 은 없다).

화면의 검색 칸은 낱말마다 이 조건으로 바꾼다: `app=web` 과 `l:<선택자>` 는 `label`, `a:<조건>` 은 `annotation`, `image:` 와 `node:` 는 그대로, 나머지는 이름.

```ts
{ at: string; items: Resource[]; nextCursor: string | null; total: number }
```

`ancestors=1` 이면 `ancestors: Record<uid, ResourceRef[]>` 가 붙는다: 이 쪽에 없는 직속 소유자마다 그 위의 소유자들(직속부터). 문제인 Pod 를 최상위 워크로드로 묶을 때 쓴다.

## GET /api/v1/resources/counts?namespace=&kind=&at=

종류마다의 수. `/resources` 와 같은 조건으로 거른다. `kind` 로 고른 종류는 하나도 없어도 0 으로 나온다. `problems` 는 `error`, `degraded`, `pending` 의 수.

```ts
{ at: string; items: Record<Kind, { total: number; problems: number }> }
```

## GET /api/v1/resources/{uid}?at=

```ts
{ at: string;
  resource: Resource & { resourceVersion: string; deleted: boolean; truncated: boolean;
                         detail: unknown };  // 수집한 status/spec 일부 (종류마다 다름, 표시용)
  owners: Resource[];      // 직속 소유자부터 최상위까지
  children: Resource[];    // 이 리소스가 소유한 것 (at 시점에 살아 있는 것, 최대 200)
  related: Array<{ type: EdgeType; direction: "out" | "in"; resource: Resource }>; // 소유 외의 관계
  history: Array<{ observedAt: string; change: "Created" | "Updated" | "Deleted";
                   status: Status; reason: string }>;  // 최근 200개, 최신순
  events: KubeEvent[];     // 최근 100개, 최신순
}
```
없는 uid 는 404. `at` 이전에 지워진 리소스는 `deleted: true` 로 마지막 상태를 돌려준다.

종류마다의 설정 (2026-12-01 부터. 바뀌지 않은 리소스도 에이전트가 다시 뜨면 채워진다):

- EndpointSlice, Endpoints: `ports`, `endpoints[]` (`addresses`, `ready`, `serving`, `terminating`, `nodeName`, `target` {kind, namespace, name, uid}). 50개까지이고 나머지는 `endpointsOmitted` 에 개수만 있다.
- Service 는 포트와 트래픽 정책, 워크로드는 교체 방식, 선택자와 `spec.template` (만들 Pod), Job 과 CronJob 은 실행 설정과 `spec.template`, PVC 와 PV 는 용량과 접근 방식.
- 컨테이너는 포트와 상태 검사까지다. env, command, args, 마운트 경로, 검사의 명령과 헤더와 쿼리는 수집하지 않는다. Secret 이 들어갈 수 있는 볼륨은 개수만 `otherVolumes` 에 있다.
- 너무 커서 이 설정을 뺐으면 `detailOmitted: true`. 상태는 남는다.
- 권한을 쓸 때는 볼 수 없는 대상을 뺀다: 엔드포인트의 `target` 과 `hostname` (`targetHidden: true`), 볼륨의 `source` (`sourceHidden: true`), `targets`, `spec.uses` 의 이름. 없는 것과 볼 수 없는 것은 구분하지 않는다.

`resource.detail` 은 에이전트가 수집한 필드다 (종류마다 다르고, 옛 관측에는 없는 필드가 있다). 모든 종류에 공통인 것:

```ts
{ createdAt?: string;
  meta?: { labels?: Record<string,string>;        // 최대 60개
           annotations?: Record<string,string>;   // 최대 40개, 값은 300자에서 "…" 로 자른다. last-applied-configuration 은 없다
           annotationsDropped?: true;             // 너무 커서 어노테이션을 덜어 냈다
           finalizers?: string[] };
  managers?: Array<{ manager: string; operation: "Apply" | "Update"; time: string }>;  // 내용을 바꾼 도구, 최신순 5개
  spec?: {...}; status?: {...} }
```

종류별로 눈여겨볼 것:
- Pod — `spec`: `nodeName`, `serviceAccountName`, `priorityClassName`, `nodeSelector`, `tolerations[{key,operator,value,effect,tolerationSeconds}]`,
  `affinity`(원본, 4KB 넘으면 `affinityOmitted: true`), `containers[{name,image,resources:{requests,limits}}]`.
  `status`: `phase`, `podIP`, `hostIP`, `qosClass`, `startTime`, `conditions[{type,status}]`, `containerStatuses`. `uses{persistentVolumeClaims[],configMaps[]}`(쓰는 것의 이름만). env 의 값·args·마운트 경로는 수집하지 않는다.
  `scheduling{requests,hostPorts,topologySpread,resourceClaims,schedulingGates}`: `requests` 는 초기화 컨테이너·사이드카·overhead 까지 계산한 Pod 전체의 요청량이고, 읽지 못하면 없다.
- Node — `spec`: `taints[{key,value,effect}]`, `unschedulable`. `status`: `allocatable`, `capacity`, `nodeInfo{kubeletVersion,osImage,kernelVersion,containerRuntimeVersion,architecture,operatingSystem}`, `addresses[{type,address}]`, `conditions[{type,status,reason}]`.
- Application(Argo CD) — `spec.source{repoURL,path,targetRevision,chart}`, `status{sync,revision,health,operation,history[],resources[]}`.
- ConfigMap 은 키 이름만, Secret 은 수집하지 않는다. ConfigMap 의 값이 바뀌면 그 관측에만 바뀌거나 생기거나 없어진 키의 이름이 `changedKeys` 로 실린다 (50개까지, 더 있으면 `changedKeysMore: true`). 값과 해시는 싣지 않는다. 값만 바뀐 것은 ConfigMap 하나마다 잇따라 10번까지, 그 뒤로는 1분에 한 번만 남는다.

## YAML 추천의 값 GET /api/v1/manifest-hints?namespace=

YAML 편집기의 추천이 쓰는 지금 클러스터의 값이다. 보는 사람이 볼 수 있는 노드와 Pod 에서만 모은다.

- `nodeLabels`: 노드 라벨의 키 → 값 목록. 많이 쓰인 순으로 키 100개, 키마다 값 20개까지.
- `taints`: 노드의 taint (`key`, `value`, `effect`), 50개까지.
- `podLabels`: `namespace` 에 적은 네임스페이스 Pod 의 라벨 (셀렉터 추천). 쉼표로 여럿을 적을 수 있고 `*` 는 모든 네임스페이스다. 주지 않으면 비어 있다.
- `namespaceLabels`: 네임스페이스의 라벨 (`namespaceSelector` 추천).
- `images`: 돌고 있는 Pod 의 이미지(저장소:태그), 200개까지.

## 배정 설명 GET /api/v1/resources/{uid}/scheduling

`?at=`. Pod 만 (아니면 400). 그 시각의 상태로 노드마다 조건을 **다시 계산한다**. 스케줄러의 판단 기록이 아니고 점수는 없다. 이미 배정된 Pod 는 자기 요청량을 빼고 계산한다.

```ts
{ at: string;
  nodes: Array<{ node: ResourceRef; current: boolean; result: Result;
                 checks: Array<{ code: "cordon" | "taint" | "nodeSelector" | "nodeAffinity" | "resources" | "data"; result: Result; detail: string }> }>;
  partial: boolean;        // 볼 수 없는 노드가 있을 수 있다
  notChecked: string[] }   // 이 Pod 에 있지만 계산하지 않은 조건
type Result = "excluded" | "unknown" | "passed";
```

- `excluded` 는 확실할 때만 쓴다. `passed` 는 확인한 조건에서 제외할 이유를 찾지 못했다는 뜻이다.
- 남은 양은 볼 수 있는 Pod 의 요청량만 빼서 구한다. 실제보다 크게 나올 수는 있어도 작게 나오지는 않으므로 부족하다는 판단은 맞다. 모르는 Pod 가 있으면 부족하지 않을 때 `unknown` 이다. 실행 중에 요청량을 바꾼 Pod(in-place resize)는 spec 의 값만 쓴다.
- Pod 사이의 조건(affinity, 분산), 볼륨, hostPort, 장치 할당, 선점은 계산하지 않는다.

## 요청이 가는 길 GET /api/v1/resources/{uid}/paths

`?at=`. Service 만 (아니면 400). 그 시각의 생태계 리소스 설정으로 이 Service 로 들어오는 길을 모은다. 실제로 오간 요청이 아니라 설정에서 읽은 길이다.

```ts
{ at: string;
  service: ResourceRef;
  pods: number;                 // Service 셀렉터가 고른 돌고 있는 Pod
  entries: Array<{
    via: ResourceRef[];         // 입구(Istio Gateway 등). 비면 클러스터 안의 요청
    route: ResourceRef;         // 경로 규칙(VirtualService, HTTPRoute, Ingress 등)
    hosts: string[]; match: string[]; timeout?: string; retries?: string;
    splits: Array<{ subset?: string; weight?: number; pods?: number }> }>;
  rules: Array<{ ref: ResourceRef; tls?: string; outlier?: string;
                 subsets: Array<{ name: string; labels: Record<string, string>; pods: number }> }>;
  watchers: ResourceRef[] }     // ServiceMonitor 처럼 지표를 모으는 것
```

- 경로 규칙은 이 Service 로 `routes` 선을 긋는 것이고, 입구는 그 경로 규칙으로 `routes` 선을 긋는 것이다.
- 나눔은 VirtualService 의 목적지마다 남긴 줄(`spec.http[].route[]{destination.host,destination.subset,weight}`)에서 이 Service 로 가는 것만 고른다. 판별 Pod 수는 대상 규칙의 판 라벨로 센다.
- 대상 규칙은 이 Service 를 `refers` 로 가리키는 경로 역할의 렌즈 종류다(DestinationRule).

## 로그인 /api/v1/auth/*

로그인 방식은 **하나만** 쓴다. 사용자, 그룹, 권한은 방식과 관계없이 그대로이고 로그인 수단만 따로 저장한다.

| 방식 | 환경 변수 |
|---|---|
| 없음 | 아무것도 주지 않는다 |
| 자체 로그인 | `AUTH_LOCAL=true`, `PUBLIC_URL` |
| OIDC | `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_ALLOWED_GROUP`, `PUBLIC_URL`. `AUTH_LOCAL=true` 가 함께 있어도 자체 로그인은 꺼진다 |

일부만 있으면 백엔드가 시작하지 않는다. OIDC 설정이 일부 빠졌다고 자체 로그인으로 대신하지 않는다. 방식을 바꾸면 다른 방식의 세션은 바로 쓸 수 없고, 사용자마다 새 초대 링크로 로그인 수단을 만든다.

최고 관리자의 링크는 백엔드 Pod 안에서 명령으로 만든다: `/app root-link [ID]`. 최고 관리자가 없으면 만들고, 있으면 그 사람의 기존 로그인 수단과 세션을 없앤 뒤 새 링크를 준다 (1시간, 한 번). OIDC 와 자체 로그인 모두 쓸 수 있다. 값은 표준 출력에만 나온다.

켜면 `/healthz`, `/readyz`, `/metrics` 와 로그인·로그아웃·`/auth/me`·계정 만들기(`setup`) 말고는 모두 세션이 필요하다. 세션이 없으면 401 `unauthenticated`, 세션을 확인하지 못하면 503 `auth_unavailable`.

- `GET /auth/me` → `{ enabled: boolean; method: "" | "oidc" | "local"; user: { name: string; groups: string[]; expiresAt: string } | null }`
- (OIDC) `GET /auth/login?next=/경로` → IdP 로 이동 (Authorization Code + PKCE). `next` 는 이 사이트의 화면 경로만 받는다.
- (OIDC) `GET /auth/callback` → 성공하면 `next` 로, 실패하면 `/?login=denied|expired|failed|unavailable` 로 이동한다.
- `POST /auth/logout` → 204. `Origin` 이 `PUBLIC_URL` 과 같아야 한다. KubeScope 세션만 끝내고 IdP 의 로그인은 그대로 둔다.
- 세션은 8시간이고 늘어나지 않는다. 그룹은 로그인한 때의 ID 토큰 `groups` 값이며, 바뀐 그룹은 다시 로그인해야 적용된다.

자체 로그인 (`POST /auth/local/*`, 성공하면 204). `Origin` 이 `PUBLIC_URL` 과 같아야 한다.

- `login` `{ login, password }`. 틀린 비밀번호, 없는 아이디, 사용 중지된 사용자는 똑같이 401 `bad_login`.
- `setup` `{ token, login, password }` — 초대받은 사람이 아이디와 비밀번호를 정하고 바로 로그인한다. 쓸 수 없는 초대는 404, 이미 쓰는 아이디는 409 `login_taken` (쓸 수 있는 초대가 있을 때만 알 수 있다).
- `password` `{ current, password }` — 자기 비밀번호를 바꾼다. 모든 세션이 끝나고 요청한 브라우저만 다시 로그인된다.
- 비밀번호는 15~128자이고 Argon2id 해시만 저장한다. 글자 종류는 강제하지 않지만, 거의 같은 글자이거나 아이디가 들어간 것은 받지 않는다. 유출된 비밀번호 목록과는 비교하지 않는다.
- 아이디마다 다섯 번째 시도부터 30초, 1분, 2분 … 최대 15분 동안 막고 429 를 준다. 없는 아이디도 같다. 비밀번호를 확인하기 전에 세므로 동시에 보내도 더 시도할 수 없다. 누군가 일부러 틀려서 다른 사람의 로그인을 막을 수는 있다. 앞선 실패 횟수는 다음 로그인의 감사 기록에 남는다.
- 해시 계산은 동시에 두 개까지만 하고, 3초 넘게 기다리면 503 `busy`.
- 2단계 인증은 없다. 필요하면 OIDC 를 쓴다.

### 권한

로그인을 켜면 모든 조회가 **KubeScope 권한**(아래 `/access/*`)을 따른다. 볼 수 없는 것은 목록·관계·개수·차트에서 모두 빠지고, 상세는 없는 리소스와 똑같이 404 다. 권한은 요청할 때마다 새로 읽으므로 거두면 다음 요청부터 적용된다.

| 권한 | 보이는 것 |
|---|---|
| `resource.view` | 지금 상태, 관계, 노드 사용량, 전체 종류의 항목 |
| `resource.history` | 1분보다 오래된 시점의 상태, 지워진 리소스, 변화, 재연 (`resource.view` 포함) |
| `resource.events` | 그 리소스의 Event (`resource.view` 포함) |
| `configmap.keys.view` | ConfigMap 의 키 이름. 없으면 키와 키의 수를 뺀다. 뺀 키가 있으면 `keysHidden: true` |
| `pod.metrics` | Pod 의 CPU·메모리 사용량 (`resource.view` 포함) |

실시간 조회와 변경의 권한(`pod.logs`, `resource.yaml.view`, `configmap.values.view`, `secret.view`, `secret.values.view`, `workload.restart`, `workload.scale`, `node.cordon`, `node.drain`, `node.logs`, `configmap.values.edit`, `resource.patch`, `resource.create`, `resource.delete`, `pod.exec`)은 아래 `/live/*` 의 엔드포인트마다 적는다. 모든 권한의 목록은 `internal/backend/access/catalog.go` 의 `Catalog` 다.

- 등록되지 않았거나 사용 중지된 계정은 403 `not_registered`, 권한을 확인하지 못하면 503 `authz_unavailable`.
- Event 에는 대상의 API 그룹이 없다. 자세히 수집하는 종류는 종류 이름으로 맞추고(다른 API 그룹의 이름이 같은 종류와 구별하지 못한다), 나머지는 모든 종류의 `resource.events` 권한이 있어야 보인다.
- Pod 를 볼 수 있으면 그 Pod 가 쓰는 ConfigMap·PVC 의 이름도 보인다. Event 의 문장에 다른 리소스나 키의 이름이 들어 있을 수 있다.
- 변화와 Event 에 붙는 소유자의 이름은 그 소유자를 `resource.view` 로 볼 수 있을 때만 나온다 (이미 지워진 소유자 포함).
- `/security` 는 Pod 와 모든 정책 종류를 클러스터 전체에서 볼 수 있어야 한다 (과거 시점은 이력까지). 아니면 403.
- **RBAC(Role, ClusterRole, RoleBinding, ClusterRoleBinding)은 최고 관리자만 본다.** 어떤 권한을 받아도 목록, 변화, Event, 타임라인의 개수, 전체 종류에 나오지 않는다. 누가 무엇을 할 수 있는지 적혀 있어 상위 권한이 드러나기 때문이다.
- 과거 기록도 **지금** 권한으로 판단한다.

`AUTHZ_KUBERNETES=true` 를 주면 쿠버네티스 RBAC 도 함께 본다. **둘 다** 허용해야 보인다. 백엔드가 종류(와 네임스페이스)마다 `list` 할 수 있는지 `SubjectAccessReview` 로 묻는다.

- 로그인 방식과 관계없이 `system:serviceaccount:<KUBE_IDENTITY_NAMESPACE>:u-<KubeScope 사용자 ID>` 와 그 ServiceAccount 가 자동으로 속하는 그룹(`system:serviceaccounts`, `system:serviceaccounts:<네임스페이스>`, `system:authenticated`)으로 묻는다. 지금 값을 읽을 때와 같은 신원이라 바인딩 하나로 둘 다 정해진다. IdP 의 그룹은 쓰지 않는다. `KUBE_IDENTITY_NAMESPACE` 가 없으면 시작하지 않는다. 답은 1분 동안 기억한다. 하나라도 답을 받지 못하면 예전 답을 쓰지 않고 503.
- Event 는 그 네임스페이스의 Event 도 `list` 할 수 있어야 한다. 자세히 수집하지 않는 종류는 클러스터 전체에서 `list` 할 수 있을 때만 나온다.

## 사용자와 권한 관리 /api/v1/access/*

로그인을 켰을 때만 있다.

OIDC 에서는 로그인 계정(`issuer`, `subject`)이 KubeScope 사용자와 연결돼 있어야 한다. 아니면 403 `not_registered`. `ACCESS_ROOT_SUBJECT` 를 주면, root 가 하나도 없을 때만 그 계정을 첫 최고 관리자로 만든다. 다른 사용자는 초대 링크로 연결한다. 자체 로그인에서는 초대 링크로 아이디와 비밀번호를 만든다.

바꾸는 요청은 `Origin` 이 `PUBLIC_URL` 과 같아야 하고, 본문은 16KB 까지이며 모르는 필드가 있으면 400 이다. 볼 수 없는 대상은 없는 대상과 똑같이 404, 보이지만 할 수 없는 일은 403 이다. 바꾼 일과 거부한 일은 감사 기록에 남는다 (해석할 수 없는 본문은 제외).

- `GET /access/me` → `{ id, name, root, grants, catalog, live }`. `live` 는 백엔드에 `LIVE_ENABLED=true` 를 넣었는지이며, 화면의 값, 로그, YAML 보기에만 쓴다. 내 권한에는 누가 줬는지 나오지 않는다. `catalog` 의 `ready` 가 false 인 권한은 줄 수 없고, `cluster` 가 true 면 쿠버네티스 권한이다.
- **쿠버네티스 권한(RBAC)은 따로 주지 않는다.** 실시간 조회나 변경에 쓰는 KubeScope 권한(`pod.logs`, `workload.restart` 등)을 주면, 관리기가 그 권한에 정해 둔 ClusterRole(`kubescope-user-*`, `internal/backend/access` 의 `Catalog[].Roles`)을 받은 사용자의 쿠버네티스 신원에 네임스페이스마다 RoleBinding 으로 연결한다. 네임스페이스가 없는 노드의 역할(`kubescope-user-node-*`)만 ClusterRoleBinding 으로 연결한다. RBAC 은 이름이나 소유자로 좁힐 수 없어서 바인딩은 권한의 네임스페이스 전체에 걸리고, 이름·키·워크로드의 범위는 KubeScope 가 지킨다. 네임스페이스를 `team-*` 나 `*` 로 줬으면 나중에 생긴 네임스페이스도 따라간다. `kube-system`, `kube-public`, `kube-node-lease`, `kubescope`, `kubescope-users` 에는 일반 사용자의 역할을 연결하지 않고 패턴에서도 뺀다. 최고 관리자에게는 받지 않아도 모든 네임스페이스에 모든 역할을 연결하며, 앞의 다섯 곳에는 표시 역할 `kubescope-user-root` 를 먼저 연결한다 (정책이 이 표시를 확인한다).
  - 예전에는 쿠버네티스 권한(`cluster.configmaps.get`, `cluster.workloads.restart` 등 `cluster.*`)을 따로 줬다. 이제 줄 수 없고(`catalog` 의 `ready: false`), 남아 있던 것은 스키마를 적용할 때 지우고 감사 기록에 남긴다 (2026-12-03).
  - 관리기(`cmd/binder`)가 10초마다 맞춘다. 그래서 KubeScope 권한은 바로 바뀌지만 RBAC 은 조금 늦다. `me` 와 `directory` 의 RBAC 이 따라오는 권한에는 `cluster` 상태가 붙는다: `applied`, `pending`(아직 확인되지 않았거나 2분 넘게 확인하지 못함), `none`(받을 사람이 없음), `denied`(정책이나 RBAC 이 막음), `missing`(네임스페이스가 없음), `conflict`(같은 이름의 다른 바인딩), `error`. 그룹이나 패턴이면 사용자와 네임스페이스의 상태 가운데 가장 나쁜 것이다.
- `GET /access/clusters` → `{ items: [{ id, local, createdAt?, createdBy?, lastSeen? }] }`. 이 클러스터와 등록한 다른 클러스터. 권한 `setting.clusters`.
- `POST /access/clusters {id}` → `{ id, key }`. 다른 클러스터를 등록한다. 키는 이때만 준다 (SHA-256 만 저장). 이름은 소문자·숫자·`-` 40자, 이 클러스터와 다른 이름. 같은 이름이면 `409`.
- `DELETE /access/clusters/{id}` → 204. 키를 지운다. 그 agent 는 1분 안에 끊기고, 받은 기록은 보존 기간 동안 남는다.
- `GET /access/binder` → `{ triedAt, okAt, stopped, problem, unrevoked, applied, failed }`. 관리기의 상태이고, 최고 관리자만 본다.
  - `triedAt` 은 마지막으로 시도한 시각(기록이 없으면 null), `okAt` 은 마지막으로 모두 성공한 시각이다. 2분 넘게 기록이 없으면 `stopped` 가 true 다. 멈췄거나 DB 에 쓰지 못하는 것이며, 둘을 구별하지 못한다.
  - `problem` 은 마지막 시도의 결과다: 빈 값(성공), `read`(클러스터를 읽지 못함), `db`, `revoke`(거두지 못한 바인딩이 `unrevoked` 개 있음). `stopped` 면 예전 값이다.
  - `applied` 와 `failed` 는 최근 2분 안에 확인한 바인딩 가운데 있는 것과 만들지 못한 것의 수다. 최고 관리자에게 자동으로 연결하는 것도 센다.
- `GET /access/directory` → `{ units, users, groups, members, grants }`. 관리할 수 있는 것만 나온다. 관리 권한이 하나라도 있는 영역은 나오고, `units[].can` 은 그 영역에서 할 수 있는 관리 동작이다 (대상에 따라 거부될 수는 있다).
- 감사 기록에는 로그인, 로그아웃, 허용 그룹이 아니어서 거부한 로그인도 남는다. 로그인을 기록하지 못하면 들여보내지 않는다.
- `GET /access/audit?before=<seq>&type=&outcome=&q=&from=&to=&actor=&session=` → `{ items, next }`. 권한 `audit.view`. 받은 관리 영역 사람들의 기록만 나온다. 최근 것부터 100개씩이고, `next` 가 0 이면 끝이다. `actor` 는 한 사람(`actorId`)이 한 일만, `session` 은 한 터미널(16진수)의 열고 닫음과 명령만 거른다. `type=terminal` 은 Pod 터미널, kubectl 터미널, 노드 셸의 열고 닫음과 친 명령, kubectl 이 보낸 바꾸는 요청을 함께 준다. 작업 Pod 나 노드 셸 Pod 를 정책이나 RBAC 이 막으면 응답에 막은 곳의 이름(정책, 웹훅, PodSecurity, RBAC)이 붙고, 거절 문구 전체는 live 로그에 남는다.
  - `type` 은 `login|grant|member|user|group|unit|config|logs|yaml|change|chatbot|button|channel|token|mcp|cluster` 와 화면의 표가 쓰는 묶음 `access|session|resource` (`internal/backend/store` 의 `AuditTypes`), `outcome` 은 `allowed|denied`, `from`/`to` 는 RFC 3339. `q` 는 사람, 대상, 내용, 접속 정보에서 찾는다.
  - `names` 는 그때의 이름(`{ id: { kind, name } }`), `client` 는 `{ id, ip, agent, method, path }`, `reason` 은 거부한 이유(`not_found|forbidden|invalid|kubernetes_forbidden`)다. 예전 기록에는 비어 있다.
  - `ip` 는 `CLIENT_IP_HEADER` 로 정한 헤더의 값이다. 그 프록시를 거치지 않고 들어온 요청은 값을 꾸밀 수 있다. 쿼리 문자열은 남기지 않는다.
- `GET /access/audit/questions` → 챗봇에게 한 질문의 감사 기록. 권한 `audit.questions.view`. 질문마다 누가 어느 채널(또는 질문방)에서 무엇을 물었는지, 답이 왔는지(`answeredAt`), 챗봇이 알려 온 실행 내역(`run`: 부른 도구와 걸린 시간, 권한 밖이라 부르지 않은 도구), 그 질문의 토큰으로 KubeScope 의 MCP 도구를 부른 횟수(`mcpCalls`)가 있다.
- `GET /access/users/{id}/tokens` → `{ items: [{ id, user, name, createdAt, createdBy, expiresAt, lastUsedAt? }] }`, `POST /access/users/{id}/tokens` `{ name, days }` → 토큰 값은 이때만 준다 (SHA-256 만 저장). 유효 기간은 최대 1년이다. 다른 사람의 토큰은 최고 관리자만 만들고, 자기 토큰은 누구나 만든다. `DELETE /access/tokens/{id}` → 204. 토큰은 `/mcp` 에서만 받는다.
- **역할**: 미리 만들어 둔 권한 묶음이다. `POST /access/roles`, `PUT /access/roles/{id}`, `DELETE /access/roles/{id}` 로 만들고 고치고 지운다 (`role.manage`, 관리 영역마다). `POST /access/roles/check` 는 바꾸지 않고, 만들거나 고쳤을 때의 결과를 미리 본다. 역할에는 만드는 사람이 나눠 줄 수 있는 권한만 담을 수 있다.
  - `POST /access/assignments` `{ user | group, role, namespaces, expires?, dryRun? }` 로 할당하면 항목마다 권한이 생긴다. 할당하는 사람이 모두 줄 수 있어야 하고, 바꾸는 동작이 든 역할은 만료가 필수다. `DELETE /access/assignments/{id}` 는 그 할당에서 나온 권한을 모두 거둔다.
  - 역할을 고치면 받은 사람 모두에게 반영된다. 늘어난 항목은 고친 사람의 권한으로 주므로, 줄 수 없는 대상이 하나라도 있으면 고치지 않는다. 할당이 남은 역할은 지울 수 없다.
- `POST /access/units|users|groups` `{ unit, name }` → `{ id }`. `units` 의 `unit` 은 상위 영역이다.
- `PUT /access/units|users|groups/{id}/name` `{ name }`, `PUT /access/users/{id}/disabled` `{ disabled }` → 204
- `DELETE /access/units|users|groups/{id}` → 204. 사용자나 그룹을 지우면 거기서 나온 권한도 사라진다.
- `POST /access/users/{id}/invite` → `{ token, expires }`. 아직 연결되지 않은 사용자만. 24시간 동안 한 번만 쓸 수 있고, 새로 만들면 전의 것은 쓸 수 없다. 대상의 모든 권한을 줄 수 있어야 한다. 화면은 값을 주소의 `#` 뒤에 넣어 서버 로그에 남지 않게 한다 (`/invite#<token>`).
- `POST /access/accept` `{ token }` → 204. (OIDC 만) 로그인했지만 등록되지 않은 계정이 쓴다. 초대를 만든 사람이 **지금도** 그 사용자를 초대할 수 있는지 다시 확인한다. 실패한 이유는 구별하지 않고 404 다.
- `DELETE /access/users/{id}/identity` → 204. OIDC 연결, 비밀번호, 세션, 남은 초대를 모두 없앤다. 최고 관리자의 연결은 끊을 수 없다.
- `DELETE /access/users/{id}/sessions` → 204. 강제 로그아웃: 그 사용자의 세션을 모두 끝낸다 (열린 터미널과 이어보기도 다음 확인 때 닫힌다). 로그인 수단은 남는다. `user.disable` 권한이 있어야 하고, 자기 자신은 언제나 된다. 감사 기록 `user.logout`.
- 사용 중지(`PUT /access/users/{id}/disabled` `{disabled:true}`)도 세션을 바로 끝낸다.
- `GET /access/directory` 의 사용자에는 `sessions`(살아 있는 세션 수)와, 세션이 있으면 `seenAt`(마지막 요청 때, 1분 단위로 적는다)이 있다. 화면은 5분 안이면 '접속 중' 으로 보인다.
- `POST|DELETE /access/members` `{ group, user }` → 204
- `POST /access/members/move` `{ user, from, to }` → 204. 빼기와 넣기를 모두 할 수 있어야 하고, 둘 다 되거나 둘 다 되지 않는다. 관리 영역은 바뀌지 않는다.
- `POST /access/grants` `{ user | group, permission, scope, delegable?, expires? }` → `{ id }`
  - `scope` 는 리소스 권한이면 `{ namespace, group, resource, name, key? }`, 관리 권한이면 `{ unit }`. `*` 는 그 칸의 모든 값이다. `namespace` 의 빈 값은 클러스터 범위 리소스이고 `*` 에 들어가지 않는다.
  - `namespace`, `name`, `key` 에는 `*` 를 섞어 쓸 수 있다 (`web-*`, 한 칸에 3개까지, `**` 는 안 됨). `group` 과 `resource` 는 정확한 값이거나 `*` 다.
  - `name` 대신 `owner`(`그룹/리소스/이름`, 예: `apps/deployments/web`)를 쓰면 그 워크로드가 (몇 단계를 거쳐서든) 만든 것이다. 워크로드 자신은 들어가지 않는다. 컨트롤러 소유자 참조로 판단하고 워크로드는 이름으로 찾으므로, Pod 가 바뀌거나 워크로드를 다시 만들어도 이어진다. 소유자 참조는 그 네임스페이스에 리소스를 만들 수 있는 사람이 정할 수 있다.
  - 나눠 줄 때는 범위가 근거 안에 완전히 들어가야 한다. 이름의 일부(`web-*`)로 받은 권한으로는 `owner` 를 줄 수 없다.
- `POST /access/policies` `{ user | group, statements, dryRun? }` → `{ ids }`
  - `statements` 는 `[{ actions, resources, delegable?, expires? }]` 이고 `resources` 는 위의 `scope` 다 (`namespace` 는 빠뜨릴 수 없다). 동작과 대상의 짝마다 권한 하나가 되고, 300개까지 모두 주거나 하나도 주지 않는다.
  - `dryRun` 이면 바꾸지 않고 `{ items: [{ permission, scope, statement, result }] }` 로 하나씩 답한다 (`ok|forbidden|invalid`).
- `POST /access/check` `{ user, scope: { namespace, group, resource, name?, key? } }` → `{ root, items: [{ permission, allowed, partial?, via, hidden?, kubernetes? }] }`. 권한의 dry-run 이다: 이 사용자가 대상 하나에서 무엇을 할 수 있는지와 그 근거를 보여 주고, 바꾸는 것은 없다.
  - 내가 볼 수 있는 사용자만 물을 수 있다 (아니면 404). 나 자신은 언제나 된다. 대상은 하나여야 한다: `resource` 와 `namespace` 에 `*` 를 쓰거나, `unit`, `owner`, 이름 패턴을 주면 400 이다. `name` 을 비우면 그 종류의 모든 것을 묻는다.
  - `items` 는 그 종류에 쓸 수 있는 관리 아닌 권한마다 하나다. `via` 는 그 동작을 할 수 있게 해 주는 권한(직접 받았거나 그룹으로)이며 내가 볼 수 있는 것만 싣고, 나머지는 `hidden` 에 센다. 키가 있는 권한에서 `key` 를 비웠는데 일부 키만 되면 `allowed: false`, `partial: true` 다.
  - `kubernetes` 는 쿠버네티스 권한(RBAC)이 필요한 동작에만 있다: 근거 가운데 가장 잘 연결된 상태이고, 근거가 없으면 `none` 이다. 최고 관리자는 `applied` 다.
- `DELETE /access/grants/{id}` → 204. 이 권한에서 나온 권한도 모두 사라진다.
- **권한 요청**: 필요한 동안만 쓸 권한을 요청하고, 그 권한을 줄 수 있는 **다른** 사람이 승인한다.
  - `POST /access/requests` `{ permission, scope, minutes, reason }` → `{ id }`. 나에게 줄 권한만 요청한다. `minutes` 는 5~1440, `reason` 은 비울 수 없고 500자까지다. 관리 권한과 예전 쿠버네티스 권한(`cluster.*`)은 요청할 수 없고, `scope` 에는 `namespace` 가 있어야 한다. 최고 관리자는 요청할 것이 없어 400 이다. 한 사람이 동시에 기다릴 수 있는 요청은 20개다.
  - `GET /access/requests` → `{ items, ttlHours }`. 최근 30일 동안 내가 한 요청, 내가 결정할 수 있는 요청, 내가 결정한 요청이다. 항목은 `{ id, user, userName, permission, scope, minutes, reason, status, createdAt, decidedBy?, decidedAt?, note?, grant?, canDecide }` 이고 `status` 는 `pending|approved|rejected|cancelled|expired` 다. 24시간 동안 결정하지 않으면 `expired` 다.
  - `POST /access/requests/{id}/approve` `{ note? }` → 204. 지금부터 `minutes` 동안의 권한을 준다. 근거는 승인한 사람의 권한이므로, 그 권한을 줄 수 있어야 한다(아니면 403). 자기 요청은 403, 볼 수 없는 사람의 요청은 404, 이미 결정했거나 만료됐으면 400 이다. 쿠버네티스 권한은 관리기가 연결한다.
  - `POST /access/requests/{id}/reject` `{ note? }` → 204. 승인과 같은 사람만 거절할 수 있다.
  - `DELETE /access/requests/{id}` → 204. 요청한 사람이 기다리는 요청을 거둔다.
  - 감사 기록: `grant.request.create`, `grant.request.approve`, `grant.request.reject`, `grant.request.cancel` (이유, 시간, 메모, 준 권한).

## GET /api/v1/catalog/kinds

```ts
{ items: Array<{
    group: string;             // 기본 그룹은 ""
    version: string; resource: string; kind: string; namespaced: boolean;
    access: "allowed" | "denied" | "excluded" | "forbidden";  // 읽음 | 에이전트에 list 권한 없음 | 권한이 있어도 읽지 않음 | 로그인한 사용자에게 권한 없음
    columns: string[];         // objects 의 cells 에 올 수 있는 열
    count: number | null;      // 아직 끝까지 읽은 적이 없거나 읽지 않는 종류면 null
    truncated: boolean;        // 2만 개를 넘어 앞부분만 읽었으면 true
    listedAt: string | null;   // 마지막으로 끝까지 읽은 시각
  }> }
```
- API 서버가 제공하는, 목록을 볼 수 있는 모든 종류다. 자세히 수집하지 않는 종류도 있다. 에이전트가 10분마다 새로 읽고 이력은 남기지 않으므로 `at` 을 받지 않는다 (`KUBESCOPE_CATALOG=true` 일 때만).
- 에이전트는 표 형식(Table)만 받아 이름, 네임스페이스, UID, 만든 시각과 정해 둔 열(상태, 개수 등)만 보낸다. 문장이나 주소처럼 보이는 값은 버린다. Secret, Event, Role 계열, External Secrets, 인증서 서명 요청 등은 읽지 않는다.

## GET /api/v1/catalog/objects?group=&resource=&namespace=&q=&name=&owner=&limit=&cursor=

```ts
{ items: Array<{ group: string; resource: string; namespace: string; name: string; uid: string;
                 createdAt: string | null; cells: Record<string, string>;
                 installer?: string }>;         // CRD 만: argo:<앱> 또는 helm:<네임스페이스>/<릴리스>
  nextCursor: string | null }
```
- `group`, `resource`, `namespace`, `name` 순서로 정렬하고, 마지막 항목 다음부터 이어 읽는 커서를 쓴다. 뒤쪽을 읽어도 느려지지 않는다.
- `resource` 를 빼면 모든 종류에서 이름으로 찾는다. 이때 `q` 는 두 글자 이상이어야 한다 (아니면 400).
- `name` 과 `owner` 는 권한의 범위와 같은 뜻이다 (`web-*`, `apps/deployments/web`). 권한을 주기 전에 무엇이 맞는지 볼 때 쓴다.

## POST /api/v1/live/configmaps/value

(배포: `deploy/base/live.yaml`, 쿠버네티스 권한: `deploy/kubescope-live`) 조회용 백엔드가 아니라 따로 실행하는 부품(`cmd/live`)이 받는다. `LIVE_ENABLED=true` 와 로그인 설정이 없으면 시작하지 않는다.

```ts
// 요청
{ namespace: string; name: string; key: string }
// 응답 (Cache-Control: no-store)
{ value: string; binary: boolean;      // binary 면 value 는 base64
  resourceVersion: string; readAt: string }
```
- 누른 순간에 API 서버에서 읽는다. KubeScope 의 `configmap.values.view`(키별)와 쿠버네티스 RBAC 의 `get configmaps` 가 **모두** 허용해야 한다. 최고 관리자도 자동으로 연결된 자기 RBAC 을 따른다.
- RBAC 은 이 부품이 아니라 `system:serviceaccount:<KUBE_IDENTITY_NAMESPACE>:u-<사용자 ID>` 로 확인한다. ServiceAccount 객체와 토큰은 만들지 않는다.
- 값은 응답에만 싣는다. 감사 기록(`configmap.value.view`)에는 누가 어떤 키를 봤는지만 남고, 기록하지 못하면 값도 주지 않는다. KubeScope 권한이나 RBAC 이 거부한 요청도 남긴다. 형식이 틀린 요청, 로그인하지 않았거나 등록되지 않은 사람의 요청, 다른 사이트에서 온 요청, 권한은 있지만 대상이 없거나 API 서버에서 읽지 못한 요청은 남기지 않는다.
- 403 `forbidden` 은 키 이름은 볼 수 있지만 값은 볼 수 없다는 뜻이다. 키 이름도 볼 수 없으면 404 다. 403 `kubernetes_forbidden` 은 RBAC 이 거부한 것이고, 502 는 API 서버에서 읽지 못한 것이다.
- 워크로드로 정한 권한(`owner`)으로는 아직 값을 볼 수 없다.

## POST /api/v1/live/secrets/list · keys · value

Secret 은 수집하지 않는다. 화면이 열 때마다 로그인한 사용자의 쿠버네티스 신원으로 읽고, 응답(`Cache-Control: no-store`)에만 싣는다.

```ts
// list  요청 { namespace }               응답 { items: Array<{ name, type, keys: number, created }>; more: boolean; readAt }
// keys  요청 { namespace, name }         응답 { type; keys: Array<{ name, bytes: number }>; hidden: number; readAt }
// value 요청 { namespace, name, key }    응답은 configmaps/value 와 같다 ({ value, binary, resourceVersion, readAt })
```
- `list` 는 KubeScope 의 `secret.view` 와 RBAC 역할 `kubescope-user-secret-list`, `keys` 와 `value` 는 `secret.values.view`(키마다 줄 수 있다)와 `kubescope-user-secret-read` 가 **모두** 허용해야 한다. `keys` 에는 값 보기 권한이 있는 키만 오고, 권한이 없어 뺀 키의 수가 `hidden` 이다.
- 감사 기록을 남긴 뒤에만 답한다. 거부한 요청(KubeScope 권한, RBAC)도 남기고, 값은 어디에도 남기지 않는다.
- 다른 클러스터의 Secret 은 읽지 않는다 (`live` 는 이 클러스터에만 닿는다).

## POST /api/v1/live/pods/logs

```ts
// 요청. lines 는 0(=500)부터 2000 까지, previous 는 재시작하기 전의 로그
{ namespace: string; name: string; uid: string; container: string; previous: boolean; lines: number }
// 응답 (Cache-Control: no-store). 줄마다 시각이 앞에 있다. 1MiB 를 넘으면 뒤(최근)를 자르고 truncated 가 true 다
{ text: string; truncated: boolean; readAt: string }
```
- 값 보기와 같은 부품이 같은 방식으로 읽는다. KubeScope 의 `pod.logs` 와 쿠버네티스 RBAC 의 `get pods`, `get pods/log` 가 **모두** 허용해야 한다. 최고 관리자도 자동으로 연결된 자기 RBAC 을 따른다.
- 워크로드로 정한 권한(`owner`)도 쓸 수 있다. 수집한 소유자로 판정한다.
- 로그 요청에는 UID 를 지정할 수 없다. 그래서 읽기 전과 후에 Pod 의 UID 를 확인하고, 요청한 것과 다르면 404 다.
- 감사 기록(`pod.logs.view`)에는 누가 어떤 Pod 와 컨테이너의 로그를 봤는지만 남고, 기록하지 못하면 로그도 주지 않는다. 남기는 요청과 남기지 않는 요청은 값 보기와 같다.
- 409 `logs_unavailable` 은 없는 컨테이너이거나 시작하지 않았거나 재시작 전 로그가 없다는 뜻이다. 나머지 오류는 값 보기와 같다. 이어보기는 아래의 `pods/logs/follow` 다.

## POST /api/v1/live/pods/logs/follow

요청은 `pods/logs` 와 같다 (`previous` 는 안 된다). 시작하기 전의 거부도 같고, 너무 많이 열면 429 `too_many_streams` 다.
응답은 `text/event-stream` 이고 `data:` 마다 JSON 하나다. 브라우저의 EventSource 는 POST 를 보낼 수 없어 fetch 로 읽는다.

```ts
{ text: string }  // 줄 가운데에서 나뉠 수 있다
{ end: "ended" | "gone" | "denied" | "logs_unavailable" | "unavailable" | "timeout" | "limit" | "shutdown" }  // 마지막
{}                // 연결을 유지하는 신호
```
- 로그를 연 뒤 첫 글자를 보내기 전에, 그리고 10초마다 **로그인, 계정, KubeScope 권한, 쿠버네티스 권한(사용자의 신원으로 만든 SelfSubjectAccessReview), UID** 를 다시 확인한다. 확인하는 동안에는 보내지 않고, 하나라도 실패하거나 5초 안에 확인하지 못하면 끊는다. 그래서 권한을 거둔 뒤에도 약 10초 동안은 로그가 갈 수 있다.
- 사용자마다 2개, 모두 10개까지 열 수 있다. 하나는 10분, 약 5MiB 까지고, 10초 동안 받지 못하면 끊는다. 화면은 저절로 다시 시작하지 않고, `denied` 면 받은 로그도 지운다.
- 감사 기록은 시작할 때(기록하지 못하면 시작하지 않는다)와 권한이 없어져 끊을 때(`access_lost`) 남는다. `detail.follow` 가 true 다.

## POST /api/v1/live/configmaps/edit

ConfigMap 의 이미 있는 글자 키 하나의 값을 바꾼다.

```json
{ "namespace": "shop", "name": "conf", "key": "app.yaml", "value": "…", "resourceVersion": "7", "preview": false }
```

- KubeScope 의 `configmap.values.edit`(키마다)와 쿠버네티스 RBAC(역할 `kubescope-user-configmap-edit`, 권한을 주면 관리기가 연결한다)이 **모두** 허용해야 한다. 줄 때 만료가 필수다. 최고 관리자는 받지 않아도 된다.
- `resourceVersion` 은 값 보기에서 받은 것이다. 그 뒤에 ConfigMap 이 바뀌었으면 409 `changed` 이고 덮어쓰지 않는다. 값은 256KiB 까지다. 새 키, 키 지우기, 바이너리, immutable, `kube-root-ca.crt` 는 바꿀 수 없다. 정책도 새 키, 키 지우기, 바이너리, 메타데이터의 변경을 막는다.
- 키마다 나눈 권한은 `live` 가 지킨다. RBAC 은 네임스페이스의 모든 ConfigMap 에 준다.
- `preview` 와 감사 기록의 단계는 아래의 `workloads/change` 와 같다. 값은 답, 감사 기록, 로그에 싣지 않는다. 답: `{ "argocd": false, "applied": true, "at": "…" }`

## POST /api/v1/live/workloads/change

로그인한 사용자의 쿠버네티스 신원으로 워크로드를 재시작하거나 크기를 바꾼다.

```json
{ "action": "scale", "kind": "Deployment", "namespace": "shop", "name": "web", "uid": "…", "replicas": 5, "from": 2, "preview": false }
```

- `action` 은 `restart`(Deployment, StatefulSet, DaemonSet)나 `scale`(Deployment, StatefulSet)이다. `replicas` 는 0에서 100까지이고 scale 에만 쓴다.
- KubeScope 의 `workload.restart`/`workload.scale` 과 쿠버네티스 RBAC(역할 `kubescope-user-workload-restart`/`kubescope-user-workload-scale`)이 **모두** 허용해야 한다. 최고 관리자는 받지 않아도 된다. 바꾸는 권한은 줄 때 만료를 꼭 정하며 한 번에 30일까지다. 정책(`deploy/kubescope-live/changes-policy.yaml`)은 사용자 신원으로 재시작 표시와 크기만 바꿀 수 있게 한다.
- `preview: true` 면 서버 dry-run 으로 권한과 정책을 확인만 한다. 실행할 때도 먼저 dry-run 을 한다. 크기를 실행하려면 미리보기의 `replicas` 를 `from` 으로 보내야 하고, 그 뒤에 바뀌었으면 409 `changed` 다. 다시 만들어진 객체도 바꾸지 않는다.
- 답: `{ "replicas": 2, "argocd": true, "onDelete": false, "applied": true, "at": "…" }`. `replicas` 는 바꾸기 전의 크기다 (DaemonSet 은 없다).
- 실행하면 감사 기록에 시도(`phase: started`)를 먼저 남기고, 남기지 못하면 바꾸지 않는다. 그다음 결과(`done`, `failed`, `unknown`)를 남긴다. API 서버의 답을 받지 못하면 502 `unknown_result` 이고 바뀌었을 수도 있다. 허용된 미리보기는 남기지 않고, 거부된 것은 남긴다.

## POST /api/v1/live/nodes/change

로그인한 사용자의 쿠버네티스 신원으로 노드에 새 Pod 가 배치되지 않게 하거나(`cordon`) 다시 연다(`uncordon`).

```json
{ "action": "cordon", "name": "worker-1", "uid": "…", "preview": false }
```

- `spec.unschedulable` 만 바꾼다. 다시 열 때는 필드를 지운다 (kubectl uncordon 과 같다). 지금 도는 Pod 는 그대로다.
- KubeScope 의 `node.cordon` 과 쿠버네티스 RBAC(역할 `kubescope-user-node-cordon`)이 **모두** 허용해야 한다. 노드는 네임스페이스가 없어 관리기가 이 역할을 ClusterRoleBinding 으로 연결한다. RBAC 은 모든 노드에 열리고, 어느 노드인지는 KubeScope 권한의 이름으로 좁힌다. 정책(`changes-policy.yaml`)은 사용자 신원으로 노드의 `spec.unschedulable` 말고는 바꿀 수 없게 한다.
- 이미 그 상태면 409 `unchanged` 다. 그 밖의 미리 보기, dry-run, UID 확인, 감사 기록(`node.cordon`, `node.uncordon`)의 단계는 `workloads/change` 와 같다.
- 답: `{ "unschedulable": false, "applied": true, "at": "…" }`. `unschedulable` 은 바꾸기 전의 상태다.

## POST /api/v1/live/nodes/drain

노드를 비운다: 새 Pod 배치를 멈추고(`cordon`), 노드의 Pod 를 하나씩 쫓아낸다(eviction). 강제로 지우지 않는다.

```json
{ "name": "worker-1", "uid": "…", "preview": true, "unmanaged": false, "localData": false }
```

- KubeScope 의 `node.drain`(배치 멈춤 포함)과 RBAC(역할 `kubescope-user-node-drain`: nodes get·patch, pods/eviction create)이 **모두** 허용해야 한다. 역할은 ClusterRoleBinding 으로 연결한다.
- 노드의 Pod 는 수집한 기록에서 찾는다. 사용자 신원에 Pod 목록 권한을 주지 않으려는 것이다. 그래서 수집이 늦으면 방금 뜬 Pod 가 빠질 수 있다. 끝난 뒤 다시 비우면 된다.
- Pod 를 kubectl drain 과 같은 기준으로 나눈다 (`group`).
  - `move`: 쫓아낼 Pod.
  - `daemonset`, `static`(kubelet 이 띄운 정적 Pod), `finished`: 노드에 남는다.
- 관리자 없는 Pod(`unmanaged`)와 emptyDir 이 있는 Pod(`localData`)는 요청에 같은 이름의 값을 켜야 쫓아낸다. 켜지 않으면 `skipped` 다.
- `preview: true` 면 바꾸지 않고 Pod 마다 eviction 을 dry-run 으로 보낸다. 실행할 때도 배치 멈춤을 먼저 dry-run 한다.
- Pod 마다의 `result`:
  - `ok`
  - `blocked`: PodDisruptionBudget 이 지금은 막는다.
  - `forbidden`: RBAC 이 막는다.
  - `policy`: 정책이 막는다. 보호하는 네임스페이스는 최고 관리자만 옮긴다.
  - `gone`
  - `error`: 쫓아냈을 수도 있다.
  - `left`: 20초 안에 끝내지 못해 하지 않았다.
  - `skipped`
- 볼 권한이 없는 Pod 도 쫓아내지만 이름은 빼고 `hidden` 에 결과별로 센다. 한 번에 250개까지 다루고 나머지는 `omitted` 로 센다.
- 감사 기록: 시작과 결과를 `node.drain` 으로 남기고, 쫓아낸 Pod 마다 `pod.evict` 를 남긴다. 정책(`changes-policy.yaml`)은 사용자 신원의 eviction 에서 종료 대기를 바꾸는 것을 막고, UID 를 적게 한다.
- 답: `{ "unschedulable": false, "pods": [{ "uid", "namespace", "name", "owner", "group", "unmanaged", "localData", "result" }], "hidden": { "ok": 2 }, "omitted": 0, "applied": true, "at": "…" }`

## POST /api/v1/live/nodes/logs

노드의 kubelet 이나 컨테이너 런타임 로그를 노드에 들어가지 않고 읽는다. 쿠버네티스의 노드 로그 조회(`/api/v1/nodes/<노드>/proxy/logs/?query=<서비스>`)를 사용자의 신원으로 부른다.

```json
{ "name": "worker-1", "service": "kubelet", "lines": 500 }
```

- `service` 는 `kubelet`, `containerd`, `crio` 중 하나, `lines` 는 2000 까지다 (0 이면 500). 1MiB 를 넘으면 자르고 `truncated` 다.
- KubeScope 의 `node.logs` 와 RBAC(역할 `kubescope-user-node-logs`: nodes get, nodes/proxy get)이 **모두** 허용해야 한다.
- **주의**: `nodes/proxy` 는 kubelet API 전체로 가는 문이다. Pod exec 를 포함하고, admission 을 거치지 않는다. live 는 `/logs/` 만 부르지만, 역할을 받은 신원 자체는 그보다 넓다. 그래서 `node.logs` 는 읽기지만 바꾸는 권한처럼 만료를 꼭 정한다.
- kubelet 이 노드 로그 조회를 켜지 않았으면 409 `log_query_off` 다. kubelet 설정에서 `enableSystemLogHandler`, `enableSystemLogQuery` 를 켜야 하고, 1.30 전이면 기능 게이트 `NodeLogQuery` 도 켜야 한다.
- 감사 기록은 `node.logs.view` 이고 로그 내용은 남기지 않는다. 기록하지 못하면 로그도 주지 않는다.
- 답: `{ "text": "…", "truncated": false, "readAt": "…" }`

## POST /api/v1/live/nodes/shell

노드의 root 셸을 연다. 장애로 노드에 직접 들어가야 할 때만 쓰는 긴급 통로다. 설치할 때 켜야 하고(`nodeShell.enabled`), 꺼져 있으면 이 경로가 없다(404).

```json
{ "name": "worker-1" }
```

- 권한 `node.shell` 은 **요청과 승인으로만** 받는다. 관리자가 바로 줄 수 없고, 최대 30분이며, 승인 한 번에 한 번만 열린다(두 번째는 409 `used`). 최고 관리자는 승인 없이 30분 연다.
- live 는 `kubescope-breakglass` 네임스페이스에 그 노드로 고정한 Pod 를 띄운다 (hostPID, privileged, digest 로 고정한 이미지, ServiceAccount 토큰 없음). 만드는 신원은 그 네임스페이스의 `opener` 뿐이고, 정책(`kubescope-node-shell`)이 Pod 의 모양을 확인한다. 사용자의 쿠버네티스 신원에는 아무 역할도 주지 않는다.
- 20초 안에 Pod 가 뜨지 않으면 지우고 409 `not_started` 다.
- 답: `{ "namespace", "pod", "uid", "container": "shell", "expires" }`. 화면은 이 값으로 `GET /api/v1/live/pods/exec` 를 연다. 셸은 `nsenter` 로 노드의 모든 네임스페이스에 들어간 `sh` 다.
- 터미널은 Pod 셸과 같이 친 명령을 줄 단위로 기록하고(`node.shell.command`), 출력은 남기지 않는다. 만료 시각에 끊긴다. 끊기거나 닫으면 Pod 를 지우고, 남은 Pod 는 30초마다 치운다. Pod 의 `activeDeadlineSeconds` 도 만료 뒤 1분이다.
- 감사 기록은 `node.shell` (`started`, `opened`, `failed`, `closed`) 이다.

## POST /api/v1/live/terminal

kubectl 터미널의 작업 Pod 를 찾거나 띄운다. 설치할 때 켜야 하고(`terminal.enabled`, `terminal.image`), 꺼져 있으면 이 경로가 없다(404). 본문은 `{}` 다.

- 권한 `terminal.kubectl` 을 한 네임스페이스에서라도 받아야 한다 (범위는 리소스 `namespaces` 의 이름). 없으면 403 `forbidden`.
- 작업 Pod 는 사람마다 하나다 (`kubescope-terminal` 네임스페이스, `kubectl-<사용자 해시>-<임의>`). 쓸 수 있는 것이 있으면 그대로 주고, 수명이 30분보다 적게 남았거나 끝난 것은 지우고 새로 띄운다. 25초 안에 뜨지 않으면 409 `not_started`.
- Pod: ServiceAccount 토큰 없음, Pod Security `restricted`, 루트 파일시스템 읽기 전용, 홈과 `/tmp` 는 메모리 위 임시 볼륨, 8시간 수명. 세션 없이 30분이 지나면 live 가 지운다.
- 답: `{ "namespace", "pod", "uid", "container": "shell", "expires" }`. 화면은 이 값에 기본 네임스페이스 `context` 를 더해 `GET /api/v1/live/pods/exec` 를 연다.
- 터미널을 열 때마다 live 는 세션 키를 만들어 그 세션의 kubeconfig(`$HOME/.kube/<세션>`)로 쓴다. kubeconfig 에는 세션 키와 프록시 주소(`https://live.<네임스페이스>.svc:8443`), 프록시의 자체 서명 인증서만 있다. 터미널을 닫거나 권한이 바뀌면 키를 버리고, 그 키로 열린 watch·exec 도 끊는다.
- 감사 기록: `terminal.session`(열고 닫음), `terminal.command`(Enter 로 보낸 줄, 남기지 못하면 보내지 않음), `terminal.api`(아래). 이상한 명령은 `pod.exec.flagged` 로 남는다 (`name: kubectl`).

### kubectl 터미널 프록시 (:8443)

작업 Pod 의 kubectl 만 부른다 (네트워크 정책). 세션 키로 사람을 찾아, 받은 `Authorization`·`Impersonate-*` 머리글을 지우고 그 사람의 쿠버네티스 신원으로 API 서버에 보낸다. KubeScope 권한과 RBAC 이 **모두** 허용해야 한다.

| 요청 | 필요한 KubeScope 권한 |
|---|---|
| get, list, watch | `resource.yaml.view` (ConfigMap 은 `configmap.values.view`, 모든 키) |
| create | `resource.create` (이름은 본문의 `metadata.name`) |
| patch, update | `resource.patch`. `rollout restart` 의 패치는 `workload.restart`, `scale` 은 `workload.scale`, `cordon`·`uncordon` 은 `node.cordon`, ConfigMap 은 `configmap.values.edit` |
| delete, deletecollection, Pod eviction | `resource.delete` |
| `pods/log` | `pod.logs` |
| `pods/exec`, `attach`, `portforward`, `ephemeralcontainers` | `pod.exec` |
| `/api`, `/apis`, `/version`, `/openapi/*` | 없음 (탐색) |

- `terminal.kubectl` 은 요청의 네임스페이스에 있어야 한다. 모든 네임스페이스(`-A`)와 클러스터 범위 리소스는 이름 `*` 로 받아야 한다.
- 목록과 watch 는 그 종류의 모든 이름(`*`)을 받았을 때만 된다. 이름 하나에 대한 요청은 이름이나 워크로드(소유자)로 준 권한으로 된다.
- 막는 것: Secret 전부, `proxy` 하위 리소스, `serviceaccounts/<이름>/token`, 그 밖의 비리소스 주소. 막은 요청은 kubectl 이 읽는 `Status`(403, `message` 가 `KubeScope: ` 로 시작)로 답한다.
- `terminal.api` 에는 바꾸는 요청, exec·attach·port-forward·logs, 막은 요청을 남긴다 (메서드, 경로, 네임스페이스·종류·이름, 쓴 권한). 읽기 요청은 남기지 않는다. 남기지 못하면 보내지 않고 503 이다.

## GET /api/v1/access/terminal/sessions

내 최근 kubectl 터미널 20개 (30일 안). `{ "sessions": [{ "session", "started", "ended"?, "reason"?, "commands", "changes" }] }`. `commands` 는 Enter 로 보낸 줄(취소한 줄 제외), `changes` 는 프록시가 보낸 GET 이 아닌 요청 수다.

## POST /api/v1/live/resources/edit

읽은 YAML 을 고친다. 요청은 `{ "kind", "namespace", "name", "uid", "base": {…}, "object": {…}, "preview": false }` 이고 모두 1MiB 까지다. `base` 는 `resources/yaml` 이 준 객체 그대로, `object` 는 고친 것이다.

- Deployment, StatefulSet, DaemonSet, CronJob, Service, NetworkPolicy, PodDisruptionBudget 의 `spec`, 라벨, 어노테이션만 고친다. 다른 곳이 다르면 422 `not_editable` 이다.
- KubeScope 의 `resource.patch`(YAML 보기를 포함한다)와 쿠버네티스 RBAC(워크로드는 역할 `kubescope-user-workload-edit`, 나머지는 `kubescope-user-resource-edit`)이 **모두** 허용해야 한다. 줄 때 만료가 필수이고, 최고 관리자는 받지 않아도 된다.
- 가린 값(`<가림>`)은 바꾸지 않은 자리에서만 서버가 지금 값으로 되돌린다. 목록은 그대로인 항목과 이름이 같은 항목을 짝짓는다. 다른 자리로 옮기거나 일부에 쓰면 422 `masked`, 숨긴 어노테이션을 덮어쓰면 422 `hidden` 이다. 되돌린 값은 답에 넣지 않는다.
- 고칠 수 있는 부분이 `base` 와 다르면 409 `changed` 다. 상태만 바뀐 것은 괜찮다. 보낼 때는 UID 와 resourceVersion 으로 묶고, 모르는 필드는 거부한다. 바뀐 것이 없으면 409 `unchanged` 다.
- 정책은 ServiceAccount, finalizer, 소유자의 변경과 호스트 권한(hostNetwork, hostPID, hostIPC, hostPath, privileged, capabilities 추가, procMount), Service 의 externalIPs 를 더하는 것, PVC 가 지워질 수 있는 변경을 막는다. 재시작 역할로는 고칠 수 없다.
- 답: `{ "changes": [{ "path": "spec.template.spec.containers[app].image", "before": "app:1", "after": "app:2" }], "more": 0, "rolls": true, "argocd": false, "applied": true, "at": "…" }`. `changes` 는 화면이 보낸 두 객체를 비교한 것이다. `rolls` 는 Deployment, StatefulSet, DaemonSet 의 Pod 템플릿이 바뀐다는 뜻이다. 미리보기(`preview`)에는 `impact` 가 붙을 수 있다 (아래).
- API 서버가 거부하면 422 `rejected` 이고, 값 대신 필드의 이름만 알린다. 감사 기록은 `resource.patch` 이고 YAML 과 바뀐 내용은 남기지 않는다. 단계는 `workloads/change` 와 같다.

## GET /api/v1/live/schema

YAML 추천에 쓰는 종류의 필드 표. 질의 `apiVersion`(`v1`, `apps/v1`, CRD 의 `<group>/<version>`)과 `kind`.

- API 서버의 OpenAPI v3(`/openapi/v3/api/v1`, `/openapi/v3/apis/<group>/<version>`)를 묻는 사람의 신원으로 읽는다. 로그인한 누구나 읽는 `system:discovery` 범위라 새 권한은 없다.
- 그룹·판마다 10분 기억한다. CRD 를 새로 깔거나 고치면 그 뒤 10분 안에 반영된다.
- 응답 `{"apiVersion", "kind", "fields"}`. `fields` 는 `{t, d, f, v, r, u}`: `t` 는 o(객체, `f` 가 없으면 아무 키나 쓰는 map)·a(객체 목록)·l(값 목록)·s·n·b, `d` 는 설명의 첫 문장, `v` 는 정해진 값, `r` 은 꼭 써야 하는 하위 키, `u` 는 `f` 에 없는 키도 받는 자리(`x-kubernetes-preserve-unknown-fields` 나 `additionalProperties`)라 모르는 키를 틀렸다고 하지 않는다. `status` 는 뺀다.
- 그 판에 없는 종류는 404, API 서버 오류는 502.

## POST /api/v1/live/resources/create

로그인한 사용자의 쿠버네티스 신원으로 리소스 하나를 만든다. 요청은 `{ "object": {…}, "preview": false }` 이고 512KiB 까지다. 있는 것은 바꾸지 않는다 (409 `exists`).

- Pod, Deployment, StatefulSet, DaemonSet, Job, CronJob, Service, NetworkPolicy, PodDisruptionBudget 만 된다. 객체에는 `apiVersion`, `kind`, `metadata`(`name`, `namespace`, `labels`, `annotations`), `spec` 만 쓸 수 있고 `name` 과 `namespace` 는 꼭 있어야 한다. `<가림>` 이 있으면 400 이다.
- KubeScope 의 `resource.create` 와 쿠버네티스 RBAC(Pod 와 워크로드는 역할 `kubescope-user-workload-create`, 나머지는 `kubescope-user-resource-create`)이 **모두** 허용해야 한다. 아직 없는 리소스라 워크로드로 정한 권한은 맞지 않는다. 줄 때 만료가 필수이고, 최고 관리자는 받지 않아도 된다.
- 정책은 호스트 권한과 호스트 포트, `nodeName`, `default` 가 아닌 ServiceAccount, 소유자와 finalizer, 100개가 넘는 복제본과 동시 실행, Service 의 externalIPs 를 막는다. **네임스페이스의 Secret 을 이름으로 넣는 것은 막지 않는다.**
- 답: `{ "kind", "namespace", "name", "applied": true, "at": "…" }`. 할당량을 넘으면 403 `quota`, API 서버가 거부하면 422 `rejected` 이고 값은 알리지 않는다. 감사 기록은 `resource.create` 이고 YAML 은 남기지 않는다. 단계는 `workloads/change` 와 같다.

### 미리보기의 영향 `impact`

`resources/edit` 와 `resources/create` 의 미리보기에만 붙는다. **로그인한 사용자의 쿠버네티스 신원으로** 같은 네임스페이스의 Service(500개까지)나 Pod(200개까지)를 읽어 계산한다. 계산할 것이 없으면 빠진다.

```ts
{
  pods?: number;        // 새로 띄우거나(만들기) 새 Pod 로 바뀔(고치기) Pod 수
  strategy?: string;    // RollingUpdate | Recreate | OnDelete
  services?: string[];  // 이 Pod 로 통신을 보낼 Service
  lost?: string[];      // 고치면 더는 보내지 않는 Service (라벨을 바꾼 경우)
  selected?: string[];  // Service 가 고를 Pod (10개까지, 나머지는 more)
  more?: number;
  noPods?: boolean;     // Service 가 고르는 Pod 가 하나도 없다
  hidden?: number;      // KubeScope 에서 이름으로 볼 권한이 없어 이름을 뺀 것의 수
  unknown?: string[];   // RBAC 이 없어 읽지 못한 것: "services" | "pods". 없다는 뜻이 아니다
}
```

워크로드로만 받은 보기 권한은 이름을 싣지 않고 `hidden` 에 센다.

## GET /api/v1/live/pods/exec (WebSocket)

로그인한 사용자의 쿠버네티스 신원으로 컨테이너의 셸을 연다. 명령은 정해져 있다 (`bash` 가 있으면 `bash`, 없으면 `sh`). `Origin` 이 `PUBLIC_URL` 과 다르면 403 이다.

- 화면은 먼저 글자 메시지 `{ "namespace", "name", "uid", "container", "cols", "rows" }` 를 보낸다 (kubectl 터미널은 기본 네임스페이스 `context` 를 더한다). 그 뒤의 글자 메시지 `{ "cols", "rows" }` 는 크기(1~1000)이고, 이진 메시지는 입력이다. 메시지 하나는 64KiB 까지다.
- 서버의 이진 메시지는 출력이다. 글자 메시지는 `{ "ready": true }` 나 `{ "end": "이유" }` 다. **셸이 열린 뒤 로그인, 권한, RBAC, UID 를 다시 확인하고 `ready` 를 보낸다. 그 전에 받은 입력은 셸에 보내지 않는다.**
- KubeScope 의 `pod.exec` 과 쿠버네티스 RBAC(역할 `kubescope-user-pod-exec`)이 **모두** 허용해야 한다. 줄 때 만료가 필수이고, 최고 관리자는 받지 않아도 된다. 열린 뒤에도 10초마다 다시 확인한다. 확인은 길어도 5초이며, 권한이 없어졌거나 확인하지 못하면 끊는다. 그 사이에는 입력과 출력이 이어진다.
- 한 사람이 2개, 전체 10개까지 연다. 15분 동안 입력이 없거나, 1시간이 지나거나, 출력이 64MiB 를 넘으면 끊는다.
- 준비되면 `{"ready":true,"recorded":true}` 를 보낸다. Enter 로 보낸 줄은 셸에 보내기 전에 감사 기록(`pod.exec.command`, `detail.command`, `detail.session`, 필요하면 `approx`, `cancelled`)에 남는다. 남기지 못하면 그 입력은 보내지 않고 `record_failed` 로 끝낸다. 출력은 남기지 않는다.
- `end`: `ended`, `closed`, `idle`, `timeout`, `limit`, `shutdown`, `gone`, `no_shell`, `rejected`, `access_lost`, `record_failed`, `kubernetes_forbidden`, `policy_denied`, `forbidden`, `not_found`, `not_registered`, `too_many`, `bad_request`, `unavailable`.
- 감사 기록은 `pod.exec` 이고, 열기 전에 `started` 를 남기지 못하면 열지 않는다. 끝나면 `done`, `failed` 또는 거부를 남긴다. **입력과 출력은 어디에도 남기지 않는다.**
- 연결을 끊어도 컨테이너에서 실행한 프로그램은 남을 수 있다.

## POST /api/v1/live/resources/delete

로그인한 사용자의 쿠버네티스 신원으로 리소스 하나를 지운다. 요청은 `{ "kind": "Pod", "namespace": "shop", "name": "web-1", "uid": "…", "preview": false }` 다.

- YAML 로 볼 수 있는 종류에서 PersistentVolumeClaim 을 뺀 것만 지운다.
- KubeScope 의 `resource.delete`(워크로드로 정한 권한도 된다)와 쿠버네티스 RBAC(Pod 는 역할 `kubescope-user-pod-delete`, 나머지는 `kubescope-user-resource-delete`)이 **모두** 허용해야 한다. 바꾸는 권한이라 줄 때 만료가 필수다. 최고 관리자는 받지 않아도 된다.
- 항상 UID 를 확인하고 Background 로 지운다. 종료 대기는 바꿀 수 없고 강제 삭제는 없다. 정책도 이것을 강제한다. StatefulSet 의 `whenDeleted` 가 `Delete` 면 PVC 까지 지워지므로 409 `deletes_data` 다. 크기 조정도 `whenScaled` 가 `Delete` 인 StatefulSet 은 줄이지 않는다.
- 답: `{ "owner": "ReplicaSet web-x", "volatile": true, "argocd": false, "applied": true, "at": "…" }`. `owner` 는 관리하는 컨트롤러이고 없을 수 있다. `volatile` 은 Pod 에 emptyDir 나 임시 PVC 가 있다는 뜻이다.
- `preview` 와 감사 기록(`resource.delete`)의 단계는 위의 `workloads/change` 와 같다. 답을 받지 못하면 502 `unknown_result` 다.

## POST /api/v1/live/resources/yaml

```ts
// 요청
{ kind: string; namespace: string; name: string; uid: string }
// 응답 (Cache-Control: no-store). object 는 가린 뒤의 객체이고 화면이 YAML 로 바꾼다. masked 는 가린 곳의 수다
{ object: object; masked: number; readAt: string }
```
- KubeScope 의 `resource.yaml.view`(워크로드로 정한 권한도 된다)와 쿠버네티스 RBAC 의 `get` 이 **모두** 허용해야 한다. 최고 관리자도 자동으로 연결된 자기 RBAC 을 따른다. 읽은 객체의 UID 가 요청과 다르면 404 다.
- 정해 둔 종류만 된다 (`internal/backend/live/objects.go` 의 `readable`). Secret, ConfigMap, 오퍼레이터의 종류 등 나머지는 400 이다.
- env 의 값, command, args, probe 와 lifecycle 의 명령·헤더 값·주소의 `?` 뒤, csi `volumeAttributes` 와 flexVolume `options` 의 값은 `<가림>` 으로 바꾼다. `managedFields` 와 객체의 사본이 든 어노테이션(`last-applied-configuration` 등)은 뺀다. **다른 어노테이션의 값은 가리지 않는다.** 가린 객체는 적용(patch)에 쓰면 안 된다.
- 감사 기록(`resource.yaml.view`)에는 누가 무엇을 봤는지만 남고, 기록하지 못하면 주지 않는다. 나머지는 값 보기와 같다.

## GET /api/v1/problems/context?namespace=&at=

```ts
{ at: string;
  since: Record<string, string>;   // 문제 리소스의 uid → 시작 시각
  shared: Array<{ resource: Resource; since: string | null;
                  affected: Array<{ root: ResourceRef; status: Status; pods: number; since: string | null }> }>;
  changed: Array<{ resource: ResourceRef; at: string; keys: string[]; keysMore: boolean; keysHidden: boolean;
                   affected: Array<{ root: ResourceRef; status: Status; pods: number; since: string | null }> }> }
```
- 문제는 `error`, `degraded`, `pending` 이다. 시작 시각은 **마지막으로 문제가 아니던 기록 다음의 첫 기록**이다. 그 사이에 문제의 종류가 바뀌어도 이어진 것으로 본다. `resource.history` 로 볼 수 없는 리소스는 없고, 여러 Pod 의 시각은 하나라도 모르면 null 이다. 수집을 시작했을 때나 남아 있는 첫 기록에 이미 문제였다면 실제로는 더 먼저 시작했을 수 있다.
- `shared` 는 문제가 있는 Node·PersistentVolumeClaim·PersistentVolume 과, 그것을 쓰면서 **역시 문제가 있는** Pod 의 워크로드다 (`runsOn`, `uses`, `binds`). PV 가 문제면 그 PVC 는 따로 나오지 않는다. 원인이라는 뜻은 아니다. 볼 수 없는 리소스는 잇지 않는다. `namespace` 는 Pod 의 네임스페이스에 적용한다.
- `changed` 는 값이 바뀐 ConfigMap 과, 그것을 쓰면서(`uses`) **바뀐 뒤 1시간 안에 문제가 시작된** Pod 의 워크로드다. 워크로드마다 문제가 시작되기 직전의 변경 하나만 잇는다. 시작 시각을 모르면 잇지 않는다. 연결과 시간 순서만 맞는 것이며 원인이라는 뜻은 아니다. ConfigMap 의 `resource.history` 가 있어야 나온다.
- `keys` 는 바뀐 키 중 볼 수 있는 것이다 (`configmap.keys.view`). 볼 수 없는 키를 뺐으면 `keysHidden`, 에이전트가 다 싣지 못했으면 `keysMore` 가 true 다. 지워지거나 다시 만든 ConfigMap, Secret, 에이전트가 꺼져 있는 동안의 변경은 잇지 못한다.

## GET /api/v1/graph?namespace=&at=&status=&kind=

```ts
type EdgeType = "owns" | "runsOn" | "binds" | "selects" | "uses" | "scales" | "routes" | "protects" | "refers";
{ at: string;
  nodes: Array<ResourceRef & { status: Status; reason: string; quota?: { item: string; percent: number } }>; // quota 는 ResourceQuota 만: 가장 많이 찬 항목
  edges: Array<{ source: string; target: string; type: EdgeType }>;  // uid
  truncated: boolean;   // 노드가 2000개를 넘어 잘렸으면 true
}
```
- `owns`: 소유자 → 소유물. `runsOn`: Pod → Node. `binds`: PersistentVolumeClaim → PersistentVolume. `selects`: Service → Pod. `uses`: Pod → PersistentVolumeClaim·ConfigMap (볼륨, env, envFrom 이 가리키는 것. 모든 Pod 에 붙는 `kube-root-ca.crt` 는 뺀다)·ServiceAccount. `scales`: HorizontalPodAutoscaler → 워크로드. `routes`: Gateway → HTTPRoute → Service, Ingress → Service. GRPCRoute 는 HTTPRoute 와 같다. `protects`: PodDisruptionBudget → Pod (끝난 Pod 는 빼고, 라벨이 잘려 확실하지 않으면 잇지 않는다).
- `refers`: 공용 설정을 이름으로 가리키는 관계 (Pod → PriorityClass, PVC·PV → StorageClass, Ingress → IngressClass, Gateway → GatewayClass, VolumeAttachment → PV·Node). 선이 몰려서 그래프 응답에는 넣지 않고, 리소스 상세의 `related` 에만 온다.
- `routes` 는 설정에 적힌 연결이다. Gateway 가 실제로 받았는지는 HTTPRoute 의 상태(Accepted, ResolvedRefs)로 본다. 네임스페이스를 고르고 종류·상태·이름 조건이 없으면, `routes` 로 바로 이어진 다른 네임스페이스의 리소스도 함께 온다.
- 새 종류에서 수집하지 않는 것: HPA 의 현재 측정값, HTTPRoute 의 헤더·쿼리 값과 필터 내용, Gateway 의 인증서 참조, ServiceAccount 의 Secret 이름과 어노테이션, Ingress 의 TLS Secret 이름, StorageClass 의 parameters 와 어노테이션, VolumeAttachment 의 오류 메시지, 오퍼레이터 리소스(Cluster, InferenceService, Certificate, Workflow)의 spec·어노테이션과 정해 둔 것 밖의 상태.
- `namespace` 를 주면 그 네임스페이스의 리소스와, 그것이 가리키는 클러스터 범위 리소스(Node, PV)가 함께 온다.
- `status` 를 주면 그 상태인 노드와 그 소유 사슬(조상)만 온다 (예: `status=error,degraded,pending`).

## GET /api/v1/events?namespace=&uid=&severity=&reason=&q=&from=&to=&limit=&cursor=

최신순. `q` 는 message 부분 일치.

```ts
{ items: KubeEvent[]; nextCursor: string | null }
```

## GET /api/v1/changes?namespace=&uid=&kind=&from=&to=&onlyStatus=&limit=&cursor=

리소스 상태 관측의 흐름 (무엇이 언제 어떻게 바뀌었나). 최신순.
`onlyStatus=true` 면 상태가 실제로 바뀐 것(`status != prevStatus`)과 생성·삭제만.

```ts
{ items: Array<{ id: string; observedAt: string; change: "Created" | "Updated" | "Deleted";
                 resource: ResourceRef; status: Status; reason: string;
                 prevStatus: Status | null;      // 직전 관측의 상태. 첫 관측이면 null
                 root?: ResourceRef;             // 소유 사슬의 맨 위
                 transient?: true;               // 장애가 아닌 전환
                 phase?: "rollout" | "brief" }>; // transient 일 때의 갈래
  nextCursor: string | null }
```
`phase` 는 `rollout` 이면 배포 과정(새 Pod 가 뜨는 중이거나, 같은 워크로드에서 새 Pod 가 만들어지는 무렵 예전 Pod 가 준비에서 빠짐), `brief` 면 배포와 상관없이 잠깐 흔들렸다 회복한 것이다. 배포 과정은 끝나기 전에도 온다.

`root` 는 관측 이력을 따라 찾으므로 이미 지워진 Pod 에도 온다. 수집하지 않는 소유자에서 멈추고 Node 는 소유자로 보지 않는다. 자신이 맨 위거나 모르면 없다. `GET /events` 의 항목에도 대상(`object`)의 `root` 가 같은 규칙으로 온다.

에이전트가 뜰 때 보내는 현재 상태 스냅샷은 `change: "Created"` 로 오지만 이 목록에서는 뺀다 (실제 변화가 아니다).

## GET /api/v1/incidents?namespace=&from=&to=

지난 기간의 장애. 기본 구간은 최근 24시간이고 7일까지 볼 수 있다. 상태가 나빴던 구간을 리소스마다 찾아 워크로드(소유 사슬의 맨 위)별로 묶고, 10분 안에 붙은 것은 장애 하나로 합친다 (`internal/backend/incident`).

```ts
{ from: string; to: string; more: boolean;
  items: Array<{ id: string; root: ResourceRef;
                 start: string; end: string | null;      // 아직 이어지면 null
                 severe: boolean;                        // 짧아도 장애인 이유(크래시, OOM, 이미지 등)나 재시작이 있었다. 아니면 오래 이어진 저하
                 reasons: Array<{ reason: string; resources: number }>;   // 원인에 가까운 것이 먼저
                 restarts: number; oomKills: number;
                 members: Array<{ resource: ResourceRef; start: string; end: string | null; reasons: string[]; restarts: number; oomKills: number }>;
                 memberCount: number;
                 warnings: Array<{ resource: ResourceRef; reason: string; message: string; count: number; last: string }> | null }> }
```
- 컨테이너 재시작, 크래시 루프, OOM 은 바로 장애로 본다. 배포 중에 잠깐 생기는 전환(새 Pod 가 뜨는 동안의 준비 안 됨, 새 ReplicaSet 의 Pod 0개 등)은 5분 넘게 이어질 때만 장애다.
- Argo CD 의 OutOfSync(Git 과 다름)와 PersistentVolume 의 Released 는 장애가 아니다. Argo CD 앱 자체는 10분 넘게 나쁠 때만 장애로 보고, 같은 때 그 앱이 관리하는 워크로드의 장애가 있으면 거기에 합친다.
- 다른 조회와 같이 로그인한 사용자가 볼 수 있는 리소스만 쓴다.

## GET /api/v1/incidents/evidence?root=&start=&end=

장애 하나의 근거. `root` 는 워크로드의 uid, `start`·`end` 는 `/incidents` 가 준 구간이다 (`end` 가 없으면 지금까지).

```ts
{ from: string; to: string; truncated: boolean;
  findings: Array<{ code: string;                       // oom, crash, capacity, scheduling, quota, limitrange, volume, image, config, evicted, liveness, security, node, cpu, spec, manual, kubescope, k8saudit, rollout, deploy, configmap …
                    level: "cause" | "likely" | "context";   // 기록으로 확인됨 | 시간이 맞는 후보 | 참고
                    at?: string; resource?: ResourceRef; container?: string; data: object }>;
  restarts: Array<{ at: string; pod: ResourceRef; container: string; reason: string; exitCode: number | null; count: number }>;
  containers: Array<{ pod?: ResourceRef; name: string; image: string; requests?: object; limits?: object; memoryLimitBytes?: number; cpuLimitMicro?: number }>;
  usage: object | null }                                // /resources/{uid}/usage 와 같은 모양. 없으면 null
```
- 워크로드 아래의 관측에서 재시작, 종료 코드, 컨테이너 한도, 템플릿 변경(이미지·한도·복제본)과 바꾼 도구를 모은다. `kubectl annotate` 같은 잡음은 원인 후보에서 뺀다.
- `deploy` 의 `data.commit` 은 배포 커밋의 제목·작성자·PR, `data.change` 는 앱 경로를 마지막으로 바꾼 커밋이다 (저장소 연결이 있을 때만, `/rollouts` 와 같은 방법). `kubescope` 는 KubeScope 에서 끝까지 해낸 변경이다: `data` 는 `actor`, `login`, `action`(resource.patch, resource.delete, workload.restart, workload.scale, configmap.value.edit), `target`, `key`. 대상은 워크로드 아래 리소스의 UID 와 쓰는 ConfigMap 이름으로 잇고, 미리 보기와 거부된 것은 뺀다.
- `k8saudit` 는 API 서버 감사 로그의 사람의 변경이다 (감사 웹훅을 연결했을 때): `data` 는 `user`, `groups`, `impersonated`, `command`(`kubectl patch` 등), `verb`, `resource`, `subresource`, `namespace`, `name`, `sourceIP`, `changes`(경로와 안전한 값). 같은 때 같은 도구의 `manual` 은 빠진다.
- `quota` 와 `limitrange` 는 컨트롤러가 Pod 를 만들지 못한 `FailedCreate` 경고에서 온다. `quota` 의 `data` 는 `quota`(ResourceQuota 이름), `requested`, `used`, `limited`, `message`, `count` 이고, `limitrange` 는 LimitRange 의 최소·최대·비율에 걸린 것이다. 그 밖의 `FailedCreate`(ServiceAccount 없음 등)는 근거로 만들지 않는다.
- 격리로 ReplicaSet 이 놓아 준 Pod 처럼 구간 안에서 한때 하위였던 리소스도 넣는다. 보안 격리가 있으면 `security` 가 온다.

## GET /api/v1/quarantine?namespace=&at= · GET /api/v1/quarantine/{uid}

목록 응답에는 `label`(이 설치가 격리로 보는 라벨, backend 의 `QUARANTINE_LABEL`)과 `annotations`(`reason`, `quarantinedAt`, `originalLabels` 의 어노테이션 이름)가 함께 옵니다.

보안 탐지 도구가 격리 라벨(기본 `kubescope.io/quarantine`, Helm 값 `quarantine.label`)로 격리한 파드. 읽기만 하고, 볼 수 있는 파드만 나온다. 목록은 최근 7일이다.

```ts
{ from: string; to: string;
  items: Array<{ pod: ResourceRef; workload: ResourceRef | null; app: string; reason: string;
                 quarantinedAt: string | null; state: "held" | "gone" | "released"; stateAt: string; phase: string; node: string }> }
```
`/quarantine/{uid}` 는 격리 하나의 경과다: `{ quarantine, life[], security }`.

- `life[]` 는 `created | quarantined | replaced | restarted | deleted | released` 의 시각 순서다. `quarantined` 의 `by` 는 격리 라벨을 붙인 도구(managedFields 의 manager), `replaced` 의 `ref` 는 ReplicaSet 이 띄운 새 파드, `restarted` 는 격리 뒤 재시작 수와 마지막 종료다.
- `security` 는 Tetragon 이 그 파드에서 잡은 실행 시도다: `{ state: "ok" | "not_configured" | "forbidden" | "unavailable"; events: Array<{ at, policies, action, hook, process, parent, target, container, uid }>; truncated; from; to }`. `action` 은 `SIGKILL`(프로세스를 죽임), `OVERRIDE`(그 호출만 실패), `POST`(기록만)다. backend 에 `LOKI_URL` 이 없으면 `not_configured`, 명령줄은 로그처럼 다루므로 그 파드의 `pod.logs` 가 없으면 `forbidden` 이다. 격리 전 2시간부터 격리 뒤 30분까지, 2000줄까지만 읽는다.
- 같은 파드를 가리키는 채널 글(알림, 챗봇의 조사·조치)은 `GET /api/v1/channel-messages` 로 따로 읽고, 볼 수 있는 채널의 것만 온다.

## GET /api/v1/timeline?namespace=&from=&to=&buckets=

시간 막대용 집계. `buckets` 기본 120, 최대 300. 기본 범위는 최근 1시간.

```ts
{ from: string; to: string; bucketSeconds: number;
  buckets: Array<{ t: string;        // 구간 시작
                   warnings: number; // WARN 이벤트 수
                   events: number;   // 전체 이벤트 수
                   changes: number;  // 리소스 변화 수 (스냅샷 제외)
                   bad: number;      // error/degraded/pending 으로 바뀐 관측 수
  }> }
```

## GET /api/v1/usage/nodes

```ts
{ items: Array<{ node: string; cpuMilli: number; memoryBytes: number; at: string }> }  // 노드 이름순
```
노드의 **현재** CPU·메모리 사용량 (metrics-server). 에이전트에서 `KUBESCOPE_NODE_METRICS=true` 일 때만 채워지고, 3분 넘게
갱신되지 않은 노드는 빠진다. 가장 최근 값만 있다 — 과거 시점(`at`)의 사용량은 없다. 비율은 `Resource.summary.cpu`/`memory`
(할당 가능량)로 나눠 구한다.

## GET /api/v1/usage/volumes?namespace=

```ts
{ items: Array<{ namespace: string; name: string; usedBytes: number; capacityBytes: number }>; source: "prometheus" | "" }
```
PVC 의 **현재** 쓴 양과 크기. backend 에 `PROMETHEUS_URL` 이 있을 때만 채워진다(없으면 `items: []`, `source: ""`). 값은 kubelet 의
`kubelet_volume_stats_used_bytes`·`kubelet_volume_stats_capacity_bytes` 의 최근 10분 마지막 값이고, Pod 에 붙어 있는 볼륨만 있다.
볼 수 있는 PVC 만 준다. 질의에는 사용자가 쓴 글이 들어가지 않는다. Prometheus 오류는 `502 usage_unavailable` 이다.

## GET /api/v1/usage/pods?namespace=
## GET /api/v1/resources/{uid}/usage?minutes=60&at=

```ts
{ from: string; to: string; stepSeconds: number; truncated: boolean; source: "kubescope" | "prometheus";
  items: Array<{ uid: string; namespace: string; name: string; deleted: boolean;
                 points: Array<[unixSeconds: number, cpuMicro: number, memoryBytes: number]> }> }
```
- Pod 마다의 CPU(100만분의 1 코어)·메모리 사용량이다. 앞의 것은 지금 있는 Pod 의 최근 15분(2,000개까지), 뒤의 것은 그 Pod 나 그 리소스가 (몇 단계를 거쳐서든) 만든 Pod 의 `minutes`(5~2880)분이다 (지금 있는 것부터 30개까지). 더 있으면 `truncated` 다.
- 점 하나는 `stepSeconds` 동안의 **가장 큰 값**이고 시각은 그 안의 마지막 측정이다. CPU 와 메모리의 최댓값은 서로 다른 때일 수 있다. 측정값이 없으면 점도 없다 (0 이 아니다).
- `pod.metrics` 권한이 있는 Pod 만 나온다. 지워진 Pod 는 `resource.history` 도 있어야 한다. `AUTHZ_KUBERNETES=true` 면 `pods` 와 `pods.metrics.k8s.io` 를 모두 list 할 수 있어야 한다. 숨긴 Pod 를 짐작할 수 있어 합계는 주지 않는다. 볼 수 없는 리소스는 404 다.
- 에이전트에서 `KUBESCOPE_POD_METRICS=true` 일 때 30초마다 저장하고 `USAGE_RETENTION_HOURS`(기본 48) 동안 둔다. 이름이 아니라 UID 로 저장한다. 측정 구간이 그 Pod 가 만들어지기 전에 시작했거나 컨테이너 하나라도 읽지 못한 측정은 버린다.
- **Prometheus**: backend 에 `PROMETHEUS_URL` 을 주면 `minutes` 를 `RETENTION_DAYS` 일까지 쓸 수 있고(`/meta` 의 `usageMaxMinutes`), 기간이 DB 에 남은 범위보다 앞이면 Prometheus 에서 읽는다(`source: "prometheus"`). 볼 수 있는 Pod 를 위와 같은 권한으로 DB 에서 먼저 고르고, 그 Pod 들의 이름으로만 질의한다. 값은 cAdvisor 의 `container_cpu_usage_seconds_total`(창 안의 평균)과 `container_memory_working_set_bytes`(창 안의 가장 큰 값)를 Pod 마다 더한 것이고, 같은 이름으로 다시 만든 Pod 는 cgroup 경로의 UID 로 나눈다. Prometheus 의 오류 글은 로그에만 남고 응답은 `502 usage_unavailable` 이다.

## GET /api/v1/usage/nodes/history?minutes=360

```ts
{ from: string; to: string; stepSeconds: number;
  items: Array<{ node: string; points: Array<[unixSeconds: number, cpuMicro: number, memoryBytes: number]> }> }
```
- `PROMETHEUS_URL` 이 있을 때만 쓸 수 있다 (없으면 404 `not_configured`, `/meta` 의 `nodeHistory`). `minutes` 는 15 ~ `usageMaxMinutes`.
- node-exporter 의 값이다. CPU 는 idle·iowait·steal 을 뺀 사용, 메모리는 `MemTotal - MemAvailable`. `node_uname_info` 의 `nodename` 을 노드 이름으로 쓴다. 노드를 볼 수 있는(`resource.view`) 사람에게 그 노드만 준다.

## GET /api/v1/cluster/info?at=

```ts
{ at: string;
  nodes: Array<{ node: ResourceRef; kubelet: string; runtime: string; os: string; kernel: string; arch: string }>;
  components: Array<{ role: "control" | "network" | "storage" | "addon"; name: string; versions: string[]; pods: number }>;
  charts: Array<{ chart: string; version: string; appVersion: string; namespace: string; release: string; workloads: number; oldest: string | null;
                  app: (ResourceRef & { chart: string; version: string; sync: string; health: string; syncedAt: string | null }) | null;
                  install: string }>;       // 이 차트를 설치한 것 (installs 의 id)
  installs: Array<{ id: string;             // argo:<앱> 또는 helm:<네임스페이스>/<릴리스>
                    app: (ResourceRef & { sync: string; health: string }) | null;
                    workloads: Array<ResourceRef & { status: Status; reason: string }> }> }   // 문제가 큰 것부터
```
- 이미 수집한 것만 모은다. 로그인한 사용자가 볼 수 있는 리소스만 쓰므로, 권한이 좁으면 일부만 나온다.
- 구성 요소는 실행 중인 Pod 의 이미지로 찾고 버전은 태그다. 정해 둔 것만 찾는다. OCI 런타임(runc 등)은 쿠버네티스 API 에 없어서 알 수 없다.
- `installs` 는 워크로드의 Argo CD 추적 표시, 없으면 Helm 이 남긴 표시로 묶는다. `GET /catalog/objects` 의 CRD 에 오는 `installer` 와 같은 값이라, 어느 프로그램이 어느 종류를 들여왔는지 이을 수 있다. 차트의 `crds/` 디렉터리로 `helm install` 한 CRD 에는 표시가 없어 `installer` 가 비어 있다.
- 차트는 Deployment, StatefulSet, DaemonSet 의 `helm.sh/chart` 라벨과 Argo CD 앱의 차트 설정으로 찾는다. **Helm 의 릴리스 기록은 Secret 에 있어 읽지 않는다.** 그래서 Argo CD 를 쓰지 않고 이 라벨도 없는 차트는 나오지 않고, 업그레이드 기록도 없다. `version` 은 라벨의 값이고(없으면 빈 문자열), `app.version` 은 앱에 적은 값이다. `oldest` 는 가장 오래된 워크로드가 만들어진 때라 설치한 때와 다를 수 있다.

## GET /api/v1/security/reach?at=&namespace=&uid=

```ts
type Verdict = "allow" | "limited" | "deny" | "mixed" | "unknown";
type Peer = { target: ResourceRef; pods: number; verdict: Verdict; ports: string[]; except: string[]; blocked: "" | "egress" | "ingress" | "both" };
type Outside = { verdict: Verdict; items: Array<{ address: string; ports: string[] }> };   // limited 면 items 만 허용
{ at: string; collected: boolean; cilium: boolean;     // cilium: 도메인으로 허용하는 정책을 쓸 수 있다
  enforcement: { state: "found" | "none" | "unknown";  // 정책을 실제로 지키는 것
                 enforcers: Array<{ name: string; knows: string[]; source: ResourceRef | null; note?: string }>;
                 networkOnly: string[]; looked: string[] };
  unenforced: ResourceRef[];                           // 지키는 것이 모르는 정책이라 계산에서 뺀 것
  workloads: Array<{ target: ResourceRef; pods: number; ingress: Coverage; egress: Coverage; labels: Record<string, string>;
                     networks?: string[] }>;   // namespace 안의 것. networks: Multus 보조 네트워크 ("shop/macvlan (net1)")
  subject: { target; pods; ingress; egress; labels } | null;   // uid: 워크로드나 Pod, 또는 ns:이름
  in: Peer[]; out: Peer[];                             // 상대는 모든 네임스페이스
  outsideIn: Outside | null; outsideOut: Outside | null }
```
- `enforcement` 는 정책을 실제로 지키는 것이다. 돌고 있는 Pod 의 컨테이너 이름과 이미지(Cilium, Calico, Antrea, kube-router, AWS VPC CNI 정책 에이전트, Azure NPM, Weave Net, kindnet)와 노드의 kubelet 판(`+k3s`)으로 찾는다. 컨테이너 인자와 env 는 읽지 않는다. `source` 는 그 Pod 를 가진 DaemonSet(없으면 Pod, k3s 는 Node)이다. `none` 이면 정책이 적용되지 않을 수 있고, `networkOnly` 에 망만 맡는 CNI(Flannel)가 있으면 그 이유다. `unknown` 은 판단할 Pod 가 없을 때다.
- 수집한 NetworkPolicy, CiliumNetworkPolicy, CiliumClusterwideNetworkPolicy, AdminNetworkPolicy, BaselineAdminNetworkPolicy, Calico 의 NetworkPolicy·GlobalNetworkPolicy·Tier(`crd.projectcalico.org/v1`), Antrea 의 ClusterNetworkPolicy·NetworkPolicy·Tier(`crd.antrea.io/v1beta1`)로 계산한다. Calico·Antrea 의 종류는 기본 종류와 섞이지 않게 `NetworkPolicy.crd.projectcalico.org` 처럼 그룹을 붙여 저장한다. **요청을 실제로 보내지 않는다.** 보내는 쪽의 나가는 정책과 받는 쪽의 들어오는 정책이 모두 허용해야 `allow` 다.
- 한쪽의 계산 순서: AdminNetworkPolicy(priority 가 작은 것부터, 정책 안에서는 규칙 순서) → NetworkPolicy·Cilium 정책 → BaselineAdminNetworkPolicy → 허용. 관리자 정책에서 맞는 규칙의 `Allow`·`Deny` 가 곧 결과이고, `Pass` 면 NetworkPolicy 로 넘긴다. 기준선은 NetworkPolicy 가 고르지 않은 Pod 에만 쓴다. 같은 priority 끼리는 이름 순으로 본다.
- Calico 정책이 있으면 NetworkPolicy 자리에서 Calico 의 계층으로 계산한다. 계층은 Tier 의 `order` 순(없는 계층은 맨 뒤, 모으지 못한 default 계층은 1000000), 계층 안에서는 정책 `order` 순(없으면 맨 뒤, 같으면 이름 순)이다. 첫 번째로 맞는 규칙의 `Allow`·`Deny` 가 결과이고, `Pass` 는 다음 계층, `Log` 는 다음 규칙이다. 그 계층에 이 Pod 를 고른 정책이 있는데 맞는 규칙이 없으면 계층 끝에서 막힌다 (`defaultAction: Pass` 면 다음 계층). Kubernetes NetworkPolicy 는 default 계층의 order 1000 자리에 있다. 선택자 식(`==`, `!=`, `has()`, `in`, `not in`, `contains`, `starts with`, `ends with`, `!`, `&&`, `||`), `nets`·`notNets`, 포트(번호, `a:b`, 이름), 프로토콜을 본다. 서비스 계정·서비스 조건은 `unknown`, 호스트 끝점에만 쓰는 정책(`doNotTrack`, `preDNAT`, `applyOnForward`)은 뺀다. 이때 `tier` 는 `calico`, `rule` 은 `security 계층 2번째 규칙`(계층 끝에서 막혔으면 `security 계층`)이다.
- Antrea 정책이 있으면 계층(Tier)의 priority(기본 계층 Emergency 50, SecurityOps 100, NetworkOps 150, Platform 200, Application 250, Baseline 253), 정책 priority(같으면 클러스터 정책이 먼저), 규칙 순서로 첫 번째로 맞는 규칙이 정한다. `Allow`·`Drop`·`Reject` 가 결과이고 `Pass` 는 남은 계층을 건너뛰고 NetworkPolicy 로 넘긴다. Calico 와 달리 계층 끝에서 막지 않는다. Baseline 계층은 NetworkPolicy 가 고르지 않은 Pod 에만 쓴다. 모르는 계층의 정책은 읽지 못한 것으로 보아 `unknown` 이 된다. `group`, `serviceAccount`, `service`, `toServices` 는 계산하지 않아 `unknown` 이다. 이때 `tier` 는 `antrea`, `rule` 은 `securityops 계층 규칙 no-web(1번째)` 이다.
- 받는 Pod 가 Istio 메시에 들었으면(에이전트가 `istio-proxy` 컨테이너, `sidecar.istio.io/status`, `ambient.istio.io/redirection` 으로 알아 `spec.mesh` 에 적는다) 네트워크 정책이 열어 둔 통신을 메시가 한 번 더 거른다. PeerAuthentication 이 STRICT 면(워크로드 > 네임스페이스 > 루트 `istio-system`, 포트 설정이 앞선다) 메시 밖에서 오는 통신은 막힌다. AuthorizationPolicy 는 CUSTOM(외부 인가라 `unknown`) → DENY → ALLOW 순이고, ALLOW 정책이 걸려 있으면 맞는 규칙이 있어야 통한다. 출발지의 principals·namespaces 는 메시 안의 상대만 갖는다(신뢰 도메인은 보지 않는다). 메서드·경로·호스트 조건은 요청마다 달라 `l7: ["http"]` 로 "일부 요청만" 을 알린다. `when`, `requestPrincipals`, `remoteIpBlocks` 는 `unknown`. 웨이포인트에 거는 정책(`targetRefs`)은 뺀다. 이때 `tier` 는 `istio` 다. 에이전트는 이 두 종류의 spec(selector, action, rules, mtls)을 렌즈 칸과 별도로 그대로 남긴다.
- 포트를 정한 관리자 규칙은 그 포트만 정한다: `Deny` 는 `except` 로, `Allow` 는 아래 층이 막아도 그 포트를 `limited` 로 연다. 관리자 정책의 `nodes` 상대는 계산하지 않아 노드나 밖의 주소에는 `unknown` 이 될 수 있다.
- 지키는 것을 찾았는데 그 가운데 아무도 관리자 정책을 모르면(예: Cilium) 관리자 정책은 계산에서 빼고 `unenforced` 에 담는다. 지키는 것을 못 찾았으면 모두 넣는다.
- `limited` 는 정해진 포트만 통하는 것이다. `ports` 는 `8080/TCP`, `9000-9010/TCP`, `53`(모든 프로토콜) 모양이고, `except` 는 차단 규칙이 뺀 포트다. 이름으로 적은 포트는 받는 Pod 의 컨테이너 포트 번호로 바꾼다.
- `uid` 가 `ns:이름` 이면 네임스페이스의 모든 Pod 를 한 덩어리로 본다. 안쪽의 상대와는 자기 자신을 뺀 나머지로 계산한다.
- `mixed` 는 같은 워크로드의 Pod 마다 답이 다른 것이다 (일부만 격리됐거나 배포 중).
- 확실하지 않으면 `unknown` 이다: 너무 커서 잘린 정책, 해석하지 않는 조건(`toServices`, `toGroups`, 노드 조건 등), 수집하지 않는 라벨, Cilium 이 아닌 CNI 에서 Pod 주소에 걸린 `ipBlock`.
- 보지 않는 것: 상대가 그 포트를 듣고 있는지, 방화벽, Istio 밖의 서비스 메시(Linkerd 등)의 규칙, 노드를 고르는 Cilium 정책, Multus 보조 네트워크(MultiNetworkPolicy 포함). 보조 네트워크는 에이전트가 Pod 어노테이션 `k8s.v1.cni.cncf.io/network-status`(없으면 `k8s.v1.cni.cncf.io/networks`)에서 이름·인터페이스·주소만 읽어 `networks` 에 적는다. 주 네트워크와 MAC 은 버리고 여덟 개까지 싣는다.
- 권한은 `GET /security` 와 같다.

## GET /api/v1/security/reach/check?at=&from=&to=&port=&protocol=

```ts
{ at: string; from: ResourceRef;
  to: { kind: "workload" | "service" | "ip" | "name"; target: ResourceRef | null; host: string; pods: number };
  port: number; targetPort: string; protocol: string; verdict: Verdict;
  steps: Array<{ kind: "dns" | "service" | "egress" | "ingress"; verdict: Verdict; reason: string;
                 policies: ResourceRef[]; ports: string[]; except: string[]; l7: string[];
                 tier?: "admin" | "baseline" | "calico" | "antrea" | "istio"; rule?: string }> }   // 관리자 층, Calico, Antrea, Istio 가 정했으면 그 층과 규칙
```
- `from` 은 워크로드나 Pod 의 uid 또는 `ns:이름`, `to` 는 uid, `ns:이름`, Service 이름(`web`, `web.shop`, `web.shop.svc.cluster.local`), ClusterIP, Pod 주소, 바깥 도메인이나 IP. `protocol` 은 TCP(기본), UDP, SCTP.
- 이름으로 부르면 CoreDNS(`kube-system` 의 `k8s-app=kube-dns`)까지 UDP 53 이 통하는지를 `dns` 관문으로 먼저 본다.
- Service 는 연 포트와 받을 Pod 가 있는지 보고, Pod 의 포트(`targetPort`)로 바꿔 정책을 본다. `port` 를 비우면 Service 의 첫 포트다.
- `reason`: `no_policy`, `allowed`, `not_listed`(허용 목록에 없음), `denied`(차단 규칙), `host_network`, `unclear`, `served`, `port_not_served`, `no_backend`, `no_selector`. `l7` 이 있으면 HTTP 등의 내용으로 더 막힐 수 있다.
- `from` 을 찾지 못하면 404.

## GET /api/v1/security/reach/matrix?at=&namespace=

```ts
type Cell = { pairs: number; open: number; limited: number; unknown: number };   // 워크로드 쌍의 수. 나머지는 막힌 것
{ at: string; collected: boolean; namespaces: string[];
  rows: Array<{ target: ResourceRef; workloads: number; out: Cell[]; in: Cell[];   // namespaces 와 차례가 같다
                outsideOut: Outside; outsideIn: Outside }> }
```
- `namespace` 가 없으면 줄이 네임스페이스(`uid` 는 `ns:이름`), 있으면 그 안의 워크로드다.

## POST /api/v1/security/reach/test

출발지와 도착지를 여러 개씩 받아 워크로드마다 판정한다. 요청을 보내거나 정책을 적용하지 않는다. 본문은 `{ from: string[]; targets: { host: string; port: number; protocol: string }[]; yaml?: string }` 이다. `from` 은 20개까지(uid 나 `ns:이름`), `targets` 는 10개까지이고 `port` 0 은 정하지 않은 것이다. `host` 는 `/reach/check` 의 `to` 와 같다. `yaml` 은 `/reach/preview` 와 같고, 있으면 적용한 뒤의 답(`after`)과 `impact` 도 준다.

```ts
type Cell = { verdict: Verdict; stop: Step | null };   // stop: 판정을 정한 관문. allow 면 null
{ at: string; targets: To[];                           // 물어본 차례
  rows: Array<{ from: ResourceRef; pods: number; before: Cell[]; after: Cell[] | null }>;
  omitted: number;                                     // 워크로드가 300개를 넘어 싣지 못한 수
  policies: Array<{ kind; namespace; name; replaces }> | null; impact: ReachImpact | null }
```
- 받는 곳을 읽을 수 없거나 수가 넘으면 400, `from` 에 없는 것이 있으면 404.

## POST /api/v1/security/reach/preview

적용하지 않은 네트워크 정책이 바꿀 통신을 계산한다. 저장하거나 클러스터에 보내지 않는다. 볼 수 있는 조건은 `/security/reach` 와 같다.

본문은 `{ yaml: string }` 이다. 128KiB 까지, `---` 로 나눈 정책 10개까지 받는다. NetworkPolicy(`networking.k8s.io/v1`), CiliumNetworkPolicy·CiliumClusterwideNetworkPolicy(`cilium.io/v2`) 만 된다. 읽을 수 없으면 400 과 까닭을 돌려준다.

```ts
{ at: string;
  policies: { kind: string; namespace: string; name: string; replaces: boolean }[];  // replaces: 같은 이름의 정책을 바꾸는 것으로 계산했다
  impact: ReachImpact }

interface ReachImpact {
  workloads: number;             // 바뀐 정책이 고르는 워크로드 수
  changes: { from: ResourceRef | null; to: ResourceRef | null; before: ReachState; after: ReachState }[];
  omitted: number;               // 1000건을 넘어 싣지 못한 수
}
interface ReachState { verdict: "allow" | "limited" | "deny" | "mixed" | "unknown"; ports: string[]; except: string[] }
```

- 판정이나 포트가 달라진 통신만 싣는다. 새로 막힌 것, 새로 열린 것, 나머지 순서다.
- `from` 이나 `to` 가 null 이면 클러스터 밖이다. 이때 `ports` 는 허용한 주소와 포트다 (`github.com 443/TCP`).
- YAML 의 문법과 규칙의 모양만 본다. API 서버의 검사나 승인 정책은 거치지 않는다.

## GET /api/v1/security/policy-changes?at=&namespace=

`at` 까지 7일 동안 만들어지거나 규칙이 바뀌거나 지워진 네트워크 정책이다. 최근 것부터 100건까지. Pod 와 모든 정책의 이력을 클러스터 전체에서 볼 수 있어야 한다.

```ts
{ from: string; to: string; truncated: boolean;
  items: { at: string; change: "Created" | "Updated" | "Deleted"; policy: ResourceRef;
           before: object | null; after: object | null }[] }   // 규칙. 없었거나 너무 커서 저장하지 못했으면 null
```

라벨만 바뀐 것과, 에이전트가 멈춘 사이에 생겨 만든 때를 모르는 것은 뺀다. `namespace` 를 주어도 클러스터 전체에 적용되는 정책은 싣는다.

## GET /api/v1/security/policy-changes/impact?uid=&at=

그 변경으로 달라진 통신을 `ReachImpact` 로 준다. `uid` 와 `at` 은 목록의 `policy.uid` 와 `at` 그대로다. 그때 있던 Pod 와 정책으로 계산한다. 그 시각에 바뀐 것이 없으면 404 다.

## GET /api/v1/security/rbac?at=&namespace=

`{ at, collected, roles, bindings }`. 로그인을 켰으면 최고 관리자만 본다. 아니면 403. `namespace` 를 주면 그 네임스페이스와 클러스터 전체의 바인딩을 준다.

- `collected` 가 false 면 아직 수집하지 않은 것이다 (권한이 없다는 뜻이 아니다). 에이전트의 `KUBESCOPE_EXCLUDE_NAMESPACES` 에 있는 네임스페이스의 Role 과 RoleBinding 은 없다.
- `bindings[]`: `{ uid, kind, namespace, name, roleKind, roleName, role, subjects }`. `role` 은 `roles` 의 uid 이고, 빈 값이면 역할이 없어 아무 권한도 주지 않는다.
- `roles[]`: 바인딩에서 쓰는 역할만 준다. `{ uid, kind, namespace, name, aggregated, rules, risks }`. Secret 의 이름이 드러나지 않게, 규칙의 `resourceNames` 는 정해 둔 리소스(역할, ServiceAccount, 네임스페이스 등)만 수집한다. 이름으로 좁힌 규칙에는 항상 `nameCount` 가 있다.
- `risks[]`: `{ code, named }`. 규칙에 든 강한 권한이고 `named` 면 정해 둔 이름에만 쓸 수 있다. `all`(모든 것. 이때는 이것만), `rbac`(역할의 escalate, bind), `impersonate`, `tokens`(ServiceAccount 토큰 만들기), `secrets`(읽기), `exec`(exec, attach), `nodes`(nodes/proxy), `workloads`(Pod 를 실행하는 리소스를 만들거나 바꿈). 정해 둔 것만 찾으므로, 없다고 해서 안전하다는 뜻은 아니다. 정책(ValidatingAdmissionPolicy)이 막는 것은 반영하지 않는다.

## GET /api/v1/security?at=&namespace=

```ts
type Coverage = "covered" | "none" | "exempt" | "unknown";
{ at: string;
  collected: { networkPolicies: boolean; podSettings: boolean; reports: boolean };  // false = 없다가 아니라 모른다
  pods: Array<{ pod: ResourceRef; owner: ResourceRef | null;   // owner: 최상위 소유자
                ingress: Coverage; egress: Coverage;
                policies: ResourceRef[];                       // 이 Pod 를 고르는 네트워크 정책
                findings: Array<{ code: string; severity: "high" | "low"; containers: string[] }>;
                settings: boolean;                             // 권한 설정이 수집됐나
                partial: boolean }>;                           // 컨테이너가 많아 일부만 봤다
  policies: Array<ResourceRef & { pods: string[]; readable: boolean; detail: object }>;  // pods: 고르는 Pod 의 uid
  admission: Array<ResourceRef & { actions: string[]; resources: string[] }>;            // Kyverno
  results: Array<{ policy: string; counts: Record<string, number> }>;                    // pass, fail, warn, error, skip
  resultsOmitted: number;                                      // 보고서가 길어 세지 못한 결과 수
  violations: Array<{ policy: string; rule: string; result: string; severity: string;
                      resource: ResourceRef; exists: boolean; owner: ResourceRef | null }> }
```
- 네트워크는 **정책이 그 방향을 다루는지**만 말한다. 실제로 오간 통신이 아니고, `covered` 라도 정책이 모두 허용할 수 있다.
  Cilium 의 정책 적용 방식이 기본값(`default`)이라고 본다.
- `exempt`: hostNetwork Pod 는 Pod 네트워크 정책의 대상이 아니다.
- `unknown`: 아직 수집하지 않았거나, 정책이 너무 커서 잘렸거나, 수집하지 않는 라벨(네임스페이스 라벨 등)로 고르는 정책이다.
- 끝난 Pod(Succeeded, Failed)는 `pods` 에 없다.
- `findings` 는 Pod Security Standards 의 주요 항목이다 (AppArmor, SELinux, sysctl, procMount, 볼륨 종류는 보지 않는다).
  high 는 baseline 을, low 는 restricted 를 통과하지 못하는 항목이다.
  high: `hostNetwork` `hostPID` `hostIPC` `hostPath` `privileged` `capabilities` `hostPort` `seccompUnconfined`,
  low: `mayRunAsRoot`(매니페스트가 막지 않음. 이미지의 사용자는 모른다) `nonRootNotDeclared`(사용자는 정했지만 runAsNonRoot 를 적지 않음) `capabilitiesAdded`(NET_BIND_SERVICE 밖의 권한을 더함) `privilegeEscalation` `capabilitiesNotDropped` `noSeccomp`.
- 정책과 보고서는 이 응답에만 나온다. 리소스 목록, 그래프, 변화 기록, 시간 막대, 재연에는 넣지 않는다.
- `admission` 은 Kyverno 의 ValidatingPolicy·ImageValidatingPolicy·ClusterPolicy 와, 보는 네임스페이스의 NamespacedValidatingPolicy·NamespacedImageValidatingPolicy·Policy 다.
  `actions` 는 `Audit`·`Deny` 로 맞춘다 (ClusterPolicy·Policy 의 `Enforce` 는 `Deny`, 정하지 않으면 `Audit`). ClusterPolicy·Policy 는 검사·이미지 검사 규칙만 보고 `resources` 에 종류 이름(`Pod`)을 싣는다.
- 싣지 않는 것: Cilium L7 규칙의 내용(종류 이름만), Kyverno 의 검사식·패턴과 서명 설정, 보고서의 메시지, hostPath 경로.
- 에이전트에서 켠 종류만 온다 (`KUBESCOPE_EXTRA_RESOURCES`).

## GET /api/v1/rollouts?namespace=&from=&to=

구간 안에서 시작된 배포: Deployment 나 Argo Rollouts 의 Rollout 이 새 ReplicaSet 을 만든 때. 최신순. 기본 구간은 최근 6시간, 최대 24시간.

```ts
{ from: string; to: string; truncated: boolean;
  items: Array<{ workload: ResourceRef;       // Deployment 또는 Rollout
                 replicaSet: ResourceRef;     // 새로 만들어진 ReplicaSet
                 startedAt: string;
                 finishedAt: string | null;   // 워크로드가 다시 안정된 시각. 아직이거나 알 수 없으면 null
                 pods: number;                // 그 ReplicaSet 아래 구간 안에서 만들어진 Pod 수
                 changes: null | Array<{      // 앞 템플릿과 견줘 바뀐 이미지·요청·제한. 최근 50건까지
                   what: string;              // image | container | requests.cpu | requests.memory | limits.cpu | limits.memory
                   container?: string; from: string; to: string }> }>;
  syncs: Array<{ application: ResourceRef;    // Argo CD Application, 또는 Flux Kustomization·HelmRelease
                 revision: string; deployedAt: string; repoURL?: string; path?: string;
                 changed: Array<ResourceRef & { change: "Created" | "Updated" }> }> } // 새 ReplicaSet 없이 끝난 적용
```

Flux 는 배포 이력을 남기지 않는다. 리소스의 라벨(`kustomize.toolkit.fluxcd.io/name`, `helm.toolkit.fluxcd.io/name`)로 관리하는 Kustomization·HelmRelease 를 찾고, 쌓인 기록에서 그 리소스의 리비전(`status.lastAppliedRevision`, HelmRelease 는 `status.lastAttemptedRevision`)을 읽는다. `main@sha1:…` 꼴이면 커밋만 남긴다. Flux 의 `syncs` 는 구간 안에서 리비전이 바뀐 때이고, 그 무렵 생겼거나 `kustomize-controller`·`helm-controller` 가 쓴 리소스를 `changed` 에 담는다. 구간의 첫 기록은 앞 리비전을 몰라 세지 않는다.

`changes` 가 null 이면 비교할 앞 기록이 없는 것이고, 빈 배열이면 이미지와 요청·제한이 그대로인 배포다. 환경 변수 값은 저장하지 않아 비교하지 않는다.

## GET /api/v1/resources/{uid}/story?from=&to=

재연: 워크로드 하나(Deployment, StatefulSet, DaemonSet, Job, CronJob …)와 그 아래 것들에 구간 동안 일어난 일.
기본 구간은 `to` 이전 1시간, 최대 24시간. 새로 수집하는 것은 없고, 쌓인 관측과 Event 를 묶는다.

```ts
interface Point { at: string; status: Status; reason: string;
                  desired?: number; ready?: number; upToDate?: number; available?: number } // 파드 수는 워크로드·ReplicaSet 만
interface Member extends ResourceRef {
  owner: string;                 // 직속 소유자 uid. 워크로드 자신은 ""
  createdAt: string | null;      // 구간 안에서 만들어졌으면 그 시각. 그 전부터 있었으면 null
  deletedAt: string | null;      // 구간 안에서 지워졌으면 그 시각
  node?: string; images?: string[];   // Pod
  phases: Array<{ name: "scheduled" | "pulling" | "pulled" | "created" | "started" | "ready" | "killing"; at: string; playAt?: string }>;
  seenAt?: string;               // 그 전부터 있었지만 기록은 이때부터 있다 (만들어진 때는 모른다)
  deletedApprox?: boolean;       // 지켜보지 않는 사이에 사라졌다. deletedAt 은 없어진 것을 확인한 때다
  terminationInferred?: boolean; // 종료의 시작을 상태가 아니라 Killing 이벤트로 판단했다
                                 // Pod 의 생애. 단계마다 처음 일어난 시각, 시간순. 일어나지 않은(또는 구간 밖의) 단계는 없다
  points: Point[];               // 상태나 파드 수가 바뀐 시점들. 첫 점은 구간 시작 때의 상태(그때 있었다면)
}
{ from: string; to: string; recordedFrom: string | null;
  truncated: boolean;
  workload: Member;
  members: Member[];             // 워크로드 아래 전부 (ReplicaSet, Pod, Job …), 구간 안에서 지워진 것 포함
  steps: Array<{                 // 시간순. 최대 2000개 (넘으면 최근 것만, truncated=true)
    at: string; type: "event" | "change" | "edit" | "deploy" | "config" | "security"; object: ResourceRef; reason: string;
    // type=event: 구성요소가 남긴 기록
    source: string;              // deployment-controller, replicaset-controller, default-scheduler, kubelet … ("" 일 수 있다)
    message?: string; severity?: "INFO" | "WARN"; count?: number;
    // type=change: 생성·삭제와 상태가 바뀐 관측
    change?: "Created" | "Updated" | "Deleted"; status?: Status; prevStatus?: Status | null;
    // type=edit: 워크로드의 내용(spec 등)을 바꾼 도구. source = managedFields 의 manager
    //            (argocd-controller, kubectl-client-side-apply, kubectl-rollout, helm …), reason = "Apply" | "Update"
    // type=deploy: Argo CD 가 이 워크로드를 관리하는 Application 을 동기화했다. source = "argocd",
    //              object = Application, message = 커밋(리비전)
    // type=config: 그림(related)에 이어진 ConfigMap 의 값이 바뀐 것. object = ConfigMap, reason = "DataChanged".
    //              바뀐 키 중 볼 수 있는 것만 오고 값은 없다. 원인이라는 뜻은 아니다.
    keys?: string[]; keysMore?: boolean; keysHidden?: boolean;
    // type=security: 격리된 파드에서 Tetragon 이 잡은 것. 셸 접속, 차단(SIGKILL, OVERRIDE), 막지 못한 실행을 시각 순으로 넣고
    //                같은 시도는 묶는다. LOKI_URL 과 그 파드의 pod.logs 가 있어야 온다.
  }>;
  deploys: Array<{               // 구간 안(과 2분 앞)의 Argo CD 배포, 시간순. Application 을 수집하지 않으면 항상 []
    application: ResourceRef; revision: string; deployedAt: string;
    repoURL?: string; path?: string;
    automated: boolean | null;   // 자동 동기화였나. 그 배포의 작업 기록이 남아 있을 때만 안다 (보통 가장 최근 배포)
    username?: string;           // 수동이면 시작한 사용자
  }> }
```
- "누가" 의 한계: `edit` 는 도구 이름이지 사람이 아니다. `deploy` 의 `username` 은 Argo CD 가 기록한 수동 동기화의 사용자다. kubectl 로 직접 바꾼 사람은 감사 로그가 있어야 안다.
- 단계의 출처: `scheduled` 는 스케줄러의 `Scheduled`, `pulling`·`pulled`·`created`·`started`·`killing` 은 kubelet 의 Event, `ready` 는 Pod 가 처음 정상으로 관측된 때.
- Event 의 시각은 초 단위다. 같은 초의 단계는 위에 적은 순서로 둔다.

관계 그림에 쓰는 것도 같은 응답에 온다. 과거의 기록이므로 재연의 다른 부분과 같은 권한으로 거르고, 볼 수 없는 리소스는 관계에도 나오지 않는다.

```ts
{ related: Member[];             // 둘레의 리소스 (소유자, Service, 경로, Gateway, Node, PVC, PV, ConfigMap, ServiceAccount, HPA, PDB). 최대 80개. owner 는 늘 ""
  links: Array<{ source: string; target: string; type: EdgeType;   // refers 는 없다
                 spans: Array<{ from: string; to: string | null; fromApprox?: boolean }> }>;  // 이어져 있던 시간. to 가 null 이면 구간 끝까지
  linksApprox: boolean;          // 계산이 너무 커서 spans 가 구간 전체다. 양 끝이 모두 있을 때만 그린다
  relatedTruncated: boolean }    // 둘레의 리소스나 그 관측을 일부만 담았다
```
- `links` 는 관측에서 계산한 설정상의 연결이다 (`selects` 는 EndpointSlice 가 가리킨 시간). 실제 통신이나 장애의 원인을 뜻하지 않는다.
- **기록이 구간 중간에 시작됐으면** `recordedFrom`(아니면 null)과 `from` 이 첫 전체 목록을 다 받은 때가 된다. 처음 본 것은 만들어진 것이 아니다. `createdAt` 은 만들어지는 것을 봤거나, 지켜보지 않는 사이에 만들어졌고 쿠버네티스의 생성 시각이 구간 안일 때만 있다.
- **종료:** Pod 가 종료를 시작한 뒤의 상태는 `terminating` 이고, 그 사이의 PodFailed 는 오류로 치지 않는다. 종료 상태를 기록하지 않던 때의 것은 `Stopping container` 로 시작하는 마지막 Killing 뒤에 다시 정상이 되지 않고 지워졌을 때만 종료로 본다. 컨테이너만 다시 시작한 것은 종료가 아니다.
- **단계의 `playAt`:** 재생에 쓰는 시각이다. 단계는 이 순서로 온다. 이벤트의 `at` 은 초 단위라, 그 초 안에서 에이전트가 받은 시각을 쓴다. 받은 시각을 모르거나(반복된 이벤트, 전체 목록) 원인이 결과보다 늦어지면 앞뒤 단계 사이에 놓는다. 화면에는 `at` 을 적는다.
- **Service → Pod 의 `spans`:** 엔드포인트가 준비된 동안이다. 준비 상태가 없는 예전 기록이나 일부만 수집한 기록은 가리킨 Pod 를 모두 쓴다. `fromApprox` 면 `from` 은 이어진 것을 처음 안 때다.
- `spans` 의 시각은 관측한 때라, 실제로 바뀐 때보다 조금 늦을 수 있다.

## 채널 /api/v1/channels/* 와 /hooks/*

로그인을 켰을 때만 있다. 채널은 관리 영역 하나에 속하고 권한은 `channel.view`, `channel.ask`, `channel.act`, `channel.manage` 다. 쓰임과 본문의 예는 README 의 "채널" 에 있다.

- `GET|POST /channels`, `PUT|DELETE /channels/{id}`: 채널 목록, 만들기, 연결 조건 바꾸기, 지우기. 목록에는 챗봇 연결 상태 `bot` 이 함께 온다: `configured` (질문을 가져갈 받는 토큰이 있음), `seenAt` (챗봇이 `/hooks/questions` 로 마지막으로 가져간 때), `online` (3분 안). 화면은 이것으로 묻기·버튼 앞에 안내를 띄운다.
- `GET /channels/{id}/messages`, `POST /channels/{id}/read`: 글 읽기와 읽음 표시. `GET /channel-messages` 는 파드 하나를 가리키는 글을 볼 수 있는 채널에서 모은다.
- `POST /channels/{id}/ask`: 챗봇에게 묻기 (`channel.ask`, 한 사람이 1분에 5번). 연결 조건이 모두 `namespace` 를 정한 채널은 챗봇이 그 네임스페이스 안만 본다. 질문에 채널 밖이면서 묻는 사람이 볼 수 있는 네임스페이스 이름이 나오면 응답의 `outside` 에 담고 질문을 `confirm` 상태로 둔다.
- `POST /channels/{id}/questions/{qid}/scope` `{wide}`: `confirm` 상태의 질문을 넘긴다. `wide: true` 면 그 질문 하나만 묻는 사람의 권한 전체로 (`channel.ask.widen` 감사), 아니면 채널 안에서만. 묻는 사람만, 질문하고 10분 안에.
- `GET /rooms/access`, `POST /rooms/ask` 는 리소스 상세에서 묻는 "나만 보는 질문방" 이다.
- `POST /channels/{id}/messages/{message}/act`: 챗봇 글의 버튼 누르기 (`channel.act`). KubeScope 는 누른 것을 적어 둘 뿐 조치를 실행하지 않는다.
- `GET /fixes?open=true&namespace=&kind=&name=`, `GET /fixes/{id}`: 챗봇이 낸 수정안. 진행 글이 들어간 채널을 볼 수 있거나 초안 논의에 초대받았으면 보인다. 초대만 받았으면 `invited: true` 이고 `channel`, `message`, `investigation` 이 없다. 진행 글이 채널에 없으면 같은 Slack 스레드(`thread`)의 보고서 카드가 있는 채널로 본다. `namespace`·`kind`·`name` 은 대상 하나가 모두 맞는 것만. `actions` 는 지금 누를 수 있는 버튼, `acting` 은 누른 뒤 챗봇이 처리하는 중인 것이다. 상세에만 `diff`, 진행 글(`message`), 조사(`investigation`: 진행 글이 달린 스레드의 첫 글과 수정안을 만들기 전에 달린 답글, 20개까지)가 있다.
- `GET /fixes/{id}/pull`: 수정안 PR 의 지금 상태(열림·병합·닫힘, 리뷰한 사람마다 마지막 판정, head 커밋의 검사). 연결한 GitHub App 으로 읽고 1분 기억한다. 읽지 못하면 `pull: null` 과 `reason`(`no_pr`, `not_linked`, `unreadable`).
- `GET /fixes/{id}/review`: 수정안 PR 의 바뀐 파일(`files`: 경로, 상태, 더한·뺀 줄, `patch`, 너무 크면 `truncated`), 줄 댓글 스레드(`threads`: 경로, 줄, `side` LEFT·RIGHT, 해결·낡음, 댓글), 일의 차례(`events`: opened · committed · reviewed · commented · merged · closed · reopened · ready · draft · force_pushed · review_requested)와 `headSha`. 연결한 GitHub App 으로 읽고 1분 기억한다. 스레드를 읽지 못하면 `noThreads`. 읽지 못하면 `review: null` 과 `reason`.
- `POST /fixes/{id}/review/{action}`: 수정안 PR 에 내 GitHub 계정으로 쓴다. 수정안을 볼 수 있어야 하고, 그 저장소 앱으로 GitHub 계정을 이었어야 한다(아니면 409 `github_not_linked`). `comment` `{head?, comment: {path, line, side: LEFT|RIGHT, startLine?, body}}`, `reply` `{replyTo: 댓글 id, body}`, `resolve`·`unresolve` `{thread}`, `submit` `{head?, event: COMMENT|APPROVE|REQUEST_CHANGES, body?, comments?}`(줄 댓글 50개까지), `note` `{body}`(PR 대화 댓글). 글은 20000자까지. GitHub 가 거절하면 403 `github_forbidden` 또는 400 `github_rejected`(GitHub 의 까닭). 감사 기록 `fix.review`(글 내용 없음). 쓴 뒤 그 PR 의 기억을 버린다.
- `POST /fixes/{id}/act` `{"action": "act_fix_pr"}`: 수정안 버튼을 누른다. 수정안이 보이는 채널의 `channel.act` 가 있어야 한다("기타 알림" 은 최고 관리자). 지금 `actions` 에 있는 버튼만 되고, 같은 버튼은 1분 안에 다시 누를 수 없다(429). 누른 것은 채널 버튼과 같이 챗봇이 가져가 Slack 진행 글에서 누른 것처럼 처리하고, 감사 기록에 `fix.act` 로 남는다.
- `GET /fixes/{id}/talk`: PR 을 올리기 전 초안의 논의. `{draft, open, manage, members, comments}`. `draft` 는 지금 초안의 표시, `open` 은 댓글을 달 수 있는지(PR 전), `manage` 는 초대하고 다시 쓰게 할 수 있는지다. 댓글의 `line` 은 지금 초안(`diff`)의 몇 번째 줄인지(0부터)이고, 지난 초안의 줄이면 없고 `quote` 만 남는다. `reply` 는 다시 쓴 챗봇의 답이다.
- `POST /fixes/{id}/comments` `{"body", "line"?, "draft"?, "parent"?}`: 초안에 댓글을 단다. 수정안을 볼 수 있으면 된다. 줄 댓글은 보던 `draft` 를 함께 보내고, 그 사이 초안이 바뀌었으면 409 `draft_changed`. PR 을 올렸거나 끝났으면 409 `talk_closed`. 한 수정안에 200개, 하나에 2,000자까지.
- `PUT /fixes/{id}/comments/{comment}/resolved` `{"resolved": true}`, `DELETE /fixes/{id}/comments/{comment}`: 해결로 두거나 다시 열고, 자기 댓글을 지운다(답글이나 챗봇의 답이 달리면 지울 수 없다).
- `GET /fixes/{id}/people?q=`, `PUT /fixes/{id}/members/{user}`, `DELETE /fixes/{id}/members/{user}`: 이름 두 글자 이상으로 사람을 찾아 초대하고 뺀다. 그 채널의 `channel.act` 가 있어야 한다(초대받은 사람은 자기만 뺄 수 있다). 초대는 그 수정안 하나를 보는 것만 준다. 감사 기록에 `fix.invite`, `fix.uninvite`.
- `GET /fixes/news` → `{"fixes": 2}`: 초안 논의에 새 글이 있는 수정안 수. 수정안마다의 수는 `news` 다. 열어 보지 않은 초대, 남이 단 새 댓글, 챗봇이 다시 쓰고 단 답을 세고, 논의에 든 사람(초대받은·초대한·만든·댓글을 단 사람)에게만 센다. PR 을 올리면 세지 않는다.
- `PUT /fixes/{id}/seen` `{"comment": 7, "round": 1}`: 화면에 보인 마지막 댓글과 다시 쓰기 번째까지 읽은 것으로 적는다.
- `POST /fixes/{id}/revise` `{"comments": [1, 2]}`: 고른 댓글(20개까지)과 답글을 챗봇에게 넘겨 초안을 다시 쓰게 한다. `channel.act` 가 있어야 하고, 챗봇이 `act_fix_revise` 버튼을 보낸 때만 된다. 쓴 사람의 이름은 넘기지 않는다. 버튼과 같이 `fix.act` 로 남는다.
- `GET|POST /channels/{id}/hooks`, `GET|POST /channel-hooks`, `DELETE /channel-hooks/{id}`: 받는 토큰. 채널에 묶인 것과 묶이지 않은 것(최고 관리자)이 있다.

`/hooks/*` 는 `/api` 밖이라 공개 주소(web)로는 나가지 않고, 받는 토큰(`Authorization: Bearer`)으로만 부른다.

- `POST /hooks/alertmanager`: Alertmanager 의 webhook 본문 그대로.
- `POST /hooks/messages`: 챗봇 같은 프로그램의 글. `reply_to` 가 있으면 질문의 답, 같은 `key` 면 한 줄을 고친다.
- `POST /hooks/fixes`: 챗봇이 낸 수정안 하나를 통째로 (채널에 묶이지 않은 토큰만). 같은 `id` 면 한 줄을 고친다. `place` 는 진행 글의 key, `thread` 는 진행 글이 달린 Slack 스레드, `slack` 은 진행 글이 있는 Slack 채널 ID 다. `actions` 는 지금 누를 수 있는 버튼(`act_fix_` 로 시작하고 값이 그 수정안 `id` 인 것, 4개까지)이다. 본문 256KiB 까지. `review` `{round, replies: [{comment, done, text}]}` 는 댓글로 다시 쓴 결과다. 같은 `round` 는 한 번만 적고, `done` 인 댓글은 해결로 둔다.
- `GET /hooks/questions?wait=`: 챗봇이 아직 가져가지 않은 질문과 눌린 버튼(`actions`)을 가져간다. 최대 20초 기다린다.

## 대화 도구 계정 연결 /api/v1/chat-links/* 와 /hooks/chat-links/*, /hooks/delegations

로그인을 켰을 때만 있다. Slack 같은 대화 도구의 계정(`provider`, `team`, `user`)을 KubeScope 사용자에 잇는다. 이어진 사람이 대화 도구에서 물으면 챗봇은 채널 질문과 같은 규칙으로 그 사람의 권한(15분 토큰과 `scope`)을 받아 조회한다. 이름이나 메일로 저절로 잇지 않는다. 챗봇이 그 사람에게만 보낸 일회용 링크를, KubeScope 에 로그인한 본인이 열어 확인해야 이어진다. 대화 도구의 계정 하나는 KubeScope 사용자 하나에만 이어진다.

`provider`, `team`, `user` 는 1~64자의 영문·숫자·`_.-` 다 (예: `slack`, `T123`, `U456`).

챗봇이 부르는 곳 (채널에 묶이지 않은 받는 토큰만. 채널에 묶인 토큰이면 403 `forbidden`):

- `POST /hooks/chat-links` `{"provider","team","user"}` → `{"url":"<PUBLIC_URL>/link/chat?code=…","expiresIn":600}`. 링크는 10분 동안 한 번만 쓸 수 있고 계정마다 하나다 (새로 만들면 전의 것은 쓸 수 없다). 챗봇은 이 링크를 요청한 사람에게만(DM) 보낸다. `PUBLIC_URL` 이 없으면 503.
- `POST /hooks/chat-links/remove` `{"provider","team","user"}` → `{"removed":true|false}`. 대화 도구에서 연결을 끊는다. 감사 기록 `chat.unlink`.
- `POST /hooks/chat-links/status` `{"provider","team","user"}` → 이어져 있으면 `{"linked":true,"user":"<표시 이름>","scope":{…}}`, 아니면 `{"linked":false}`. 챗봇의 권한 확인 명령용이다. 토큰을 만들지 않고 감사 기록도 남기지 않는다. 범위를 정하지 못하면 `scope` 가 없다.
- `POST /hooks/delegations` `{"provider","team","user","question"}` → 이어져 있고 사용 중지되지 않았으면 `{"linked":true,"user":"<표시 이름>","token":"kst_…","scope":{…}}`, 아니면 `{"linked":false}`. `scope` 는 `/hooks/questions` 의 질문에 붙는 것과 같은 모양이고 네임스페이스로 줄이지 않는다. 범위를 정하지 못하면 `token` 없이 빈 `scope` 만 준다. 토큰은 15분 뒤 만료되고 토큰 목록에 보이지 않으며, 그 토큰으로 한 일의 행위자는 `chatbot:<provider>/<user>` 다. 감사 기록 `chat.delegate` (질문은 앞 200자).

화면 (로그인 세션):

- `GET /chat-links/code?code=` → `{"provider","team","user","expiresAt"}`. 링크를 쓰지 않고 확인 화면에 보인다. 없거나 만료면 404.
- `POST /chat-links/claim` `{"code"}` → `{"id","provider","team","user","createdAt"}`. 링크의 계정을 내 계정에 잇고 링크를 쓴다. 다른 사용자에 이어져 있었으면 옮긴다. 감사 기록 `chat.link`.
- `GET /chat-links` → `{"items":[{"id","provider","team","user","createdAt"}]}`: 내 연결. `DELETE /chat-links/{id}` → 204: 내 연결만 끊는다. 감사 기록 `chat.unlink`.

## POST /mcp

[MCP](https://modelcontextprotocol.io) 서버다 (Streamable HTTP, 상태 없이 JSON 으로 답함). API 토큰(`Authorization: Bearer`)만 받고 로그인 세션은 받지 않는다. 공개 주소로는 나가지 않는다.

도구는 `find_resources`, `resource_state`, `recent_changes`, `cause_chain`, `current_problems`, `incidents`, `incident_evidence` 이고 모두 읽기만 한다. 토큰 주인의 권한으로 걸러서 주고, 부를 때마다 감사 기록(`mcp.tool`: 도구 이름과 인자)을 남기며, 남기지 못하면 결과도 주지 않는다. 답은 60KiB 에서 자른다.

## 저장소 연결: /api/v1/access/github (권한 `setting.github`)

GitHub App 을 화면에서 만들어 잇는다. 개인 키는 어떤 응답에도 나오지 않는다.

- `GET /api/v1/access/github` → `{available, reason, app, problem?, installations, permissions}`
  - `available` 이 false 면 `reason` 에 이유 (`SECRET_KEY`, `PUBLIC_URL` 미설정).
  - `app`: `{id, slug, name, owner, url, installUrl, createdAt, createdBy}` 또는 null.
  - `installations`: `[{id, account, selection: all|selected, url, suspended, repos: ["owner/name"]}]`. 부를 때마다 GitHub 에서 읽는다 (설치마다 저장소 100개까지).
  - `problem`: 앱은 있는데 GitHub 에 물을 수 없을 때의 이유 (열쇠가 바뀜, 앱이 지워짐, GitHub 에 닿지 못함). 이때도 200 이다.
- `POST /api/v1/access/github/manifest` `{name, org?}` → `{action, manifest}`. 화면이 `manifest` 를 같은 이름의 폼 필드로 `action` 에 POST 한다. 이미 연결돼 있으면 409 `exists`, 쓸 수 없으면 409 `unavailable`.
- `GET /api/v1/access/github/callback?code=&state=`: GitHub 가 브라우저를 돌려보내는 곳. state 는 시작한 사람의 것만, 한 번만, 1시간 안에 받는다. 항상 `/access?view=github&result=<connected|expired|refused|forbidden|unavailable|failed>` 로 303.
- `DELETE /api/v1/access/github` → 204. 저장한 개인 키를 지운다. GitHub 의 앱은 남는다.

감사 기록: `github.connect.start`, `github.connect`, `github.disconnect`.

사람마다 GitHub 계정 잇기 (누구나, 자기 것만). 토큰은 어떤 응답에도 나오지 않는다.

- `GET /api/v1/access/me/github` → `{available, callback, apps: [{id, slug, owner, ready, login?, linkedAt?, expiresAt?}]}`. `ready` 는 관리자가 그 앱의 client secret 을 넣었나, `expiresAt` 은 갱신 토큰이 끝나는 때.
- `POST /api/v1/access/me/github/{앱 ID}/link` `{returnTo?}` → `{url}`. 화면이 `url`(GitHub 의 허락 화면)로 간다. `returnTo` 는 이 사이트 안의 경로만 받고, 아니면 `/access?view=mine`. 앱에 client secret 이 없으면 400.
- `GET /api/v1/access/me/github/callback?code=&state=`: GitHub 가 돌려보내는 곳. state 는 시작한 사람의 것만, 한 번만, 10분 안에 받는다. 항상 `returnTo?github=<linked|denied|expired|refused|forbidden|unavailable|failed>` 로 303.
- `DELETE /api/v1/access/me/github/{앱 ID}` → 204. 저장한 토큰을 지우고 GitHub 에서도 허락을 거둔다(거두지 못해도 지운다).
- `PUT /api/v1/access/github/{앱 ID}/client` `{secret}` (최고 관리자) → `{clientId}`. 예전에 만든 앱의 client secret 을 넣는다. client id 는 앱 키로 GitHub 에 묻는다.

`GET /api/v1/access/github` 의 앱마다 `userLink`(사람마다 계정을 이을 수 있나)가 붙는다. 앱의 요구 권한에서 `pull_requests` 는 `write` 다.
재연(`GET /api/v1/resources/{uid}/story`)의 `deploys[]` 에는 연결한 앱이 그 저장소를 읽을 수 있으면 `commit` 이 붙는다: `{repo, sha, title, author, at, url, pulls: [{number, title, url, author, mergedAt?}]}`. 못 읽으면 필드가 없다. GitHub 조회에는 요청마다 3초까지만 쓴다.
리소스 상세(`GET /api/v1/resources/{uid}`)에는 `origin` 이 붙을 수 있다: 만들어질 때 적용돼 있던 Argo CD 배포. `deploys[]` 와 같은 모양(`commit` 포함)에 `via`(Application 이 직접 관리하는 리소스, 자기 자신이면 없음), `anchor`·`anchoredAt`(배포를 고른 기준: ReplicaSet 아래의 파드면 그 ReplicaSet 을 처음 본 때, 그 밖은 자신을 처음 본 때)이 더해진다. 관리하는 Application 이 없거나 이력이 거기까지 닿지 않으면 필드가 없다.
`commit.source` 는 커밋 제목에 적힌 다른 커밋이다 (같은 모양, 한 단계만). 같은 저장소를 먼저, 그다음 앱이 읽을 수 있는 다른 저장소 다섯 곳까지 찾고, 못 찾으면 필드가 없다.
`commit.issues` 는 커밋 메시지의 `#번호` 와 PR 본문이 닫는다고 적은 번호 중 읽을 수 있는 이슈다 (`{number, title, url, state, author}`, 다섯 개까지). `GET /api/v1/access/github` 의 `installations[].permissions` 는 설치가 실제로 받은 권한, `missing` 은 아직 받지 못한 권한 이름, `app.permissionsUrl` 은 권한을 바꾸는 GitHub 화면이다.
배포 기록(`GET /api/v1/rollouts`)의 각 줄에도 `origin` 이 붙는다 (최근 50건까지, 리소스 상세와 같은 모양). Argo CD 가 관리하지 않고 Flux 가 관리하면 그 Kustomization·HelmRelease 가 `application` 자리에 온다.
앱은 여럿 둘 수 있다. `GET /api/v1/access/github` 는 `{available, reason, permissions, apps: [{id, slug, name, owner, url, installUrl, permissionsUrl, createdAt, createdBy, problem?, installations, missing}]}` 를 준다 (예전의 최상위 `app`, `installations`, `missing`, `problem` 은 앱마다로 옮겼다). GitHub 의 답은 기다리지 않는다: 20초 안에 받은 설치 목록이 없으면 앞서 받은 것(없으면 빈 목록)에 `checking: true` 를 붙여 바로 주고 뒤에서 묻는다. `?fresh=1` 이면 새로 묻고 기다린다. 끊기는 `DELETE /api/v1/access/github/{앱 ID}`. 연결된 앱이 있어도 `POST …/manifest` 로 더 만들 수 있다.

## API 서버 감사 웹훅 POST /api/v1/ingest/k8s-audit

쿠버네티스 API 서버가 감사 이벤트(audit.k8s.io/v1 EventList)를 보내는 곳이다. 사람의 로그인이 아니라 에이전트와 같은 수신 키(`Authorization: Bearer <키>`)로 확인하고, 키로 클러스터를 정한다. 설정은 `deploy/k8s-audit/` 와 안내의 "API 서버 감사 로그".

- `ResponseComplete` 단계에서 다음만 남긴다. 컨트롤러·노드·kube-system 서비스 계정, KubeScope 와 Argo CD 의 요청은 버린다.
  - create, update, patch, delete 가운데 성공한 것(2xx, exec 의 101)과 막힌 것(401, 403)
  - Secret 의 get, list (본문 없이 누가 어떤 이름을 읽었는지)
- 장애 증거에는 성공한 변경만 쓴다. 막힌 것, Secret 읽기, exec 는 보안 관제가 쓴다.
- 바꾼 내용은 patch 본문의 경로와, 이미지·복제본·자원 같은 안전한 칸의 값만. Secret 은 키 이름도, ConfigMap 은 값을 남기지 않는다.
- 같은 `auditID` 는 한 번만 저장한다. 저장하지 못하면 503 을 주어 API 서버가 다시 보내게 한다.

## 비용 /api/v1/cost

요청량, 최근 24시간 사용량 p95, PVC 크기, 노드 할당 가능량으로 한 달(730시간) 비용을 추정한다. 계산은 `internal/backend/cost` 에 있다.

| 요청 | 응답 |
|---|---|
| `GET /cost?namespace=` | `{price, rates, summary, workloads, namespaces, orphans, nodes}`. 보는 사람이 볼 수 있는 Pod·PVC 만 세고, 사용량은 사용량 권한이 있는 Pod 만 쓴다. `nodes` 와 PV 는 범위가 없는 사람(최고 관리자)에게만, 그 밖에는 `null` |
| `GET /cost?namespace=&part=requests` | 사용량을 읽지 않고 먼저 주는 것. 모양은 같고 `partial: true` 이며, 줄일 곳(`workloads`), 절감액, 놀고 있는 몫, 효율은 비어 있다 |
| `GET /cost/price?cluster=` | 단가. 정하지 않았으면 기본 단가(AWS 일반)와 `default: true`. 권한 `setting.cost` |
| `PUT /cost/price?cluster=` `{mode, currency, cpuHour, memoryGbHour, storageGbMonth, nodeMonth}` | 단가를 바꾼다. `mode` 는 `rate`(자원 단가)나 `node`(노드 한 대 월 비용), `currency` 는 `USD`·`KRW`. 맞지 않으면 400. 감사 기록 `cost.price.update`. 권한 `setting.cost` |

- `summary.efficiency` 는 사용 ÷ 요청이다 (Pod 마다 사용을 요청으로 자른다). 사용량을 아는 Pod 가 없으면 `null`.
- 줄일 곳은 요청이 추천(p95 + 20%)의 1.5배를 넘는 워크로드다. `under: true` 면 요청이 사용보다 작다.
- 추천은 Prometheus 가 있으면 14일 최대에서 낸다. 아직 읽는 중이면 `refining: true` 와 함께 24시간 p95 로 먼저 답하고, 잠시 뒤 다시 물으면 바뀐다.
- 남는 노드는 요청 합이 할당 가능량의 20% 아래인 노드다 (CPU·메모리 둘 다).
- PVC 크기는 agent 가 `spec.request`, `status.capacity` 로 보낸다. 그 전에 들어온 PVC 는 크기를 몰라 금액에서 뺀다 (`summary.unknownSize`).

## 보안 관제 /api/v1/siem/*

권한은 넷이다. 경보·요약·규칙·설정 조회는 `siem.alert.view`, 경보 상태와 메모는 `siem.alert.manage`, 이벤트 조회는 `siem.event.view`, 규칙과 설정 바꾸기는 `siem.rule.manage`.

KubeScope 감사 기록, API 서버 감사, 보안과 관련된 Warning 이벤트(정책 거절, 이미지 서명 실패, 쫓아냄)를 30초마다 보안 이벤트 한 형식으로 옮기고, 규칙으로 경보를 만든다. 로그인을 켰을 때만 돈다. 백엔드가 여럿이어도 한 곳만 돈다 (advisory lock).

```mermaid
flowchart LR
  A[감사 기록] & K[API 서버 감사] & E[Warning 이벤트] -->|30초마다| S[(보안 이벤트)]
  S --> R{규칙} --> L[(경보)] -->|medium 이상| C[채널]
```

- **보안 이벤트:** `{seq, at, source, ref, category, action, actor, actorKind, sourceIp, namespace, kind, name, node, outcome, severity, summary, detail}`.
  - `source`: `kubescope`, `k8s-audit`, `k8s-event`.
  - `category`: `auth`, `access`, `read`, `change`, `exec`, `runtime`.
  - `severity`: `info`, `low`, `medium`, `high`, `critical`.
  - `ref` 는 원천의 줄이다 (예: `audit_log:12`).
  - 값(Secret, ConfigMap, 환경 변수)은 원천에도 없으므로 여기에도 없다.
- **경보:** 같은 규칙과 같은 열쇠(사람, IP, 노드 등)로 열린 경보가 있으면 새로 만들지 않는다. 그 경보의 횟수와 마지막 시각만 올린다.
  - 확인한 경보는 심각도가 오르면 다시 열린다.
  - 닫은 뒤 다시 걸리면 새 경보가 생긴다.
- **규칙:** 코드에 있다. 처음 돌거나 다시 켠 규칙은 그때부터 본다.
  - `login-failures`: 로그인 실패 반복
  - `denied-burst`: 권한 밖 시도 반복
  - `secret-reads`: Secret 대량 읽기
  - `grant-then-sensitive`: 권한 받은 뒤 민감한 일
  - `root-grant`: 최고 관리자 지정
  - `guard-change`: 사람이 권한, 허용 정책, 웹훅, 네트워크 정책을 직접 바꿈
  - `node-shell`: 노드 셸
  - `terminal-flagged`: 터미널 이상 판단
  - `protected-namespace`: 보호 네임스페이스 변경
  - `off-hours-change`: 업무 시간 밖 바꿈
- **알림:** `SIEM_NOTIFY_SEVERITY`(기본 `medium`) 이상의 새 경보와, 심각도가 오른 경보를 채널에 보낸다.
  - 출처는 `siem` 이고 라벨은 `alertname=KubeScopeSecurity`, `rule`, `severity` 다.
  - 채널 연결 조건의 출처로 `siem` 을 고를 수 있다.
  - 닫으면 그 줄이 해결됨으로 바뀐다.
- **보존:** 보안 이벤트는 `SIEM_RETENTION_DAYS`(기본 90)일 동안 둔다. 닫은 경보는 1년 동안 둔다.

| 요청 | 내용 |
|---|---|
| `GET /siem/alerts?status=&severity=&before=` | `{ items, next }`. `status` 는 `active`(닫지 않은 것), `open`, `ack`, `closed`. `severity` 는 그 이상 |
| `GET /siem/alerts/{id}` | `{ alert, events }`. 근거 이벤트는 최근 50개, 오래된 것부터 |
| `POST /siem/alerts/{id}` `{status, note}` | `open`, `ack`, `closed`. 닫은 경보는 바꿀 수 없다 (404). 감사 기록 `siem.alert.<status>` |
| `GET /siem/events?q=&actor=&namespace=&source=&category=&outcome=&severity=&from=&to=&before=` | `{ items, next }`, 최근 것부터 100개씩 |
| `GET /siem/summary` | `{open, acked, high, events, denied}`. 경보는 지금 상태(`high` 는 닫히지 않은 높음·치명), 이벤트는 최근 24시간 |
| `GET /siem/rules` | `{ items: [{id, title, description, severity, threshold, windowSeconds, enabled, recent}] }`. `recent` 는 최근 7일 경보 수 |
| `POST /siem/rules/{id}` `{enabled}` | 켜고 끈다. 감사 기록 `siem.rule.update` |

자체 로그인의 실패도 감사 기록(`login.failed`, 거부)에 남는다. 없는 아이디는 입력값을 남기지 않는다 (아이디 칸에 비밀번호를 넣는 일이 있다).
