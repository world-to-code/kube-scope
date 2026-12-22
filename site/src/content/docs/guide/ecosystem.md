---
title: "생태계 리소스"
description: "Istio, Linkerd, Flux, KEDA 같은 CNCF 프로젝트의 리소스를 역할에 맞는 자리에서 봅니다"
sidebar:
  order: 6
---

KubeScope 는 Istio, Linkerd, Flux, KEDA 같은 프로젝트의 리소스를 종류 목록으로만 두지 않습니다. 하는 일(요청 경로, 통신 보안, 배포, 자동 확장 등)에 맞는 메뉴에 놓고, 가리키는 것과 선으로 잇고, 상태를 다른 리소스와 같은 말로 보입니다.

클러스터에 그 프로젝트가 없으면 아무것도 나오지 않습니다. 에이전트가 CRD 와 읽기 권한을 확인해 있는 것만 봅니다.

## 지원하는 프로젝트

| 역할 | 메뉴 | 프로젝트와 종류 |
|---|---|---|
| 요청 경로 | 네트워크 | Istio: VirtualService, DestinationRule, Gateway, ServiceEntry<br>Linkerd: HTTPRoute, ServiceProfile<br>Traefik: IngressRoute<br>Contour: HTTPProxy |
| 통신 보안 | 네트워크 | Istio: AuthorizationPolicy, PeerAuthentication<br>Linkerd: Server, AuthorizationPolicy |
| 배포 | 클러스터 | Flux: Kustomization, HelmRelease<br>Argo Rollouts: Rollout, AnalysisRun<br>Flagger: Canary |
| 소스 | 클러스터 | Flux: GitRepository, HelmRepository, OCIRepository |
| 자동 확장 | 구성 | KEDA: ScaledObject, ScaledJob, TriggerAuthentication |
| 인증서 | 구성 | cert-manager: Issuer, ClusterIssuer |
| 비밀 | 구성 | External Secrets: ExternalSecret, SecretStore, ClusterSecretStore |
| 관측 | 애드온 | Prometheus Operator: ServiceMonitor, PodMonitor, PrometheusRule |
| 백업 | 저장소 | Velero: Backup, Schedule |
| 데이터 | 저장소 | Strimzi: Kafka, KafkaTopic |
| 서버리스 | 워크로드 | Knative: Service, Revision, Route |
| 노드 | 클러스터 | Karpenter: NodePool, NodeClaim |

다른 종류와 이름이 같은 것은 프로젝트를 붙여 보입니다: `Gateway (Istio)`, `AuthorizationPolicy (Istio)`, `HTTPRoute (Linkerd)`, `Service (Knative)`.

## 보이는 곳

```mermaid
flowchart LR
  GW["Gateway (Istio)"] -- routes --> VS["VirtualService<br>호스트, 90/10 나눔"]
  VS -- routes --> SVC["Service catalog"]
  DR["DestinationRule<br>판 v1, v2"] -- refers --> SVC
  SVC --> D["Deployment catalog"]
  AP["AuthorizationPolicy (Istio)"] -- protects --> P["Pod"]
  SO["ScaledObject (KEDA)"] -- scales --> W["Deployment worker"]
  SM["ServiceMonitor"] -- selects --> SVC
```

- **목록**: 역할의 메뉴(네트워크, 구성, 저장소, 클러스터, 애드온, 워크로드)에 종류마다 탭이 생깁니다. 하나도 없는 종류는 탭을 숨깁니다. 칸은 종류마다 다릅니다. VirtualService 는 호스트, 입구, 나눔, ScaledObject 는 대상, 신호, 최소, 최대입니다.
- **관계 그래프**: 가리키는 것이 선이 됩니다. 입구에서 경로 규칙으로 가는 사슬(Istio Gateway → VirtualService)은 한 줄로 이어 놓고, 마지막 경로 규칙에서 Service 로 선이 갑니다. Service 만 가리키는 것(DestinationRule, ServiceMonitor)은 EndpointSlice 처럼 그 Service 밑에 들여 놓습니다. 통신 보안 정책은 고른 Pod 에, 자동 확장은 대상 워크로드에 이어집니다.
- **도형과 약칭**: 하는 일이 비슷한 기본 종류의 윤곽을 빌리고(Istio Gateway 는 아치, VirtualService 는 길, DestinationRule 은 갈라지는 판), 왼쪽 위 사선으로 기본 종류와 구별합니다. 배지 약칭(IGW, VS, DR)은 모든 종류에서 서로 다릅니다.
- **Service 의 요청이 가는 길**: Service 상세 맨 위 가까이에 입구 → 경로 규칙(호스트, 조건, 제한 시간, 재시도) → 나눔(판, 가중치, 판별 Pod 수) → Service 를 한 줄 흐름으로 보입니다. 그 아래에 대상 규칙(연결 암호화, 이상 감지, 판)과 지표를 모으는 것이 붙습니다. 받을 Pod 가 없는 판으로 가중치가 가면 빨갛게 알립니다.
- **상세**: 프로젝트와 하는 일(예: `Istio · 요청 경로 규칙`)을 제목으로, 담은 칸을 사람이 읽는 이름으로 보입니다. 원문은 YAML 에서 실시간으로 읽습니다.
- **상태**: Ready 조건이나 단계(phase)를 읽어 정상, 대기, 나빠짐, 오류로 나눕니다. Flux 의 `DependencyNotReady` 처럼 기다리는 이유면 대기, `BuildFailed` 처럼 실패면 오류입니다.

![네트워크 메뉴의 VirtualService 목록. 호스트, 입구, 나눔 칸이 보인다](../../../assets/screens/ecosystem.png)

![catalog Service 상세의 요청이 가는 길. shop-gateway 에서 VirtualService catalog 를 거쳐 v1 90%(Pod 5), v2 10%(Pod 1)로 나뉘고, 대상 규칙 catalog 는 ISTIO_MUTUAL 과 이상 감지를 쓴다](../../../assets/screens/service-paths.png)

![VirtualService 의 상세. Istio · 요청 경로 규칙 묶음에 호스트, 입구, 나눔이 먼저 나온다](../../../assets/screens/ecosystem-detail.png)

## 담는 것

에이전트는 종류마다 정한 칸과 가리키는 이름만 보냅니다. 헤더 값, 비밀 값, 긴 설정, 연결 문자열은 보내지 않습니다. 예를 들어 KEDA 신호는 종류(`kafka`)만, Istio Gateway 의 인증서는 담지 않습니다.

## 종류 더하기

종류는 표 한 줄(`internal/lens/lenses.json`)로 더합니다. 볼 종류(그룹, 판, 복수형), 그래프의 윤곽(`shape`)과 약칭(`short`), 남길 칸의 경로(목록 항목마다 여러 칸을 묶어 남기려면 `spec.http[].route[]{destination.host,weight}` 처럼 끝에 `{…}` 를 붙입니다), 상태 규칙, 가리키는 것(이름·호스트·셀렉터)과 선의 종류, 목록의 칸을 적습니다. 에이전트의 읽기 권한(`deploy/kubescope-agent/rbac.yaml`)에도 같은 줄을 더하고 `go run ./hack/genchart` 로 차트를 만듭니다. 시험이 표와 권한, 웹의 사본이 맞는지 확인합니다.
