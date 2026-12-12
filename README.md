# KubeScope

KubeScope는 쿠버네티스 클러스터에서 **무슨 일이 언제 일어났는지** 시간 순서대로 보여 주는 도구입니다. 배포가 어떻게 진행됐는지, 어느 Pod가 왜 재시작했는지, 경고가 언제부터 쌓였는지를 한 화면에서 되짚어 볼 수 있습니다. 권한을 받은 사람은 화면에서 바로 로그를 보고, 재시작하고, YAML을 고치고, 터미널에 접속할 수도 있습니다.

이 문서는 처음 설치하는 사람을 위한 안내서입니다. 무엇이 설치되는지, 어떤 권한이 왜 필요한지, 설치한 뒤 사람들에게 권한을 어떻게 나눠 주는지를 순서대로 설명합니다.

> 📖 **[위키](https://github.com/world-to-code/kube-scope/wiki)** 에는 왜 이렇게 만들었는지(설계 배경), 화면별 사용 예, 운영하며 겪은 문제를 정리해 두었습니다.

- [빠르게 써 보기](#빠르게-써-보기)
- [할 수 있는 일](#할-수-있는-일)
- [화면 둘러보기](#화면-둘러보기)
- [어떻게 돌아가나](#어떻게-돌아가나)
- [설치하기](#설치하기)
- [수집 대상 고르기](#수집-대상-고르기)
- [여러 클러스터 보기](#여러-클러스터-보기)
- [AI 에이전트 잇기 (MCP)](#ai-에이전트-잇기-mcp)
- [채널 (알림함)](#채널-알림함)
- [만들어지는 것](#만들어지는-것)
- [권한 이야기](#권한-이야기)
- [사용자와 권한 나눠 주기](#사용자와-권한-나눠-주기)
- [설정](#설정)
- [업그레이드와 삭제](#업그레이드와-삭제)
- [문제가 생기면](#문제가-생기면)
- [알고 써야 할 것](#알고-써야-할-것)
- [개발](#개발)

## 빠르게 써 보기

노트북의 [kind](https://kind.sigs.k8s.io/) 클러스터에서 5분 안에 띄워 보는 방법입니다. docker, kind, kubectl, Helm 3.8 이상이 필요합니다. CI(`.github/workflows/deploy.yml` 의 `helm-install`)가 `deploy/`·`charts/` 가 바뀔 때마다 같은 값으로 차트를 설치해 화면(`/`)과 API(`/api`) 경로를 확인합니다. 실제 클러스터에 설치할 때는 아래 [설치하기](#설치하기)를 따르세요.

```sh
kind create cluster --name kubescope

# 들어오는 길 (Traefik). 시험이라 포트를 열지 않고 port-forward 로 씁니다.
helm install traefik traefik --repo https://traefik.github.io/charts \
  -n traefik --create-namespace --set service.spec.type=ClusterIP --wait

# KubeScope. 시험할 때만 http://localhost 로 엽니다 (TLS 없음).
helm install kubescope oci://ghcr.io/world-to-code/kube-scope/charts/kubescope --version 0.2.0 \
  -n kubescope --create-namespace --wait --timeout 10m \
  --set publicUrl=http://localhost:8080 \
  --set ingress.className=traefik --set ingress.tlsSecret=

kubectl -n traefik port-forward svc/traefik 8080:80 &
kubectl -n kubescope exec deploy/backend -- /app root-link   # 나온 링크를 브라우저로 엽니다
```

링크에서 아이디와 비밀번호를 정하면 최고 관리자로 들어갑니다. 다 봤으면 `kind delete cluster --name kubescope` 로 지웁니다.

클러스터 없이 화면만 보고 싶다면 [개발](#개발)의 "화면만 띄워 보기" 로 가짜 데이터를 띄울 수 있습니다.

## 할 수 있는 일

**보기 (저장된 기록으로)**
- 이벤트와 경고를 시간 순서대로 봅니다. 배포 중에 잠깐 나는 readiness 실패처럼 정상적인 것은 따로 표시해서, 진짜 문제만 눈에 띄게 합니다.
- **장애** 를 모아 봅니다. 컨테이너 재시작·크래시 루프·OOM·이미지·볼륨·스케줄링 실패, 몇 분 넘게 이어진 준비 안 됨을 워크로드별로 묶어, 언제부터 얼마나 이어졌는지와 그동안의 경고를 보여 줍니다. 배포 중 새 Pod 가 뜨는 동안의 준비 전, 새 ReplicaSet 의 Pod 0개처럼 곧 회복한 전환은 장애로 세지 않고, 변화 기록에서도 "잠깐" 으로 흐리게 둡니다 (판정 규칙: `internal/backend/incident`).
- 배포 한 번을 재연합니다. ReplicaSet이 생기고, Pod가 바뀌고, 예전 것이 사라지는 과정을 그림으로 다시 봅니다.
- 문제 하나의 앞뒤를 봅니다. 문제가 시작되기 전후의 배포, 설정 변경, 노드·볼륨의 문제, 첫 경고, 같은 것을 쓰는 다른 워크로드의 문제를 기록된 관계로 이어 시간 순서로 놓습니다. 원인이라고 단정하지 않습니다.
- 장애마다 **근거** 를 붙입니다. OOM 이면 그때의 메모리 한도와 사용량, 종료 코드(다시 시작하지 않는 Job·Workflow 의 실패 포함), 상태 검사 실패(liveness 는 재시작, readiness 는 트래픽에서 빠짐, startup 을 나눠서), CPU 스로틀링(Prometheus 를 이었을 때), 장애 앞에 있었던 이미지·한도·복제본 변경과 그것을 바꾼 도구(kubectl 로 직접 고친 것인지), 배포, ConfigMap 변경, 자원 부족·볼륨·노드 경고를 모아 "원인", "가능성 높음", "참고" 수준으로 나눠 보여 줍니다. 보는 구간보다 앞에서 시작한 장애는 실제로 시작한 때(최대 7일 전)부터 셉니다.
- 워크로드, Pod, Service, 네트워크 정책 등의 관계를 그래프로 봅니다.
- 과거의 어느 시점으로든 돌아가 그때의 목록, 그래프, 상세를 봅니다 (보존 기간 안에서).
- 클러스터에 설치된 거의 모든 종류(CRD 포함)의 목록과 상태를 봅니다.
- 노드와 Pod의 CPU·메모리 사용량을 봅니다 (metrics-server가 있을 때). Prometheus 를 이으면 더 오래된 사용량과 노드 추이도 봅니다.
- Pending 인 Pod 가 어느 노드에 배정될 수 있고, 나머지 노드는 왜 빠졌는지 다시 계산해 설명합니다.
- 보안 상태를 봅니다. 네트워크 정책이 Pod 를 덮고 있는지, 권한이 넓은 Pod, Kyverno 검사 결과, 누가 강한 RBAC 권한을 받았는지(최고 관리자만)를 한 화면에 모읍니다.
- 보안 탐지 도구가 **격리한 파드** 의 사건 경과를 봅니다. 셸에서 실행한 명령, Tetragon 이 막은 실행, 알림, 격리, 새로 뜬 파드를 시각 순으로 잇고, 재연 화면에서는 이 흐름을 장면으로 다시 보여 줍니다. 이벤트 탭에서는 격리 이벤트에 "보안 위협" 표시가 붙습니다. [격리된 파드](#격리된-파드-보기만)를 봅니다.

**바로 하기 (그 사람의 쿠버네티스 권한으로)**
- ConfigMap과 Secret 값 보기, Pod 로그 보기(이어보기 포함), YAML 보기
- 재시작, 크기 조정, ConfigMap 값 수정, YAML 수정, 만들기, 삭제
- Pod 터미널 접속(exec)

Secret 은 수집하지도 저장하지도 않습니다. 볼 권한이 있는 사람이 누른 그 순간에만, 그 사람의 쿠버네티스 신원으로 API 서버에서 읽어 보여 줍니다.

**알림 받고 묻기**
- Alertmanager 알림과 챗봇의 글을 **채널** 로 받아 봅니다. 채널이나 리소스 상세에서 챗봇에게 질문할 수 있고, 챗봇은 묻는 사람의 권한을 넘지 않습니다. [채널](#채널-알림함)을 봅니다.

**관리**
- 사용자, 그룹, 관리 영역을 만들고 권한을 줍니다. 화면에서 권한을 주면 쿠버네티스 RBAC이 자동으로 따라옵니다. 사람마다 kubeconfig나 토큰을 따로 나눠 줄 필요가 없습니다.
- 필요한 사람이 권한을 요청하고, 그 권한을 줄 수 있는 다른 관리자가 승인하면 정한 시간(최대 24시간) 동안만 쓸 수 있습니다.
- 권한을 주기 전에 "이 사람이 여기서 무엇을 할 수 있나"를 확인하고(근거와 RBAC 연결 상태까지), 리소스를 만들거나 고치기 전에 어느 Pod와 Service에 영향이 가는지 미리 봅니다.
- 누가 언제 무엇을 했는지 감사 기록에 남깁니다. 터미널에서 입력한 명령도 줄 단위로 남습니다.
- KubeScope 하나로 여러 클러스터의 기록을 모아 봅니다. [여러 클러스터 보기](#여러-클러스터-보기)를 봅니다.

**AI 에이전트와 잇기 (MCP)**
- AI 에이전트가 MCP로 KubeScope에 묻습니다: 리소스 찾기, 어느 시각의 상태(배포 출처의 커밋·PR 포함), 최근 변화, 원인 사슬, 지금의 문제, 배포 기록, 지난 장애와 그 근거. 읽기만 하고, 답마다 화면 링크가 붙어 사람이 같은 것을 바로 엽니다. [아래](#ai-에이전트-잇기-mcp)를 봅니다.

## 화면 둘러보기

왼쪽 메뉴의 순서대로입니다. 상단 바에는 네임스페이스 고르기와 시점 이동 막대가 있어서, 과거 시점을 고르면 대부분의 화면이 그때의 모습으로 바뀝니다. 상단 오른쪽에는 채널의 새 글, 테마, 설정(자동 갱신 주기 등), 계정 단추가 있습니다. 보고 있는 네임스페이스·시점·리소스는 주소에 담기므로 링크를 그대로 건네면 같은 화면이 열립니다.

| 묶음 | 메뉴 | 보는 것 |
|---|---|---|
| | **개요** | 지금 문제가 있는 워크로드와 방금 일어난 일, 네임스페이스별 상태, 최근 배포(커밋과 함께). 문제마다 "앞뒤 보기" 와 재연으로 넘어갑니다. 격리 중인 파드가 있으면 맨 위에 알립니다 |
| 기록 | **장애** | 지난 기간의 장애 목록과 근거: 언제부터 얼마나, 이유, 재시작·OOM 횟수, 한도선이 그려진 사용량 차트. 격리 장애는 보안 사건 경과가 맨 앞에 옵니다 |
| 기록 | **배포 기록** | Deployment 가 새 ReplicaSet 을 만든 때의 목록과 그 커밋·PR·이슈(저장소 연결이 있으면). 줄을 누르면 그 배포의 **재연** 으로 갑니다 |
| 기록 | **변화 기록** | 리소스의 상태가 언제 어떻게 바뀌었는지 워크로드별로 묶어 봅니다. 배포 중 잠깐 지나간 전환은 흐리게 보입니다 |
| 기록 | **이벤트** | 쿠버네티스 Event 를 워크로드별로 묶어 봅니다. 격리 이벤트에는 "보안 위협" 표시가 붙고, 줄마다 그 무렵의 재연으로 가는 단추가 있습니다 |
| 살펴보기 | **관계 그래프** | 네임스페이스 상자 안에 워크로드, Pod, Service, 경로, 볼륨, 노드가 어떻게 이어져 있는지. 리소스를 누르면 상세 패널이 열립니다 |
| 살펴보기 | **자세히 보기** | 리소스 하나를 골라 정보(describe), 로그, YAML 을 나란히 보고, 권한이 있으면 재시작·크기 조정·수정·삭제·터미널을 씁니다 |
| 살펴보기 | **보안** | 정책 적용 범위, 네트워크 정책, Pod 권한, Kyverno 검사, 격리된 파드, RBAC(최고 관리자만) 탭 |
| 채널 | (채널마다) | 로그인했을 때. 볼 수 있는 채널마다 항목이 생기고 읽지 않은 수가 붙습니다 |
| 리소스 | **워크로드, 네트워크, 구성, 저장소, 오퍼레이터, 클러스터** | 종류별 표. 만들기 권한이 있으면 표에서 새 리소스를 YAML 로 만듭니다. "구성" 은 ConfigMap 과 워크로드에 거는 규칙(HPA, PDB, ResourceQuota, LimitRange, PriorityClass), 그리고 그때 읽는 Secret 탭입니다. "클러스터" 에는 노드 사용률을 보는 개요와, 구성 요소 버전·Helm 차트를 보는 "설치된 것" 탭이 있습니다 |
| 리소스 | **전체 종류** | API 서버가 제공하는 모든 종류(CRD 포함)의 이름과 상태 열 |
| 관리 | **권한** | 로그인했을 때. 사용자와 그룹, 역할, 내 권한, 권한 요청, 클러스터(최고 관리자만) 탭 |
| 관리 | **연결** | 최고 관리자만. 저장소(GitHub App)와 다른 클러스터 잇기 |
| 관리 | **감사 기록** | 최고 관리자만. 챗봇 질문, 조치 버튼, MCP 호출, 권한 변경, 로그인·토큰, 리소스 접근, 채널 관리로 나눠 봅니다 |

리소스 상세는 종류마다 먼저 볼 것부터 놓습니다. Pod 는 컨테이너 → 배포 출처 → 사용량 → 로그 → 이벤트, 워크로드는 배포 설정 → 배포 출처 → 소유한 리소스 순이고, 문제가 있는 리소스는 이벤트가 앞으로 옵니다. Secret 의 키와 값은 표 안이 아니라 창(모달)에서 누를 때 읽습니다.

**재연** 은 메뉴에 따로 없고 개요, 장애, 이벤트, 변화 기록, 배포 기록, 보안에서 들어갑니다. 워크로드 하나에 구간 동안 일어난 일을 한 줄 요약, 파드 수 흐름, Pod 별 생애, 단계 기록, 움직이는 관계 그림으로 보여 주고 재생할 수 있습니다. 어떤 도구가 바꿨는지(Argo CD 동기화와 커밋, kubectl, helm 등)와 이어진 ConfigMap 의 변경도 같은 순서에 놓입니다. 구간 안에 격리된 파드가 있으면 요약이 "접속 → 차단 → 격리 → 새 Pod" 의 공격 흐름으로 바뀌고, 재생이 그 구간에 들어서면 파드를 확대해 실행한 명령과 Tetragon 의 차단을 보여 주는 보안 장면이 겹칩니다 (명령줄은 그 파드의 로그 보기 권한이 있어야 보이고, Tetragon 기록은 `LOKI_URL` 을 설정해야 나옵니다).

## 어떻게 돌아가나

```
             ┌──────────── 네임스페이스 kubescope ─────────────┐
  API 서버 ──▶│ agent ──gRPC──▶ backend ──▶ PostgreSQL          │
  (watch)     │                   ▲  ▲                          │
              │       web ◀──┐    │  │ (세션·권한 읽기)          │
              │              │    │  live ──▶ API 서버          │
  브라우저 ───▶│ 인그레스 ─────┴────┘         (사용자 신원으로)     │
              │                   binder ──▶ RoleBinding 관리   │
              └─────────────────────────────────────────────────┘
```

| 부품 | 하는 일 | 쿠버네티스 권한 |
|---|---|---|
| `agent` | 클러스터의 리소스와 Event를 지켜보다가 바뀐 것을 backend로 보냅니다. 한 개만 띄웁니다. | 읽기만 (get, list, watch). Secret은 읽지 않습니다. |
| `backend` | 받은 것을 PostgreSQL에 저장하고, 화면이 쓰는 API와 로그인을 맡습니다. | 없음 (ServiceAccount 토큰을 마운트하지 않습니다) |
| `live` | 저장하지 않는 것(ConfigMap·Secret 값, 로그, YAML)을 읽고, 바꾸는 작업과 터미널을 맡습니다. **로그인한 사람의 쿠버네티스 신원으로** 요청합니다. | `kubescope-users` 의 ServiceAccount 이름을 대신(impersonate)하는 것뿐 |
| `binder` | 화면에서 준 권한에 맞춰 사용자 신원의 RoleBinding을 만들고 거둡니다. | 정해진 역할의 RoleBinding만 만들고 지울 수 있고, admission 정책이 한 번 더 좁힙니다. |
| `web` | 화면(정적 파일)만 내보내는 nginx | 없음 |
| `postgres` | 이벤트, 변경 이력, 사용자와 권한, 감사 기록 | 없음 |

`live` 가 사용자 신원으로 요청하기 때문에, 어떤 작업이든 **KubeScope 권한과 쿠버네티스 RBAC을 둘 다** 통과해야 합니다. KubeScope가 실수로 허락해도 RBAC이 막고, 누가 RBAC을 넓게 줘도 KubeScope 권한이 없으면 화면에서 할 수 없습니다.

## 설치하기

필요한 것:
- 쿠버네티스 1.30 이상 (ValidatingAdmissionPolicy를 씁니다)
- 기본 StorageClass (PostgreSQL이 5Gi를 씁니다)
- 인그레스 컨트롤러나 Gateway API, 그리고 TLS 인증서. 로그인 쿠키에 `Secure` 를 붙이므로 https로 열어야 합니다. 시험 삼아 쓸 때만 `http://localhost` 가 됩니다.
- `kubectl` 1.27 이상 (`-k` 와 `--server-side` 를 씁니다), Helm 으로 설치한다면 Helm 3.8 이상 (OCI 레지스트리)
- 있으면 좋은 것: metrics-server (사용량), Prometheus Operator, External Secrets Operator, Cilium

설치 방법은 둘입니다. 결과는 같습니다.

- **Helm (권장)**: 차트 하나로 클러스터 범위의 권한·정책, 비밀값, 부품을 한 번에 설치합니다.
- **kustomize**: 클러스터 관리자와 앱 설치자가 나뉘어 있거나, 매니페스트를 직접 고쳐 쓰고 싶을 때. 아래 [kustomize로 설치하기](#kustomize로-설치하기)의 1~3단계.

어느 쪽이든 [4단계](#4-전체-종류-화면의-읽기-권한-만들기-선택)(선택)와 [5단계](#5-최고-관리자로-처음-로그인하기)는 같습니다.

### Helm으로 설치하기

차트는 OCI 레지스트리 `oci://ghcr.io/world-to-code/kube-scope/charts/kubescope` 에 있습니다. 차트의 버전마다 그때의 이미지 태그가 담겨 있어, 버전을 고정하면 같은 것이 깔립니다. 버전 목록은 [패키지 화면](https://github.com/world-to-code/kube-scope/pkgs/container/kube-scope%2Fcharts%2Fkubescope)에서 봅니다.

```sh
CHART=oci://ghcr.io/world-to-code/kube-scope/charts/kubescope
helm show values $CHART --version 0.2.0 > values-default.yaml   # 값과 설명 (참고용)
helm template kubescope $CHART --version 0.2.0 -n kubescope -f values.yaml | less   # 무엇이 깔리는지 먼저 읽어 보기
helm install kubescope $CHART --version 0.2.0 -n kubescope --create-namespace -f values.yaml
```

받은 파일은 참고용으로 두고, 기본값과 다르게 줄 값만 담은 `values.yaml` 을 따로 씁니다. 기본값 전체를 넘기면 업그레이드 때 새 차트의 기본값 변경을 옛 값이 덮습니다. 최소한 줄 것은 둘입니다.

```yaml
publicUrl: https://kubescope.example.com   # 브라우저로 열 주소
ingress:
  className: nginx                         # 클러스터의 IngressClass
  tlsSecret: kubescope-tls                 # 인증서 Secret (cert-manager 라면 annotations 에 cluster-issuer)
```

Gateway API 를 쓴다면 `expose: gateway` 와 `gateway.parentRefs` 를, Cilium 이라면 `networkPolicy: cilium` 을 함께 줍니다. 저장소를 받아 `charts/kubescope` 로 설치해도 같습니다. 차트의 내용은 `deploy/` 의 kustomize 묶음에서 만들어지므로(`go run ./hack/genchart`, CI가 같은지 확인합니다) kustomize 설치와 결과가 같습니다.

| 값 | 기본값 | 뜻 |
|---|---|---|
| `publicUrl` | `https://kubescope.example.com` | 브라우저가 여는 주소 (경로 없이) |
| `clusterId` | `default` | 이 클러스터의 이름. 여러 클러스터를 볼 때 화면에 나옵니다. 바꾸면 그 앞의 기록은 옛 이름으로 남습니다 |
| `ingest.remote.*` | 끔 | 다른 클러스터의 agent 를 받습니다. 아래 [여러 클러스터 보기](#여러-클러스터-보기) |
| `expose` | `ingress` | 들어오는 길. `ingress`, `gateway`, `none`(직접 만들 때) |
| `ingress.className`, `ingress.tlsSecret`, `ingress.annotations` | 빈 값, `kubescope-tls`, nginx 의 제한 시간 3600초 | `expose=ingress` 일 때. 인증서가 든 Secret 은 미리 만들거나 cert-manager 의 어노테이션을 `ingress.annotations` 에 넣습니다. 제한 시간은 터미널과 로그 이어보기가 끊기지 않게 하는 값입니다 |
| `gateway.parentRefs` | `my-gateway` (예시) | `expose=gateway` 일 때 HTTPRoute 가 붙을 Gateway. 꼭 자기 것으로 바꿉니다 |
| `networkPolicy` | `portable` | `portable`(어느 CNI 에서나, 포트로 좁힘) 또는 `cilium`(예약 신원으로 더 좁게) |
| `clusterResources` | `true` | 클러스터 범위의 역할·정책도 설치. 클러스터 관리자가 따로 적용한다면 `false` |
| `secrets.generate` | `true` | 비밀값 다섯 개를 만듭니다. 있으면 그대로 두고, `helm uninstall` 해도 남습니다. 직접 만들었다면 `false` |
| `postgres.storage` | `5Gi` | PostgreSQL 의 PVC 크기 |
| `backend.retentionDays` | `7` | 이벤트와 변경 이력을 두는 날 수 ([설정](#설정)의 `RETENTION_DAYS`) |
| `prometheus.url` | 없음 | 48시간보다 앞의 사용량과 노드 사용 추이 ([설정](#설정)의 `PROMETHEUS_URL`) |
| `prometheus.serviceMonitors` | `false` | Prometheus Operator의 ServiceMonitor |
| `loki.url` | 없음 | Tetragon 이벤트나 런타임 판단기 로그가 쌓이는 Loki ([설정](#설정)의 `LOKI_URL`) |
| `integrations.*` | 모두 꺼짐 | 클러스터에 있는 보안·네트워크 도구를 골라 켭니다: `tetragon`, `falco`, `audit`, `runtimeJudge`, `hubble`, `istio`. [선택 연동](#선택-연동)을 봅니다 |
| `mcp.clients` | `false` | 라벨 `kubescope.io/mcp-client: "true"` 인 Pod 가 `/mcp` 에 닿는 길을 엽니다. [AI 에이전트 잇기](#ai-에이전트-잇기-mcp) |
| `hooks.from` | 없음 | Alertmanager 나 챗봇이 `/hooks/` 에 닿는 길을 엽니다 (NetworkPolicy 의 `from`). [채널](#채널-알림함) |
| `github.egress` | 없음 | 저장소 연결(GitHub App)에서 backend 가 `api.github.com:443` 으로 나가는 길. `portable`(사설 대역만 빼고 443) 또는 `cilium`(이름으로만) |
| `extraObjects` | 없음 | 차트에 없는, 그 클러스터에만 있는 매니페스트를 그대로 더합니다 (예: External Secrets 의 ExternalSecret, 알림 규칙). 템플릿으로 풀지 않습니다 |
| `image.registry`, `image.tags.<부품>`, `image.postgres` | `ghcr.io/world-to-code/kube-scope`, 차트에 담긴 태그, `postgres:17-alpine` | 이미지를 사내 레지스트리로 옮겼을 때 바꿉니다. 태그는 부품(agent, backend, live, binder, web)마다 따로 줄 수 있습니다 |
| `clientIpHeader` | 없음 | 감사 기록에 남길 접속 IP 의 헤더 ([설정](#설정)의 `CLIENT_IP_HEADER`) |
| `extraEnv.<부품>` | 없음 | agent, backend, live 에 더할 환경 변수. OIDC 설정과 agent 의 수집 설정을 여기에 넣습니다. 예: `{ backend: [{ name: USAGE_RETENTION_HOURS, value: "72" }] }` |

값의 전체 목록과 설명은 `charts/kubescope/values.yaml` 에 있습니다 (`helm show values` 로도 봅니다).

- 릴리스 네임스페이스는 `kubescope` 여야 합니다 (권한과 정책이 이 이름을 씁니다). 다른 이름이면 설치가 거절됩니다.
- 네임스페이스는 Helm이 만들므로 Pod 보안 레이블은 설치 뒤 붙입니다 (`helm install` 이 끝나면 명령이 나옵니다).
- 설치가 끝나면 [4단계](#4-전체-종류-화면의-읽기-권한-만들기-선택)(선택)와 [5단계](#5-최고-관리자로-처음-로그인하기)로 갑니다. 업그레이드와 삭제는 [업그레이드와 삭제](#업그레이드와-삭제)를 봅니다.

### kustomize로 설치하기

Helm 을 쓰지 않을 때의 순서입니다. 1단계는 클러스터 관리자가, 2~3단계는 앱 설치자가 해도 됩니다.

### 1. 클러스터 범위의 것 적용하기 (클러스터 관리자)

```sh
git clone https://github.com/world-to-code/kube-scope.git && cd kube-scope
kubectl apply --server-side -k deploy/cluster
```

네임스페이스 두 개(`kubescope`, `kubescope-users`), 부품들의 ClusterRole과 바인딩, 사용자에게 줄 역할, admission 정책 세 개가 만들어집니다. 무엇이 왜 들어가는지는 [권한 이야기](#권한-이야기)에 있습니다. 적용하기 전에 `kubectl kustomize deploy/cluster` 로 내용을 먼저 읽어 보기를 권합니다.

### 2. 비밀값 만들기

DB 비밀번호 네 개와 agent가 backend에 보내는 키 하나입니다. 영문과 숫자만 씁니다 (DB 연결 문자열에 그대로 들어갑니다).

```sh
for s in kubescope-postgres kubescope-app-db kubescope-live-db kubescope-binder-db; do
  kubectl -n kubescope create secret generic "$s" --from-literal=password="$(openssl rand -hex 20)"
done
kubectl -n kubescope create secret generic kubescope-ingest --from-literal=api-key="$(openssl rand -hex 32)"
```

External Secrets Operator가 있다면 이 단계 대신 `deploy/install/kustomization.yaml` 에서 `../components/external-secrets` 를 켜세요. 클러스터 안에서 값을 만들기 때문에 사람도 저장소도 값을 모르게 됩니다.

### 3. 주소 정하고 설치하기

`deploy/install/kustomization.yaml` 에서 `PUBLIC_URL` 을 브라우저로 열 주소로 바꿉니다. 이 값 하나가 backend와 live의 설정, 인그레스의 호스트 이름에 모두 들어갑니다.

```yaml
configMapGenerator:
  - name: kubescope-install
    literals:
      - PUBLIC_URL=https://kubescope.example.com   # ← 이것만 바꿉니다
```

인그레스를 쓴다면 `deploy/install/ingress.yaml` 의 TLS Secret 이름과 `ingressClassName` 을 확인하세요. Gateway API를 쓴다면 `kustomization.yaml` 에서 `ingress.yaml` 대신 `gateway.yaml` 을 켜고 `parentRefs` 를 고칩니다.

```sh
kubectl apply -k deploy/install
kubectl -n kubescope get pods -w
```

처음에는 `app-db-role-*`, `live-db-role-*`, `binder-db-role-*` Job이 몇 번 실패할 수 있습니다. backend가 표를 만들 때까지 기다렸다가 다시 시도하는 것이라 정상입니다. 모든 Deployment가 Ready가 되고 Job이 `Completed` 가 되면 끝입니다.

> 네트워크 정책: `components/portable-network` 가 API 서버(443, 6443)로 나가는 길과 8080으로 들어오는 길을 엽니다. 어느 CNI에서나 쓰려고 포트로만 좁혔습니다. 인그레스 컨트롤러의 네임스페이스를 안다면 `from` 을 좁히세요. Cilium이라면 대신 `components/cilium` 을 쓰면 예약 신원(`kube-apiserver`, `ingress`)으로 더 좁게 열립니다.

### 4. 전체 종류 화면의 읽기 권한 만들기 (선택)

"전체 종류" 화면은 클러스터에 설치된 CRD까지 이름과 상태를 보여 줍니다. 무엇이 설치돼 있는지는 클러스터마다 달라서, 역할을 클러스터를 보고 만듭니다. 동작은 `list` 하나뿐이고 Secret, RBAC, Event, Lease는 넣지 않습니다.

```sh
docker run --rm -v ~/.kube:/kube:ro -e KUBECONFIG=/kube/config \
  $(kubectl -n kubescope get deploy agent -o jsonpath='{.spec.template.spec.containers[0].image}') rbac > catalog-role.yaml   # 설치된 agent 와 같은 이미지
# Go가 있다면: go run ./cmd/agent rbac > catalog-role.yaml
less catalog-role.yaml        # 읽어 보고
kubectl apply -f catalog-role.yaml
```

agent 의 `KUBESCOPE_CATALOG_EXCLUDE` 로 뺀 종류가 있다면 `rbac --exclude 그룹,그룹/리소스` 로 같게 맞춥니다. 바인딩은 1단계에서 이미 만들어졌습니다. 이 단계를 건너뛰면 그 종류들이 화면에 "권한 없음" 으로 나올 뿐 다른 것은 그대로 됩니다. 나중에 CRD를 새로 설치하면 다시 만들어 적용하세요.

### 5. 최고 관리자로 처음 로그인하기

```sh
kubectl -n kubescope exec deploy/backend -- /app root-link
```

한 시간 동안 한 번 쓸 수 있는 링크가 나옵니다. 열어서 아이디와 비밀번호를 정하면 최고 관리자로 들어갑니다. 비밀번호를 잊었을 때도 같은 명령을 쓰면 됩니다. 이때 예전 비밀번호와 세션은 없어집니다.

최고 관리자는 모든 네임스페이스에서 모든 것을 할 수 있습니다. 따로 권한을 줄 필요가 없고, `binder` 가 최고 관리자의 신원에 역할을 자동으로 연결합니다.

**Secret 만은 예외입니다.** 최고 관리자도 Secret 목록·값 권한을 받아야 봅니다 (**권한 → 사용자** 에서 자기에게 줄 수 있고, 주고 거둔 일이 감사 기록에 남습니다). 받아도 아래 보호하는 다섯 네임스페이스의 Secret 은 볼 수 없습니다.

## 선택 연동

KubeScope 는 쿠버네티스 API 만으로 돕니다. 아래는 아무 도구 없이 늘 보입니다.

- 파드 로그, 이벤트, 변경 이력, 재연
- KubeScope 터미널에서 친 명령과 터미널 이상 판단 (감사 기록). 격리된 파드의 경과와 재연의 보안 장면에도 들어갑니다
- 웹 서버 접근 로그에서 찾은 웹 요청 (격리 카드의 ‘파드 로그에서 웹 요청 찾기’)

클러스터에 보안·네트워크 도구가 있으면 Helm 값 `integrations` 로 골라 켭니다 (런타임: Tetragon, Falco · 네트워크: Hubble · 메시: Istio). 켜지 않은 도구는 읽지 않고, 그 도구로 나가는 NetworkPolicy 도 만들지 않습니다.
화면의 **연결 › 연동** 에서 무엇이 켜졌는지, 클러스터에 설치돼 있지만(CRD 로 알아봄) 꺼진 것은 무엇인지, 켜면 무엇이 더 보이는지 봅니다.

| 값 | 필요한 것 | 켜면 더 보이는 것 |
|---|---|---|
| `integrations.tetragon.enabled`, `.lokiSelector` | Tetragon, 그 JSON 이벤트를 모으는 Loki (`loki.url`) | 터미널 밖(웹셸, 명령 주입, `kubectl exec`)의 실행과 정책이 막은 시도. 격리 경과와 재연의 보안 장면 |
| `integrations.falco.enabled`, `.lokiSelector` | Falco (`json_output: true`), 그 경보를 모으는 Loki | Falco 규칙에 걸린 실행·파일 접근 경보. 격리 경과와 재연의 보안 장면 (Tetragon 대신이나 함께) |
| `integrations.runtimeJudge.lokiSelector` | `{"step": "flagged", ...}` 줄을 남기는 런타임 이상 판단기와 Loki | 보안 › 런타임 판단 |
| `integrations.hubble.enabled`, `.relay`, `.lokiSelector` | Cilium 과 Hubble Relay (서버 TLS 꺼짐, Cilium 기본값). 지난 사건까지 보려면 흐름 내보내기(`hubble.export`)를 Loki 로 모은 스트림 | 격리된 파드가 주고받은 연결, 막힌 연결과 막은 정책, L7 가시성이 켜져 있으면 HTTP·DNS 요청. Relay 는 노드마다 최근 흐름만 메모리에 두어(기본 4095개) 바쁜 클러스터에서는 몇 초~몇 분 전까지만 보입니다. `lokiSelector` 가 있으면 그쪽을 읽습니다 |
| `integrations.istio.enabled` | Istio 사이드카와 메시의 접근 로그 (`meshConfig.accessLogFile: /dev/stdout`) | 앱이 접근 로그를 남기지 않아도 사이드카(`istio-proxy`)의 접근 로그에서 웹 요청을 찾습니다 |

예: Cilium·Hubble·Tetragon 이 있는 클러스터

```bash
helm upgrade --install kubescope ./charts/kubescope -n kubescope \
  --set loki.url=http://loki.monitoring.svc:3100 \
  --set integrations.tetragon.enabled=true \
  --set integrations.hubble.enabled=true
```

권한: Tetragon·판단기·Hubble 이 주는 명령줄, URL, DNS 이름은 로그와 같이 다뤄 그 파드의 **로그 보기** 권한이 있는 사람에게만 보입니다. Istio 사이드카 로그는 파드 로그와 같은 길(사용자 신원, 감사 기록)로 읽습니다.
쿠버네티스 매니페스트로 설치할 때는 `deploy/components/loki`, `deploy/components/hubble` 를 넣고 backend 에 환경 변수(`LOKI_URL`, `TETRAGON_LOKI_SELECTOR`, `FALCO_LOKI_SELECTOR`, `AUDIT_LOKI_SELECTOR`, `HUBBLE_LOKI_SELECTOR`, `RUNTIME_JUDGE_LOKI_SELECTOR`, `HUBBLE_RELAY_ADDR`, `ISTIO_ACCESS_LOGS`)를 줍니다.

Hubble 의 지난 흐름을 보려면 Cilium 에서 흐름 내보내기를 켜고 로그 수집기(Alloy·Promtail·Fluent Bit 등)가 그 줄을 Loki 로 보내게 합니다. 흐름이 많은 클러스터라면 집계로 줄이는 것이 좋습니다. 예 (Cilium 1.16 이상의 동적 내보내기, cilium-agent 의 표준 출력으로):

```yaml
# Cilium Helm 값
hubble:
  export:
    dynamic:
      enabled: true
      config:
        content:
          - name: kubescope
            filePath: stdout            # cilium-agent 로그로 → 수집기 → Loki
            aggregationInterval: "60s"  # 같은 상대·포트·판정을 1분에 한 줄로 (줄마다 aggregate 개수)
            fieldAggregate: [verdict, drop_reason_desc, traffic_direction, is_reply, IP.source, IP.destination,
              l4.TCP.destination_port, l4.UDP.destination_port, source.namespace, source.pod_name, source.workloads,
              destination.namespace, destination.pod_name, destination.workloads, destination_names,
              l7.type, l7.http.method, l7.http.url, l7.http.code, l7.dns.query, egress_denied_by, ingress_denied_by]
            includeFilters:             # 새 연결의 정책 판정, 막힘, L7 만
              - event_type: [{ type: 5 }]
              - event_type: [{ type: 1 }]
              - event_type: [{ type: 129 }]
```

그리고 KubeScope 에 `integrations.hubble.lokiSelector: '{namespace="kube-system", container="cilium-agent"}'` 를 줍니다. 처음 켤 때 cilium-agent 가 한 번 다시 뜹니다. 그 뒤의 거르개·집계 변경은 ConfigMap `cilium-flowlog-config` 만 바뀌어 재시작이 없습니다.

쿠버네티스 감사 로그(`integrations.audit`)는 KubeScope 밖에서 파드에 들어간 exec 를 누가, 어떤 도구로, 어느 IP 에서 했는지 보여 줍니다. Tetragon·Falco 가 있으면 "컨테이너 밖에서 셸이 열렸다" 까지는 이미 보이고, 감사 로그는 그 사람이 누구인지를 더합니다. 보안 도구가 없는 클러스터라면 exec 를 볼 유일한 길입니다.

1. API 서버에 감사 정책을 줍니다. exec 만 남기면 양이 아주 적습니다:

   ```yaml
   # /etc/kubernetes/audit-policy.yaml
   apiVersion: audit.k8s.io/v1
   kind: Policy
   omitStages: [RequestReceived]
   rules:
     - level: Metadata              # 명령은 requestURI 의 command= 에 있다. 본문(Request)은 필요 없다
       resources: [{ group: "", resources: [pods/exec, pods/attach] }]
     - level: None                  # 나머지는 남기지 않는다 (다른 용도로 감사가 필요하면 위에 규칙을 더한다)
   ```

   kubeadm 이면 `/etc/kubernetes/manifests/kube-apiserver.yaml` 에 `--audit-policy-file=/etc/kubernetes/audit-policy.yaml`, `--audit-log-path=/var/log/kubernetes/audit/audit.log`, `--audit-log-maxsize=100`, `--audit-log-maxbackup=3` 와 두 경로의 hostPath 마운트를 더합니다 (저장하면 kubelet 이 API 서버를 다시 띄웁니다). 관리형(EKS·GKE·AKS)은 각 클라우드의 감사 로그 내보내기를 켜고 그 줄을 Loki 로 보냅니다.
2. 로그 수집기가 컨트롤 플레인 노드의 `/var/log/kubernetes/audit/*.log` 를 Loki 로 보냅니다. 예 (Grafana Alloy, 컨트롤 플레인 노드에 hostPath 로 그 폴더를 읽기 전용 마운트):

   ```alloy
   local.file_match "audit" { path_targets = [{ "__path__" = "/var/log/kubernetes/audit/*.log", job = "kubernetes-audit" }] }
   loki.source.file "audit" {
     targets    = local.file_match.audit.targets
     forward_to = [loki.write.default.receiver]
   }
   ```
3. KubeScope 값: `integrations.audit.enabled: true`, `integrations.audit.lokiSelector: '{job="kubernetes-audit"}'`. 연결 › 연동 화면에서 켜짐으로 보이면 됩니다.

감사 줄은 API 서버가 남긴 것이라 파드 안에서 지울 수 없습니다. KubeScope 는 거절된 요청(4xx·5xx)을 빼고, 한 요청이 단계마다 남긴 여러 줄은 하나로 칩니다.

> 0.x 에서 올릴 때: 예전에는 `loki.url` 만 주면 Tetragon 을 읽었습니다. 이제는 `integrations.tetragon.enabled=true` 를 함께 줍니다 (`loki.tetragonSelector` 는 `integrations.tetragon.lokiSelector` 로 옮겼습니다).

## 수집 대상 고르기

무엇을 지켜볼지는 `agent` 의 환경 변수로 관리자가 정합니다. agent 가 보내지 않은 것은 backend 에도 화면에도 없습니다. 수집에는 세 갈래가 있습니다.

**자세히 수집하는 종류.** 상태와 설정 일부, 변경 이력, 관계까지 남기는 종류입니다. 시점 이동, 그래프, 재연, 장애가 이 기록으로 만들어집니다.

- 늘 보는 기본 종류: Deployment, ReplicaSet, StatefulSet, DaemonSet, Pod, Job, CronJob, Service, Endpoints, EndpointSlice, Ingress, ConfigMap(키 이름만), PersistentVolumeClaim, PersistentVolume, Node, 그리고 Event.
- `KUBESCOPE_EXTRA_RESOURCES` 로 켜는 종류: HPA, PodDisruptionBudget, ResourceQuota, LimitRange, Namespace, ServiceAccount, 각종 클래스(Priority, Storage, Ingress, Gateway), VolumeAttachment, Gateway API(Gateway, HTTPRoute, GRPCRoute), NetworkPolicy, RBAC 4종, 그리고 오퍼레이터의 것(Argo CD Application, Argo Workflows, CloudNativePG Cluster, KServe InferenceService, cert-manager Certificate, Cilium 정책, Kyverno 정책과 PolicyReport). 기본 배포는 `all` 이라 모두 켜져 있고, 클러스터에 없는 CRD 나 읽을 권한이 없는 종류는 시작할 때 건너뛰고 로그에 남깁니다. 일부만 보려면 `<복수형>.<그룹>` 을 쉼표로 적습니다 (예: `horizontalpodautoscalers.autoscaling,namespaces,networkpolicies.networking.k8s.io`). 쓸 수 있는 이름은 `internal/agent/informer/gvr.go` 의 `OptionalGVRs` 에 있습니다.
- `KUBESCOPE_EXCLUDE_RESOURCES` 는 기본 종류에서 뺄 것(복수형 이름)이고, `KUBESCOPE_EXCLUDE_NAMESPACES` 는 통째로 지켜보지 않을 네임스페이스입니다. 뺀 네임스페이스의 Role 과 RoleBinding 도 보안 화면에 나오지 않습니다. Node 나 PersistentVolume 같은 클러스터 범위 리소스는 네임스페이스 제외와 상관없이 봅니다.

**전체 종류 화면.** 위에 없는 종류(설치한 CRD 전부)는 이름, 네임스페이스, 만든 시각과 상태 열만 10분마다 읽어 옵니다. 이력은 남기지 않습니다. `KUBESCOPE_CATALOG=false` 로 끄고, `KUBESCOPE_CATALOG_EXCLUDE` 로 `그룹` 이나 `그룹/리소스` 단위로 뺍니다. Secret, RBAC, Event, Lease 는 설정과 상관없이 이 목록에 넣지 않습니다. agent 가 읽을 수 있는 종류는 [4단계](#4-전체-종류-화면의-읽기-권한-만들기-선택)에서 만든 ClusterRole 이 정하므로, 그 파일에서 줄을 지우는 것으로도 범위를 좁힐 수 있습니다.

**사용량.** `KUBESCOPE_NODE_METRICS`, `KUBESCOPE_POD_METRICS` 가 metrics-server 에서 노드와 Pod 의 CPU·메모리를 읽습니다. metrics-server 가 없으면 끕니다. 기본 ClusterRole `kubescope-agent` 에 `metrics.k8s.io` 읽기 규칙이 들어 있습니다.

어떤 설정으로도 수집하지 않는 것이 있습니다. **Secret** 은 agent 의 ClusterRole 에 없고 기본 설정(`KUBESCOPE_EXCLUDE_RESOURCES=secrets`)에서도 빠져 있습니다. ConfigMap 의 값, 컨테이너의 env 값·command·args, 어노테이션의 last-applied 사본, ServiceAccount 에 적힌 Secret 이름, StorageClass 의 parameters 는 agent 가 보내기 전에 버립니다. 값이 필요할 때는 `live` 가 그 사람의 권한으로 그때 읽습니다.

kustomize 로 설치했다면 `deploy/install/kustomization.yaml` 에 덧씌우기를 더합니다.

```yaml
patches:
  - patch: |
      apiVersion: apps/v1
      kind: Deployment
      metadata: { name: agent, namespace: kubescope }
      spec:
        template:
          spec:
            containers:
              - name: agent
                env:
                  - { name: KUBESCOPE_EXCLUDE_NAMESPACES, value: "kube-public,kube-node-lease,sandbox" }
                  - { name: KUBESCOPE_EXTRA_RESOURCES, value: "horizontalpodautoscalers.autoscaling,namespaces" }
```

Helm 이라면 `extraEnv.agent` 에 같은 이름과 값을 넣습니다 (다른 클러스터의 agent 는 `charts/kubescope-agent` 의 `extraEnv.agent`). 환경 변수의 기본값은 [설정](#설정)에 있습니다. 수집 범위를 넓히면 agent 의 ClusterRole(`deploy/kubescope-agent/rbac.yaml`)에도 그 종류의 get, list, watch 가 있어야 합니다. 기본 역할에는 위의 종류가 모두 들어 있습니다.

## 여러 클러스터 보기

KubeScope 하나로 여러 클러스터를 봅니다. 다른 클러스터에는 agent 만 깔고, 기록과 화면은 본체가 있는 클러스터에 모입니다.

1. **받는 길 열기 (본체 클러스터).** agent 는 backend 의 gRPC(9090)로 보냅니다. backend 는 TLS 를 하지 않으므로 TLS 를 끝내는 게이트웨이 뒤에 둡니다.
   ```sh
   helm upgrade kubescope charts/kubescope -n kubescope --reuse-values \
     --set ingest.remote.enabled=true --set expose=gateway --set ingest.remote.hostname=ingest.example.com
   ```
   `GRPCRoute` 를 쓰지 않는 인그레스 컨트롤러라면 `backend-ingest` Service(9090, h2c)를 gRPC 로 넘기도록 직접 설정합니다. `ingest.remote.from` 으로 들어올 수 있는 출처(인그레스 컨트롤러의 네임스페이스 등)를 좁힐 수 있습니다.
2. **등록하기.** 최고 관리자가 **권한 → 클러스터** 에서 이름(예: `prod-east`)을 넣고 **등록하고 키 받기** 를 누릅니다. 키는 이때 한 번만 보입니다. KubeScope 는 키의 SHA-256 만 둡니다.
3. **agent 깔기 (다른 클러스터).** 화면에 나온 명령에 차트 버전(본체와 같은 버전)을 붙입니다. 키는 명령줄이나 values 에 두지 않고 Secret 으로 넣습니다.
   ```sh
   kubectl create namespace kubescope
   read -rs KEY && kubectl -n kubescope create secret generic kubescope-agent-key --from-literal=api-key="$KEY"
   helm install kubescope-agent oci://ghcr.io/world-to-code/kube-scope/charts/kubescope-agent --version 0.2.0 -n kubescope \
     --set clusterId=prod-east --set backend.address=ingest.example.com:443
   ```
   agent 는 backend 에 연결돼야 Ready 가 됩니다. 전체 종류 화면의 읽기 권한은 그 클러스터에서도 [4단계](#4-전체-종류-화면의-읽기-권한-만들기-선택)처럼 따로 만듭니다.
4. **보기.** 클러스터가 둘 이상이면 상단 바에 **클러스터** 고르기가 나옵니다.

알고 쓸 것:

- **클러스터는 키로 정해집니다.** agent 가 보낸 클러스터 이름은 믿지 않습니다. 키를 지우면(권한 → 클러스터 → 지우기) 그 agent 는 1분 안에 끊기고, 받은 기록은 보존 기간 동안 남습니다.
- **다른 클러스터는 지금 최고 관리자만 봅니다.** 권한(네임스페이스, 종류, 이름)에 아직 클러스터가 없어서, 그대로 넓히면 `shop` 의 권한이 모든 클러스터의 `shop` 을 열게 됩니다.
- **지금 값, 로그, YAML, 바꾸기, 터미널, Secret 보기는 본체 클러스터에서만 됩니다.** live 는 본체 클러스터의 API 서버에만 닿고, 다른 클러스터의 자격 증명을 backend 에 두지 않습니다.
- Prometheus(`prometheus.url`)는 본체 클러스터의 것이라, 다른 클러스터에는 48시간보다 앞의 사용량과 노드 사용 추이가 없습니다.

## 저장소 연결 (GitHub App)

최고 관리자는 왼쪽 메뉴 **관리 › 연결 › 저장소 (GitHub)** 에서 GitHub 를 잇습니다. 토큰을 붙여 넣지 않습니다. 앱은 여럿 연결할 수 있습니다: GitHub App 은 만든 계정(또는 조직)의 저장소에만 설치할 수 있어서, 저장소가 여러 조직에 있으면 조직마다 그 조직의 앱을 하나씩 만듭니다 ("다른 계정·조직의 앱 더 연결"). 커밋을 읽을 때는 그 저장소에 설치된 앱을 골라 씁니다. 조직의 앱은 그 조직의 소유자나 GitHub App 관리자만 만들 수 있습니다. 조직 이름이 틀리거나 권한이 없으면 GitHub 는 오류 없이 내 계정에 앱을 만들기 때문에, KubeScope 가 없는 조직은 떠나기 전에 막고, 다른 계정에 만들어져 돌아온 앱은 연결하지 않고 알려 줍니다.

1. **GitHub App 만들어 연결** 을 누르면 GitHub 로 넘어갑니다. 앱 이름만 확인하면 권한이 정해진 비공개 앱이 만들어집니다 (Contents·Pull requests·Issues·Metadata **읽기**, 웹훅 없음). 조직의 앱을 만들 때는 조직 이름을 넣습니다. GitHub 는 없거나 권한이 없는 조직이면 알리지 않고 개인 계정에 앱을 만들므로, KubeScope 가 떠나기 전에 조직을 확인하고 돌아온 앱의 소유자가 다르면 저장하지 않습니다.
2. KubeScope 로 돌아오면 **저장소에 설치** 로 볼 저장소를 고릅니다. 화면에 설치된 계정과 읽을 수 있는 저장소가 나옵니다.

앱의 개인 키는 backend 가 받아 AES-256-GCM 으로 잠가 DB 에 둡니다. 화면과 API 응답, 로그에는 나오지 않습니다. 잠그는 열쇠(`SECRET_KEY`)는 DB 가 아니라 Secret `kubescope-secret-key` 에 있어, DB 만 가져가서는 키를 풀 수 없습니다. 비밀번호처럼 해시로 두지 않는 것은 GitHub 에 서명하려면 원문이 필요하기 때문입니다. KubeScope 는 이 키로 설치마다 1시간짜리 토큰을 받아 씁니다.

준비할 것은 세 가지입니다.

- 열쇠: `kubectl -n kubescope create secret generic kubescope-secret-key --from-literal=key="$(openssl rand -base64 32)"` (External Secrets 구성 요소를 쓰면 자동으로 만들어집니다). 없으면 이 기능만 꺼지고 화면이 이유를 알려 줍니다.
- 나가는 길: backend 가 `api.github.com:443` 에 닿아야 합니다. 차트는 `github.egress` 를 `portable`(어느 CNI 나) 또는 `cilium`(이름으로 좁힘)으로, kustomize 는 `deploy/components/github` 또는 `github-cilium` 을 켭니다.
- `PUBLIC_URL`: GitHub 가 브라우저를 돌려보낼 주소입니다. 브라우저가 여는 주소면 되고, GitHub 가 이 주소에 직접 접속하지는 않으므로 사설망 안의 주소여도 됩니다.

연결하면 **재연** 화면의 Argo CD 배포 줄에 커밋 제목, 작성자, 그 커밋을 넣은 PR 이 붙습니다. Argo CD Application 의 저장소 주소가 앱을 설치한 저장소일 때만 붙고, 아니면 전처럼 커밋 번호만 보입니다. 리소스 상세의 **배포 출처** 에는 그 리소스가 만들어질 때 적용돼 있던 배포가 나옵니다: 파드라면 그 ReplicaSet 이 생길 때의 커밋과 PR, 그것을 관리하는 Argo CD 앱. 워크로드는 지금 버전(가장 최근 ReplicaSet)이 나올 때의 배포입니다. Argo CD 는 저장소의 최신 커밋에 동기화하므로 배포 커밋이 그 앱과 상관없는 커밋일 수 있습니다. 그럴 때는 앱 경로(`source.path`)를 그 시점에 마지막으로 바꾼 커밋을 **이 앱을 바꾼 커밋** 으로 따로 보여 줍니다. 차트와 값 파일 저장소를 함께 쓰는 여러 소스 앱은 Git 저장소 쪽의 커밋을 읽습니다. Argo CD 가 관리하지 않거나 배포 이력(기본 10건)보다 오래된 리소스에는 나오지 않습니다. 배포 저장소와 앱 저장소가 따로면, 배포 커밋의 제목에 적힌 커밋 번호(예: `이미지 갱신 a2b1ea0`)를 앱이 읽을 수 있는 저장소에서 찾아 **원본 커밋**과 그 PR 까지 보여 줍니다. 그러려면 앱 저장소에도 앱을 설치해야 합니다. 커밋마다 넣은 PR, 메시지에 적힌 이슈(`#12`)와 PR 이 닫는 이슈가 붙고, PR 이 없으면 직접 들어간 커밋이라고 적습니다. 이슈는 앱에 Issues 읽기 권한이 있어야 보입니다: 예전에 만든 앱이면 저장소 연결 화면이 빠진 권한과 더하는 곳을 알려 줍니다. 읽은 내용은 backend 가 잠깐 기억합니다 (PR 까지 찾은 커밋 24시간, 그 밖은 5분).

열쇠를 바꾸면 저장한 키를 풀 수 없습니다. 화면이 그렇게 알려 주면 연결을 끊고 다시 연결합니다. 연결을 끊어도 GitHub 의 앱은 남으니 GitHub 의 앱 설정에서 지웁니다. GitHub Enterprise 는 `GITHUB_URL`, `GITHUB_API_URL` 로 주소를 바꿉니다.

## AI 에이전트 잇기 (MCP)

backend 의 `/mcp` 는 [MCP](https://modelcontextprotocol.io) 서버입니다 (Streamable HTTP, 상태 없이 JSON 으로 답함). 에이전트는 사람처럼 로그인하지 않고 **API 토큰**으로 부릅니다.

도구는 여덟 개이고 모두 읽기만 합니다.

| 도구 | 하는 일 |
|---|---|
| `find_resources` | 종류·네임스페이스·상태·이름 일부로 찾기. 문제 있는 것이 먼저 |
| `resource_state` | 리소스 하나의 상태, 요약, 소유자와 자식, 관계, 최근 이벤트, 배포 출처(Argo CD 배포와 커밋·PR·이슈). `at` 을 주면 그 시각의 모습 |
| `recent_changes` | 리소스 하나에 생긴 변화를 최근 것부터 |
| `cause_chain` | 문제가 어떻게 이어졌는지 시간 순서로 (기본은 1시간) |
| `current_problems` | 문제 상태인 리소스와, 여러 워크로드가 함께 겪는 문제 |
| `rollouts` | 기간(기본 6시간, 24시간까지) 안의 배포와 그 커밋·PR·이슈·원본 커밋 |
| `incidents` | 지난 기간(기본 24시간, 7일까지)의 장애: 언제부터 얼마나, 이유, 재시작·OOM 횟수, 그동안의 경고 |
| `incident_evidence` | 장애 하나의 근거: OOM 때의 메모리 한도와 최대 사용량, 종료 코드, 상태 검사 실패의 종류, CPU 스로틀링, 장애 앞의 이미지·한도·복제본 변경과 바꾼 도구(kubectl 직접 수정 표시), 배포, ConfigMap 변경, 자원 부족·볼륨·노드·보안 경고 |

1. **에이전트용 사용자 만들기.** 권한 화면에서 사용자(예: `ops-agent`)를 만들고, 에이전트가 봐도 되는 곳에만 `resource.view` 를 줍니다. 에이전트는 이 사용자가 볼 수 있는 것만 봅니다. 보이지 않는 리소스는 "없다" 고만 답합니다.
2. **토큰 만들기.** 그 사용자의 상세에서 **API 토큰 → 토큰 만들기** 를 누릅니다 (최고 관리자만. 사람은 **내 권한** 에서 자기 토큰을 만듭니다). 토큰은 이때 한 번만 보이고 KubeScope 는 SHA-256 만 둡니다. 유효 기간은 최대 1년이고, 만료가 없는 토큰은 만들 수 없습니다.
   > 사용자 관리 권한만 있는 관리자는 다른 사람의 토큰을 만들 수 없습니다. 토큰은 주인의 권한을 그대로 쓰므로, 만들 수 있으면 자기보다 큰 권한을 얻게 됩니다. 지우기는 그 사용자를 사용 중지할 수 있는 관리자도 할 수 있습니다.
3. **길 열기.** `/mcp` 는 공개 주소로 나가지 않습니다 (인그레스와 HTTPRoute 는 `/api/` 만 backend 로 넘기고 나머지는 web 으로 보냅니다). 클러스터 안의 에이전트 Pod 에 라벨 `kubescope.io/mcp-client: "true"` 를 붙이고 다음으로 설치합니다.
   ```sh
   helm upgrade kubescope charts/kubescope -n kubescope --reuse-values --set mcp.clients=true
   ```
   에이전트 쪽에 나가는 정책이 있으면 `kubescope` 네임스페이스의 backend 8080 도 엽니다.
4. **에이전트에 등록하기.** 주소는 `http://backend.kubescope.svc:8080/mcp`, 머리글은 `Authorization: Bearer <토큰>` 입니다.

알고 쓸 것:

- 도구를 부를 때마다 감사 기록에 `mcp.tool` 로 남습니다 (도구 이름과 인자. 돌려준 내용은 남기지 않습니다). 감사 기록을 남기지 못하면 결과도 주지 않습니다.
- 토큰은 `/mcp` 에서만 받습니다. 토큰으로 다른 API 를 부르거나 무언가를 바꿀 수는 없습니다. 반대로 `/mcp` 는 로그인 세션을 받지 않습니다.
- 사용자를 사용 중지하거나 지우면 그 토큰도 바로 쓸 수 없습니다. 답은 60KiB 에서 자르므로, 넓게 묻기보다 네임스페이스나 종류를 좁혀 묻는 것이 좋습니다.

## 채널 (알림함)

Alertmanager 알림과 챗봇의 알림을 KubeScope 안에서 받아 봅니다. 왼쪽 메뉴의 "채널" 아래에 볼 수 있는 채널마다 항목이 생기고, 읽지 않은 수가 붙습니다.

- **권한** (관리 영역마다): `channel.view`(보기), `channel.ask`(챗봇에게 묻기), `channel.act`(챗봇 글의 조치 버튼 누르기, 만료 필수), `channel.manage`(만들기·연결 조건·받는 토큰·지우기). 채널은 관리 영역 하나에 속하고, 하위 영역까지 권한이 내려갑니다.
  만들기·바꾸기·지우기와 받는 토큰 만들기·지우기는 감사 기록에 남습니다.
- **연결 조건**: 채널마다 라벨 조건을 정합니다. 출처는 기본이 "모든 알림"(Alertmanager·챗봇)이고, 한쪽만 받게 좁힐 수 있습니다 (`namespace = demo`, `severity =~ critical|warning`). 조건 안의 라벨이 모두 맞으면 그 채널로 가고, 알림 하나가 여러 채널에 갈 수 있습니다.
  어느 조건에도 맞지 않으면 "기타 알림"(최고 관리자만)에 모입니다.
- **같은 알림은 한 줄**: 발생과 해소가 같은 fingerprint 로 묶입니다. annotations 는 `summary`, `description`, `runbook_url` 만 씁니다.
- **보관**: 30일, 채널마다 최대 1만 건. 발생 중인 알림은 오래돼도 남깁니다.

### Alertmanager 잇기

1. 최고 관리자로 채널 › 기타 알림 › 설정에서 받는 토큰을 만듭니다 (특정 채널에만 넣으려면 그 채널의 설정에서 만듭니다).
2. 차트 값 `hooks.from` 에 Alertmanager Pod 를 적어 backend 로 오는 길을 엽니다. 받는 주소(`/hooks/`)는 `/api` 밖이라 공개 주소로는 닿지 않습니다.
3. Alertmanager 에 receiver 를 더합니다 (기존 receiver 는 그대로 두고 `continue: true` 로 함께 보냅니다):

```yaml
receivers:
  - name: kubescope
    webhook_configs:
      - url: http://backend.kubescope.svc:8080/hooks/alertmanager
        send_resolved: true
        http_config:
          authorization: { type: Bearer, credentials_file: /etc/alertmanager/secrets/kubescope-hook/token }
route:
  routes:
    - { receiver: kubescope, matchers: [], continue: true }
```

챗봇 같은 다른 프로그램은 `POST /hooks/messages` 에 `{"title": "...", "text": "...", "labels": {...}, "links": [{"label": "...", "url": "https://..."}]}` 를 보냅니다.

### 챗봇에게 묻기

`channel.ask` 가 있는 사람은 채널 화면의 "챗봇에게 묻기" 에서 질문하고, 답을 같은 스레드에서 받습니다. 질문 글은 감사 기록(`channel.ask`)에 남고, 한 사람이 1분에 5번까지 물을 수 있습니다.
탐색기의 상세 패널에서도 **챗봇에게 묻기**로 물을 수 있습니다. 채널은 고르지 않습니다. 그 리소스의 그래프(맨 위 소유자, 예: Deployment 와 그 ReplicaSet·Pod)마다 **나만 보는 질문방**이 저절로 생기고, 같은 그래프에서 다시 물으면 그 방을 다시 씁니다. 보고 있던 리소스와 과거 시점이 질문에 맥락으로 붙고(`about`), 질문 아래에 그 리소스·시점으로 돌아가는 링크가 붙습니다. 질문방은 어느 영역에서든 `channel.ask` 를 받은 사람이 쓸 수 있고, 주인만 보고 지웁니다.

**챗봇은 묻는 사람의 권한을 넘지 않습니다.** 챗봇이 질문을 가져갈 때 KubeScope 는 그 질문 하나만을 위한 토큰을 묻는 사람 이름으로 만들어 함께 넘깁니다. 이 토큰은 15분 동안 유효하고, `/mcp` 에서만 쓰이며, 사용자의 토큰 목록에는 보이지 않습니다. 질문방이면 그 네임스페이스로 더 줄입니다. 함께 넘기는 `scope` 는 챗봇이 KubeScope 밖의 도구(쿠버네티스, 로그, 지표)에서 지킬 범위입니다. 묻는 사람이 그 네임스페이스의 워크로드와 이벤트를 모두 볼 수 있는 곳만 들어가고, 로그와 사용량은 각각의 권한이 있는 곳만 들어갑니다. 범위를 정하지 못하면 빈 범위를 넘겨, 챗봇이 아무것도 조회하지 않게 합니다. 챗봇이 이 토큰으로 부른 도구는 감사 기록에 `chatbot:question/<질문 번호>` 로 남습니다.
KubeScope 는 챗봇을 직접 부르지 않습니다. 챗봇 쪽이 채널에 묶이지 않은 받는 토큰으로 질문을 가져가고(최고 관리자가 만든 토큰만), 답을 같은 토큰으로 넣습니다. 새 비밀값이나 KubeScope 에서 나가는 길이 필요 없습니다.

- `GET /hooks/questions?wait=20`: 아직 가져가지 않은 질문을 최대 5개 줍니다. 없으면 `wait` 초(최대 20)까지 기다립니다. 한 번 준 질문은 다시 주지 않고, 10분 넘게 아무도 가져가지 않은 질문은 화면에 "받지 못함" 으로 보입니다.
  `{"items": [{"id": 12, "channel": "<채널 ID, 기타 알림이면 빈 값>", "thread": "12", "text": "...", "user": "<사용자 ID>"}]}`
- 답: `POST /hooks/messages` 에 `{"reply_to": 12, "key": "...", "title": "...", "text": "..."}`. 질문의 채널·스레드에 들어가고, 같은 `key` 로 다시 보내면 그 답을 고칩니다 ("조사 중" → 결과).

질문에는 답만 합니다. 조치는 아래의 버튼으로 합니다.

### 챗봇 글의 버튼 (조치 승인)

챗봇 글에 버튼(재시작·롤백·증설 승인, 격리 파드 삭제, 재학습·승격)이 있으면 채널에서도 같은 버튼이 보입니다. `channel.act` 가 있는 사람만 누를 수 있고, 누르기 전에 챗봇이 정한 확인 문구를 보여 줍니다.
KubeScope 는 조치를 실행하지 않습니다. 누른 것을 적어 두면(감사 기록 `channel.act`) 챗봇이 질문과 같은 길(`GET /hooks/questions` 의 `actions`)로 가져가 원래 글에서 누른 것처럼 처리하고, 원래 규칙(제안 확인, 허용 대상, 승인 정책)이 그대로 적용됩니다.
처리가 끝나면 챗봇이 카드를 고쳐 버튼이 빠지고, 결과 글이 이어서 들어옵니다. 같은 버튼은 1분 안에 다시 누를 수 없고, 2분 안에 챗봇이 가져가지 않은 것은 실행하지 않습니다.

- 챗봇 글: `POST /hooks/messages` 에 `key`(원래 글 하나), `actions`(`act_`·`sec_`·`mlops_` 버튼, 확인 문구), `origin`(원래 글, 챗봇에게 돌려줄 값). 같은 `key` 면 한 줄을 고칩니다.
- 카드 고치기: `{"key": "...", "update_only": true, ...}` 는 그 key 의 글을 모든 채널에서 고칩니다 (제목·라벨은 그대로).
- 채널에 묶인 토큰은 버튼·원래 글·고치기를 넣을 수 없습니다.

### 격리된 파드 (보기만)

보안 탐지로 파드를 격리하는 도구가 파드에 `security.kube-chatops/quarantine: "true"` 라벨을 붙이면 (원래 라벨을 떼어 Service 와 ReplicaSet 에서 빼내는 방식의 격리), 보안 화면의 **격리된 파드** 탭에 최근 7일의 격리가 나옵니다.
격리 근거(`security.kube-chatops/reason`), 시각(`…/quarantined-at`), 원래 앱(`…/original-labels`), 지금 상태(격리 중, 지워짐, 풀림)를 보이고, 격리 전 워크로드의 격리 앞뒤 재연과 격리 직후의 파드로 잇습니다.
라벨과 어노테이션은 이미 모으는 메타데이터라 따로 수집하지 않으며, 볼 수 있는 파드만 나옵니다 (`GET /api/v1/quarantine`). 채널의 알림·챗봇 글이 가리키는 파드(`namespace`·`pod` 라벨)가 격리됐으면 카드에 🔒 표시가 붙습니다.
카드의 **사건 경과**는 한 격리의 흐름을 시각 순으로 잇습니다: 셸에서 실행한 명령(컨테이너 밖에서 들어온 `kubectl exec` 인지까지), Tetragon 이 막은 실행(대상, 정책, 프로세스 종료·호출 거부·기록만), 같은 파드를 가리키는 알림과 챗봇 조사·조치 글, 격리, ReplicaSet 이 띄운 새 파드, 삭제 (`GET /api/v1/quarantine/{uid}`, `GET /api/v1/channel-messages`).
실행한 명령줄은 로그와 같이 다뤄 그 파드의 **로그 보기** 권한이 있어야 보이고, 알림·챗봇 글은 볼 수 있는 채널의 것만 나옵니다. Tetragon 이벤트는 `LOKI_URL` 을 설정해야 보입니다.
격리 중인 파드에는 **웹 요청** 칸이 있습니다. ‘파드 로그에서 웹 요청 찾기’ 를 누르면 그 파드의 로그를 내 권한으로 읽어(감사 기록에 남음) 웹 서버 접근 로그 줄을 찾고, 공격 시각 10분 전부터 격리 1분 뒤까지의 요청(방법, 경로, 응답 코드, 출발 IP, User-Agent)을 경과에 넣습니다. nginx·apache 의 Common/Combined, uvicorn·gunicorn, Caddy 같은 JSON 접근 로그를 알아봅니다. 쿠버네티스 API 로 읽으므로 Cilium·Hubble 같은 네트워크 플러그인이나 로그 수집기가 없어도 되고, 웹 서버가 접근 로그를 표준 출력에 남기기만 하면 됩니다.
격리 도구는 쿠버네티스 Event 를 남기지 않으므로, backend 가 격리 라벨이 처음 보인 관측에서 파드마다 경고 이벤트(`Quarantined`, 보고자 `kubescope (격리 라벨)`)를 하나 만들어 이벤트 화면과 재연에 보입니다. 격리로 ReplicaSet 이 놓아 준 파드도 워크로드 재연에 남습니다. 또 격리된 파드는 수집기가 오류(`Quarantined`)로 기록하므로 개요·워크로드 목록·변경 이력에도 드러나고, 파드 목록 이름 옆에 🔒 격리 표시가, 개요 맨 위에 격리 중인 파드 안내가 붙습니다.
이벤트 탭에서는 이 격리 이벤트에 **보안 위협** 표시가 붙어 일반 경고와 구분되고, 줄의 재연 단추로 그 무렵의 재연에 들어갑니다. 재연에서는 Tetragon 이 잡은 셸 접속, 차단(프로세스 종료·호출 거부), 막지 못한 실행이 단계 기록에 시각 순으로 들어가고(같은 시도는 묶음), 격리 단계에는 실제로 라벨을 붙인 도구가 적힙니다. 재생이 사건 구간에 들어서면 **보안 장면** 이 겹쳐, 들어온 길(대화형 터미널, 단발 exec, 웹 서버가 띄운 셸, 임시 디렉터리 실행)에 따라 친 명령과 차단을 보여 주고 격리 시각에 탐지 → 라벨 패치 → 통신 차단 → 새 Pod 로 넘어갑니다. 장애 화면의 근거에 보안 격리가 있으면 같은 사건 경과를 그 자리에서 펼쳐 봅니다.
KubeScope 는 격리하거나 풀거나 지우지 않습니다. 지우기는 챗봇 글의 ‘격리 파드 삭제’ 버튼(`channel.act`)으로 합니다.
격리로 볼 라벨은 바꿀 수 있습니다. 기본은 `security.kube-chatops/quarantine` 이고, 다른 격리 도구를 쓰면 agent 의 `KUBESCOPE_QUARANTINE_LABELS` 와 backend 의 `QUARANTINE_LABEL` 에 같은 라벨(`앞부분/이름` 모양)을 넣습니다. backend 는 같은 앞부분의 어노테이션 `reason`, `quarantined-at`, `original-labels` 에서 근거·시각·원래 라벨을 읽습니다. Helm 으로는 `extraEnv.backend` 에 넣습니다.

## 만들어지는 것

**`deploy/cluster` (클러스터 관리자가 적용)**

| 종류 | 이름 | 왜 |
|---|---|---|
| Namespace | `kubescope` | KubeScope가 도는 곳. Pod Security `baseline` 강제, `restricted` 경고 |
| Namespace | `kubescope-users` | 사용자 신원의 이름만 있는 곳. 여기엔 아무것도 만들지 않습니다 (정책이 막습니다) |
| ClusterRole, ClusterRoleBinding | `kubescope-agent` | agent의 읽기 권한 |
| ClusterRoleBinding | `kubescope-agent-catalog` | 4단계에서 만드는 역할을 agent에 연결 |
| Role, RoleBinding | `kubescope-users/kubescope-live-impersonate` | `live` 가 사용자 신원을 대신하는 권한 |
| ClusterRole | `kubescope-user-*` (16개) | 사용자 신원에 연결할 역할. 보기, 로그, ConfigMap·Secret 읽기, 재시작, 수정, 터미널 등 |
| ClusterRole | `kubescope-user-root` | 최고 관리자만 받는 표시 역할 (보호 네임스페이스용) |
| ClusterRole, ClusterRoleBinding | `kubescope-access` | `binder` 의 권한 |
| ValidatingAdmissionPolicy (+Binding) | `kubescope-users-no-identities` | `kubescope-users` 에 진짜 ServiceAccount나 Pod를 만들지 못하게 |
| ValidatingAdmissionPolicy (+Binding) | `kubescope-users-changes` | 사용자 신원이 바꿀 수 있는 것을 좁힘 |
| ValidatingAdmissionPolicy (+Binding) | `kubescope-access-manager` | `binder` 가 만들 수 있는 RoleBinding을 좁힘 |

**`deploy/install` (네임스페이스 `kubescope`)**

| 종류 | 이름 |
|---|---|
| StatefulSet, Service | `postgres` (PVC `data-postgres-0`, 5Gi) |
| Deployment, Service | `backend`, `agent`, `live`, `web` |
| Deployment | `binder` |
| ServiceAccount | `kubescope-agent`, `kubescope-live`, `kubescope-access` |
| Job, ConfigMap | `app-db-role-N`, `live-db-role-N`, `binder-db-role-N` (부품마다 DB 계정과 권한을 따로 만듭니다) |
| NetworkPolicy | 부품 사이에 필요한 길만 엽니다 |
| Ingress 또는 HTTPRoute | `kubescope` |

부품마다 DB 계정이 다릅니다. backend는 표를 가진 일반 계정이고, live는 로그인과 권한을 읽고 감사 기록을 쓰기만 하며, binder는 권한을 읽고 자기 상태만 씁니다. 하나가 뚫려도 다른 부품의 일까지 할 수 없게 하려는 것입니다.

## 권한 이야기

KubeScope를 설치하는 것은 클러스터에 꽤 강한 권한을 들이는 일입니다. 무엇이 어디까지 할 수 있는지 숨김없이 적습니다.

### agent: 읽기만

`deploy/kubescope-agent/rbac.yaml` 에 적힌 종류를 get, list, watch 합니다. **Secret은 목록에도 없고, agent 설정으로도 수집하지 않습니다.** ConfigMap은 이름과 소유자만 보내고 값은 버립니다. 그 밖에도 비밀이 섞일 수 있는 곳(어노테이션의 last-applied, StorageClass의 parameters, ServiceAccount의 Secret 이름 등)은 agent가 보내기 전에 버립니다. RBAC 객체는 모으지만 최고 관리자에게만 보여 줍니다. 다른 사람의 권한이 드러나기 때문입니다.

### live: 사용자 신원으로만

`live` 는 사람마다 `system:serviceaccount:kubescope-users:u-<사용자 ID>` 라는 신원으로 API 서버에 요청합니다. 실제 ServiceAccount나 토큰은 만들지 않고 이름만 대신(impersonate)합니다. `live` 자신에게는 이 대신하기 권한 말고는 아무 권한이 없습니다. 그래서 어떤 사람이 무엇을 할 수 있는지는 **그 신원에 연결된 RoleBinding** 이 정합니다.

ConfigMap·Secret 값, 로그, YAML은 요청할 때 그 자리에서 읽어 보여 주고, 저장하거나 로그에 남기지 않습니다. 감사 기록에는 누가 어느 것의 어떤 키를 봤는지만 남습니다.

### Secret 값은 어떻게 다루나

- agent 는 Secret 을 읽지 않습니다. ClusterRole 에 `secrets` 가 없고, 전체 종류 화면의 역할을 만드는 `rbac` 명령도 Secret 을 넣지 않습니다. 그래서 KubeScope 의 DB 에는 Secret 객체가 없습니다.
- Secret 을 보는 길은 `live` 하나입니다. **전체 종류 → Secret** 에서 네임스페이스를 고르면 그때 그 사람의 신원으로 목록을 읽고, **키 보기**, **값 보기** 를 누를 때마다 다시 읽습니다. 응답은 브라우저에만 가고(`Cache-Control: no-store`) 저장하지 않습니다.
- 권한은 둘로 나뉩니다. `secret.view` 는 이름과 종류, 키 개수까지, `secret.values.view` 는 키 이름과 값입니다(키 단위로도 줄 수 있습니다). 각각 쿠버네티스 역할 `kubescope-user-secret-list`, `kubescope-user-secret-read` 가 그 네임스페이스에 연결돼야 실제로 읽힙니다.
- 볼 때마다, 거부됐을 때도 감사 기록에 누가 어느 Secret 의 어떤 키를 요청했는지 남습니다. 값은 남기지 않고, 기록하지 못하면 값도 주지 않습니다.
- 그 밖의 화면도 Secret 을 피해 갑니다. YAML 보기는 Secret 과 ConfigMap 을 지원하지 않고 env 값·command·args 를 가립니다. "설치된 것" 의 Helm 차트 목록은 릴리스 Secret 을 읽지 않고 워크로드의 라벨과 Argo CD 앱에서 찾습니다. 다른 클러스터의 Secret 은 볼 수 없습니다.

### binder: 정해진 역할만, 정해진 곳에만

화면에서 "dev 그룹에게 team-a 네임스페이스의 재시작" 을 주면, `binder` 가 그 그룹 사람들의 신원에 `kubescope-user-workload-restart` 를 연결하는 RoleBinding을 만듭니다. 권한을 거두거나 기한이 지나면 지웁니다. `*` 나 `team-*` 로 주면 나중에 생긴 네임스페이스에도 따라 붙습니다. ClusterRoleBinding은 만들지 않습니다.

`binder` 가 뚫렸을 때를 생각해 admission 정책 `kubescope-access-manager` 가 다음만 허락합니다.
- `kubescope-user-` 로 시작하는 정해진 역할만
- 대상은 `kubescope-users` 의 사용자 신원만
- 이름과 표시(`app.kubernetes.io/managed-by=kubescope-access`)가 정해진 꼴일 때만

### 보호하는 네임스페이스

`kube-system`, `kube-public`, `kube-node-lease`, `kubescope`, `kubescope-users` 다섯 곳에는 **최고 관리자만** 권한이 연결됩니다 (Secret 역할은 최고 관리자에게도 연결하지 않습니다). 일반 사용자에게 `*` 로 줘도 이 다섯은 빠집니다. 정책 `kubescope-users-changes` 는 이 다섯 곳에서의 변경과 터미널을 최고 관리자의 표시 역할(`kubescope-user-root`)이 있을 때만 허락합니다. 목록을 바꾸려면 `deploy/kubescope-access/policy.yaml`, `deploy/kubescope-live/changes-policy.yaml`, `internal/backend/access/cluster.go`, `web/src/lib/policy.ts` 를 함께 고쳐야 합니다 (시험이 서로 같은지 확인합니다).

### 사용자 신원이 바꿀 수 있는 것

RBAC만으로는 "재시작은 되고 이미지 변경은 안 되는" 식의 구분을 할 수 없습니다. 둘 다 `patch` 이기 때문입니다. 그래서 `kubescope-users-changes` 정책이 사용자 신원의 변경을 한 번 더 봅니다. 재시작은 재시작 어노테이션만, 크기 조정은 replicas만 바꿀 수 있습니다. 호스트에 닿는 Pod(hostPath, hostNetwork, privileged 등)는 만들거나 그렇게 고칠 수 없습니다. attach, port-forward, proxy는 막혀 있습니다. 자세한 규칙은 `deploy/kubescope-live/changes-policy.yaml` 에 주석과 함께 있습니다.

## 사용자와 권한 나눠 주기

왼쪽 메뉴 **관리 › 권한** 에서 합니다. 탭은 사용자와 그룹, 역할, 내 권한, 권한 요청, 클러스터(최고 관리자만)입니다.

1. **사용자 만들기**: 이름을 정하고 **초대 링크** 를 만들어 전해 줍니다. 받은 사람이 링크를 열어 아이디와 비밀번호를 정합니다. 링크는 한 번만 쓸 수 있습니다.
2. **그룹** 을 만들어 사람을 묶어 두면 권한을 한꺼번에 주기 쉽습니다.
3. **권한 주기**: 누구에게(사용자나 그룹), 무엇을(보기, 로그, ConfigMap 값, 재시작, 터미널 등), 어디서(네임스페이스, `team-*`, `*`, 또는 특정 리소스 이름)를 고릅니다. 바꾸는 권한은 기한이 있어야 하고 최대 30일입니다.
   - **한 번에 고르기**(기본): 네임스페이스·종류·동작을 여러 개 고릅니다. "앱 운영에 쓰는 것", "워크로드", "네트워크" 같은 종류 묶음과 "보기만", "문제 확인", "운영", "개발" 같은 동작 묶음을 누르면 한꺼번에 들어갑니다. 앱 하나(예: Deployment `web`)를 고르면 그 앱이 만든 Pod, 연결된 Service·Ingress·ConfigMap·HPA 를 관계 그래프에서 찾아 함께 줍니다(뺄 수 있습니다). 오른쪽 요약에서 줄 권한의 수, 맞지 않아 빠진 조합, 이미 받은 것을 확인합니다. 한 번에 300개까지 줄 수 있습니다.
   - **하나씩 고르기**: 대상 하나씩 정확히 고릅니다.
   - **YAML·JSON**: 정책 글을 직접 씁니다. 쓰는 자리에 맞는 값을 추천합니다. `namespace:` 옆에서 `de` 까지 치면 `demo` 가 흐리게 보이고 Tab 으로 넣고, `name:` 에서는 같은 대상에 적은 네임스페이스와 종류로 실제 이름을 찾습니다. 항목과 동작은 "쓸 수 있는 항목과 동작 보기" 표에 뜻과 예가 있습니다.
   - 받은 권한은 네임스페이스와 대상으로 묶어서 보여 주고(묶어 보기), 동작 칩의 ×로 거둡니다. 하나씩 보기에서는 쿠버네티스 권한(RBAC) 연결 상태를 자세히 봅니다.
4. **역할로 주기**: 자주 주는 묶음은 **역할** 탭에서 미리 만들어 둡니다 (예: 보기 전용, 개발자, 운영자). 대상의 네임스페이스를 "할당할 때 정함"(`{namespace}`)으로 두면 같은 역할을 네임스페이스마다 줄 수 있습니다. 사람이나 그룹의 상세에서 **역할 할당** 으로 역할, 네임스페이스, 만료를 고르면 항목마다 권한이 생깁니다.
   - 역할을 고치면 받은 사람 모두에게 반영됩니다. 늘어난 항목은 고친 사람의 권한으로 주므로, 받은 사람 가운데 그 항목을 줄 수 없는 대상이 있으면 고치지 않습니다. 줄어든 항목은 거둡니다.
   - 역할에는 만드는 사람이 나눠 줄 수 있는 권한만 담을 수 있고(쿠버네티스 RBAC 의 escalate 와 같은 생각), 할당할 때도 할당하는 사람이 모두 줄 수 있어야 합니다. 바꾸는 동작이 든 역할은 할당할 때 만료(최대 30일)를 정합니다.
   - 역할로 받은 권한은 하나씩 거둘 수 없고 할당을 거둡니다. 할당이 남은 역할은 지울 수 없습니다. 직접 주기와 역할은 함께 쓸 수 있습니다.
   - 역할 관리 권한은 `role.view`(보기), `role.manage`(만들기·고치기·지우기)이고, 관리 영역마다 줍니다. 권한을 줄 수 있는 관리자에게는 자기 영역과 위 영역의 역할이 보입니다.
5. 저장하면 `binder` 가 몇 초 안에 RoleBinding을 맞춥니다. 최고 관리자는 권한 화면 위쪽에서 `binder` 가 마지막으로 언제 맞췄는지, 실패한 것이 있는지 볼 수 있습니다.

**권한 요청** 탭에서는 사용자가 대상, 할 일, 쓸 시간(30분~24시간), 이유를 적어 요청합니다. 그 권한을 줄 수 있는 다른 관리자가 승인하면 그 시간 동안만 쓸 수 있는 권한이 생기고, 자기 요청은 승인할 수 없습니다. 24시간 안에 결정하지 않으면 요청이 만료됩니다. 터미널처럼 위험한 권한을 상시로 주지 않고 필요할 때만 쓰게 할 때 좋습니다.

요청이 기다리고 있다는 것을 알리려면 `deploy/components/prometheus` 의 규칙 `KubeScopeAccessRequestPending` 을 씁니다. backend 가 기다리는 요청 수를 메트릭 `kubescope_access_requests_pending` 으로 내보내고(30초마다 셈), 0보다 크면 Alertmanager 가 정한 곳(Slack 등)으로 알립니다. 누가 무엇을 요청했는지는 알림에 넣지 않습니다. Prometheus 의 `ruleSelector` 에 맞는 레이블(예: kube-prometheus-stack 의 `release`)을 덧씌우기에서 붙이고, `runbook_url` 에 요청 화면(`https://<주소>/access?view=requests`)을 적으면 알림에서 바로 열 수 있습니다.

**관리 영역** 을 만들면 팀마다 하위 관리자를 둘 수 있습니다. 하위 관리자는 자기 영역의 사람에게, 자기가 가진 것까지만 줄 수 있습니다.

**ConfigMap과 Secret** 은 "키 이름 보기" 와 "값 보기" 가 나뉘어 있고, 키 단위로 줄 수도 있습니다. Secret 값은 **전체 종류 → Secret** 에서 네임스페이스를 고르고 **키 보기**, **값 보기** 를 차례로 누르면 볼 수 있습니다. 볼 때마다 감사 기록에 남습니다.

**터미널** 은 컨테이너가 할 수 있는 모든 것을 할 수 있게 해 줍니다. 그 Pod의 Secret, 환경 변수, ServiceAccount를 쓸 수 있습니다. 꼭 필요한 사람에게 짧은 기한으로 주세요. Enter로 보낸 명령은 줄 단위로 감사 기록에 남고, 기록하지 못하면 그 명령은 실행되지 않고 터미널이 닫힙니다. 출력은 남기지 않습니다.

### 줄 수 있는 권한

권한은 "누가, 무엇을, 어디서" 로 이뤄집니다. "어디서" 는 네임스페이스, 종류(API 그룹과 리소스), 이름이고, 이름 대신 워크로드(`apps/deployments/web`)를 적으면 그 워크로드가 만든 Pod 까지 따라갑니다. 실시간 조회와 변경에 필요한 쿠버네티스 역할은 권한을 주면 `binder` 가 알아서 연결하므로 RBAC 을 따로 줄 필요가 없습니다.

| 권한 | 할 수 있는 일 |
|---|---|
| `resource.view` | 지금 상태, 관계, 전체 종류의 항목 보기 |
| `resource.history`, `resource.events` | 과거 시점·변화 기록·재연, 그리고 Event 보기 |
| `pod.metrics`, `pod.logs` | Pod 사용량, 로그 보기 |
| `resource.yaml.view` | YAML 보기 (비밀일 수 있는 값은 가림) |
| `configmap.keys.view`, `configmap.values.view` | ConfigMap 의 키 이름, 값 보기 (키 단위로 줄 수 있음) |
| `secret.view`, `secret.values.view` | Secret 의 목록, 키와 값 보기 |
| `workload.restart`, `workload.scale` | 재시작, 크기 조정 |
| `configmap.values.edit`, `resource.patch`, `resource.create`, `resource.delete` | ConfigMap 값 수정, YAML 수정, 만들기, 삭제 |
| `pod.exec` | 터미널 접속 |
| `channel.*`, `role.*`, `user.*`, `group.*`, `unit.*`, `grant.*` | 채널과 관리 권한. 네임스페이스가 아니라 관리 영역마다 줍니다 |

클러스터를 바꾸는 권한(재시작부터 터미널까지, 그리고 `channel.act`)은 줄 때 만료를 꼭 정해야 합니다. 화면의 "쓸 수 있는 항목과 동작 보기" 에 같은 목록이 뜻과 함께 있고, 정확한 규칙은 `docs/api.md` 에 있습니다.

### 감사 기록

최고 관리자는 왼쪽 메뉴 **관리 › 감사 기록** 에서 누가 언제 무엇을 했는지 봅니다. 종류별 표로 나뉘어 있습니다: 챗봇 질문(질문마다 챗봇이 부른 도구까지), 조치 버튼, MCP 호출, 권한 변경, 로그인·토큰, 리소스 접근(값·로그·YAML 보기, 변경, 터미널), 채널 관리. 사람이나 터미널 세션 하나로 좁혀 볼 수 있고, 거부된 시도도 이유와 함께 남습니다. 값, 로그 내용, 터미널 출력은 남기지 않습니다. 접속 IP 를 남기려면 [설정](#설정)의 `CLIENT_IP_HEADER` 를 넣습니다.

### 로그인 방식

로그인 방식은 하나만 씁니다. 기본 배포는 **자체 로그인**(`AUTH_LOCAL=true`)이라 따로 준비할 것이 없습니다. 사용자는 초대 링크로 아이디와 비밀번호(15자 이상)를 정하고, 세션은 8시간입니다. 2단계 인증은 없으므로 필요하면 OIDC 를 씁니다.

### OIDC로 로그인하기

자체 로그인 대신 Keycloak 같은 OIDC 제공자를 쓸 수 있습니다. backend와 live **둘 다** 에 같은 값을 넣습니다. OIDC 값을 모두 넣으면 `AUTH_LOCAL=true` 가 남아 있어도 자체 로그인은 꺼지고, 일부만 넣으면 부품이 시작하지 않습니다 (설정이 빠졌다고 로그인 없이 열리지 않게 하려는 것입니다).

| 환경 변수 | 값 |
|---|---|
| `OIDC_ISSUER` | 발급자 주소 (`https://...`) |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | 클라이언트. 비밀은 Secret에서 `valueFrom` 으로 넣습니다 |
| `OIDC_ALLOWED_GROUP` | 이 그룹에 있는 사람만 들어올 수 있습니다. ID 토큰의 `groups` 값으로 봅니다 |
| `PUBLIC_URL` | 이미 들어 있는 값. 제공자에 등록할 리디렉션 주소는 `<PUBLIC_URL>/api/v1/auth/callback` 입니다 |
| `ACCESS_ROOT_SUBJECT` | (backend만, 선택) 최고 관리자가 아직 없을 때 이 계정(subject)을 첫 최고 관리자로 만듭니다 |

Helm 으로 설치했다면 `extraEnv` 에 넣습니다. 클라이언트 비밀은 values 에 적지 말고 미리 만든 Secret 을 가리킵니다.

```yaml
extraEnv:
  backend: &oidc
    - { name: OIDC_ISSUER, value: "https://sso.example.com/realms/main" }
    - { name: OIDC_CLIENT_ID, value: kubescope }
    - name: OIDC_CLIENT_SECRET
      valueFrom: { secretKeyRef: { name: kubescope-oidc, key: client-secret } }
    - { name: OIDC_ALLOWED_GROUP, value: kubescope-users }
  live: *oidc
```

OIDC에서도 KubeScope 사용자와 로그인 계정은 초대 링크로 연결합니다. 그룹에 있다고 저절로 사용자가 되지는 않습니다. 첫 최고 관리자는 `ACCESS_ROOT_SUBJECT` 를 쓰거나, 자체 로그인과 같이 `root-link` 명령으로 링크를 만들어 연결합니다. 로그아웃은 KubeScope 세션만 끝내고 제공자의 로그인은 그대로 둡니다.

## 설정

자주 바꾸는 것만 적습니다. 나머지는 각 `cmd/*/main.go` 위쪽 주석과 `docs/api.md` 에 있습니다.

| 부품 | 환경 변수 | 기본값 | 뜻 |
|---|---|---|---|
| backend | `RETENTION_DAYS` | `7` | 이벤트와 변경 이력을 두는 날 수. `0` 이면 지우지 않습니다 |
| backend | `USAGE_RETENTION_HOURS` | `48` | Pod 사용량을 두는 시간 |
| backend | `PROMETHEUS_URL` | 없음 | 있으면 48시간보다 앞의 사용량(보존 기간까지)과 노드 사용 추이를 Prometheus 에서 읽습니다 (예: `http://kube-prometheus-kube-prome-prometheus.monitoring.svc:9090`). backend 가 Prometheus 의 9090 에 닿아야 하고(`deploy/components/prometheus` 의 NetworkPolicy), Prometheus 쪽에 들어오는 정책이 있으면 kubescope 의 backend 를 허용해야 합니다. cAdvisor(kubelet)와 node-exporter 를 긁고 있어야 합니다 |
| backend | `LOKI_URL`, `TETRAGON_LOKI_SELECTOR` | 없음 | 둘 다 있으면 격리된 파드의 경과에 Tetragon 이벤트(셸에서 실행한 명령, 정책이 막은 실행과 그 조치)를 Loki 에서 읽어 넣습니다. 셀렉터는 Tetragon 의 JSON 이벤트 줄이 있는 스트림입니다 (예: `{namespace="kube-system", container="export-stdout"}`). 파드 하나, 격리 전 2시간~격리 뒤 30분, 2000줄까지만 읽습니다. backend 가 Loki 의 3100 에 닿아야 합니다(`deploy/components/loki` 의 NetworkPolicy) |
| backend | `RUNTIME_JUDGE_LOKI_SELECTOR` | 없음 | `LOKI_URL` 과 함께 있으면 보안 화면의 **런타임 판단** 보기에 런타임 이상 판단기(kube-chatops 의 runtime-judge 처럼 `{"step": "flagged", ...}` JSON 줄을 남기는 것)가 파드 안 세션을 이상·심각으로 올린 기록을 보입니다: 단계와 점수, 이유(신호), 실행한 명령. 명령줄이 들어 있어 그 파드의 ‘로그 보기’ 권한이 있어야 보입니다. 최근 24시간(최대 7일), 2000줄까지 읽습니다. 채널의 `RuntimeSession*` 알림과 그 조사 결과에는 이 보기로 가는 ‘판단 근거 보기’ 링크가 붙습니다 |
| backend | `HUBBLE_RELAY_ADDR` | 없음 | 있으면 격리된 파드의 경과에 Hubble Relay 에서 읽은 네트워크 흐름(연결, 막힌 연결과 막은 정책, HTTP·DNS)을 넣습니다 (예: `hubble-relay.kube-system.svc:80`). 파드 하나, 최대 6시간, 5000개까지 읽습니다. backend 가 Relay 의 4245 에 닿아야 합니다(`deploy/components/hubble` 의 NetworkPolicy). `GET /api/v1/network/flows` |
| backend | `FALCO_LOKI_SELECTOR` | 없음 | `LOKI_URL` 과 함께 있으면 격리된 파드의 경과와 재연에 Falco 의 JSON 경보(규칙, 명령줄, 부모, 파일)를 넣습니다. 경보의 `output_fields` 에 `k8s.ns.name`·`k8s.pod.name` 이 있어야 합니다. 파드 하나, 최대 6시간, 2000줄 |
| backend | `AUDIT_LOKI_SELECTOR` | 없음 | `LOKI_URL` 과 함께 있으면 격리된 파드의 경과와 재연에 쿠버네티스 감사 로그의 exec(누가, 명령, 출발 IP, 도구)를 넣습니다. 감사 정책이 `pods/exec` 를 Metadata 이상으로 남겨야 합니다. 파드 하나, 최대 6시간, 2000줄 |
| backend | `HUBBLE_LOKI_SELECTOR` | 없음 | `LOKI_URL` 과 함께 있으면 네트워크 흐름을 Relay 대신 Loki 에 모인 Hubble 흐름 내보내기에서 읽습니다 (지난 사건). 파드 이름이 든 줄만, 2000줄까지 |
| backend | `ISTIO_ACCESS_LOGS` | `false` | `true` 면 웹 요청 찾기가 `istio-proxy` 사이드카의 접근 로그도 읽습니다 |
| backend | `SECRET_KEY` | 없음 | 다시 꺼내 쓸 비밀(GitHub App 의 개인 키)을 DB 에 잠그는 열쇠. base64 로 적은 32바이트 (`openssl rand -base64 32`). 없으면 [저장소 연결](#저장소-연결-github-app)이 꺼집니다. 바꾸면 다시 연결해야 합니다 |
| backend | `GITHUB_URL`, `GITHUB_API_URL` | `https://github.com`, `https://api.github.com` | GitHub Enterprise 를 쓸 때의 주소 |
| backend, live | `CLIENT_IP_HEADER` | 없음 | 감사 기록에 남길 접속 IP의 헤더 (예: `X-Forwarded-For`). **믿을 수 있는 프록시가 덮어쓰는 헤더만** 쓰세요 |
| agent | `KUBESCOPE_EXTRA_RESOURCES` | `all` | 기본 종류 말고 더 볼 종류. 쉼표로 이름을 적거나 `all`. 없는 CRD나 권한 없는 종류는 건너뜁니다 |
| agent | `KUBESCOPE_EXCLUDE_NAMESPACES` | `kube-public,kube-node-lease` | 지켜보지 않을 네임스페이스 |
| agent | `KUBESCOPE_QUARANTINE_LABELS` | `security.kube-chatops/quarantine` | 값이 `true` 면 격리로 보는 라벨 키 (쉼표로 여럿). 격리된 파드는 컨테이너가 멀쩡해도 오류(`Quarantined`)로 기록됩니다. `-` 면 끕니다 |
| agent | `KUBESCOPE_EXCLUDE_RESOURCES` | `secrets` | 지켜보지 않을 종류. `secrets` 는 빼지 마세요 |
| agent | `KUBESCOPE_CATALOG` | `true` | 전체 종류 화면에 쓸, 모든 API 종류의 이름과 상태 열을 10분마다 읽습니다 |
| agent | `KUBESCOPE_CATALOG_EXCLUDE` | `reports.kyverno.io` | 전체 종류 화면에서 뺄 것 (`그룹` 이나 `그룹/리소스`) |
| agent | `KUBESCOPE_NODE_METRICS`, `KUBESCOPE_POD_METRICS` | `true` | 사용량 수집 (metrics-server 필요) |
| agent | `KUBESCOPE_LOG_LEVEL` | `info` | agent 의 로그 수준 |

기본값은 `deploy/base` 의 매니페스트(차트도 같습니다)에 적힌 값입니다. agent 의 수집 설정을 어떻게 고르는지는 [수집 대상 고르기](#수집-대상-고르기)에, 로그인 설정은 [OIDC로 로그인하기](#oidc로-로그인하기)에 있습니다.

설정을 바꿀 때는 `deploy/base` 를 직접 고치기보다 `deploy/install/kustomization.yaml` 에 `patches` 를 더하는 편이 업그레이드할 때 편합니다. Helm 이라면 값 파일에 덮어쓸 값만 적습니다.

**감사 기록은 자동으로 지우지 않습니다.** `RETENTION_DAYS` 는 이벤트와 변경 이력만 정리합니다. 감사 기록에는 터미널에서 입력한 명령도 들어 있으니, 오래 두고 싶지 않다면 DB에서 직접 정리하는 절차를 정해 두세요.

## 업그레이드와 삭제

**Helm 업그레이드**: 새 버전의 값을 확인하고 올립니다. 비밀값은 그대로 남습니다.

```sh
helm show values $CHART --version <새 버전> | diff values-default.yaml - | less   # 기본값에서 바뀐 것 확인
helm upgrade kubescope $CHART --version <새 버전> -n kubescope -f values.yaml
```

**Helm 삭제**: `helm uninstall kubescope -n kubescope` 뒤, 아래 kustomize 삭제의 binder 바인딩 명령, 4단계에서 만든 `kubescope-agent-catalog` 역할 삭제, PVC 안내를 따릅니다. 비밀값 다섯 개는 다시 설치할 때를 위해 남으므로, 완전히 지우려면 네임스페이스를 지웁니다.

**kustomize 업그레이드**: 저장소를 새로 받고 1단계와 3단계를 다시 적용합니다. 역할이나 정책이 바뀌는 업그레이드는 `deploy/cluster` 를 **먼저** 적용해야 합니다. 새 부품이 새 역할을 쓰기 때문입니다. DB 표는 backend가 시작하면서 맞춥니다.

**kustomize 삭제**:
```sh
kubectl delete -k deploy/install
# binder가 만든 사용자 바인딩 (모든 네임스페이스)
kubectl delete rolebindings -A -l app.kubernetes.io/managed-by=kubescope-access
kubectl delete -k deploy/cluster
kubectl delete clusterrole kubescope-agent-catalog   # 4단계에서 만들었다면
```
PVC `kubescope/data-postgres-0` 은 StatefulSet을 지워도 남습니다. 기록까지 지우려면 네임스페이스와 함께 지워집니다 (`deploy/cluster` 삭제). **되돌릴 수 없으니** 먼저 백업하세요.

## 문제가 생기면

| 증상 | 볼 곳 |
|---|---|
| 로그인 화면에서 넘어가지 않음 | `PUBLIC_URL` 이 브라우저 주소와 정확히 같은지 (끝의 `/`, 포트까지). backend와 live가 같은 값인지 |
| 화면은 뜨는데 "API 없음" 같은 오류 | 인그레스가 `/api/` 를 backend로, `/api/v1/live/` 를 live로 보내는지 |
| agent가 Ready가 되지 않음 | `kubectl -n kubescope logs deploy/agent`. API 서버로 나가는 네트워크 정책, agent의 ClusterRole |
| 노드·Pod 사용량이 비어 있음 | metrics-server 가 있는지, agent 가 `metrics.k8s.io` 를 읽을 수 있는지 (agent 로그의 경고). [수집 대상 고르기](#수집-대상-고르기) |
| 어떤 종류가 안 보임 | agent 로그의 "추가 종류를 건너뜀" 줄에 이유(API 서버에 없음, 권한 없음)가 있습니다 |
| 전체 종류 화면에 "권한 없음" | 4단계의 역할을 만들지 않았거나, 그 뒤에 설치한 CRD |
| 권한을 줬는데 "쿠버네티스 권한(RBAC)으로는 할 수 없습니다" | 권한 화면 위쪽의 binder 상태(최고 관리자). `kubectl -n kubescope logs deploy/binder` |
| 보호 네임스페이스에서 일반 사용자가 안 됨 | 의도한 동작입니다. 최고 관리자만 됩니다 |
| 터미널이 금방 끊김 | 인그레스의 WebSocket 읽기 제한 시간 (`ingress.yaml` 의 주석) |

## 알고 써야 할 것

- `live` 가 뚫리면 사용자들이 받은 모든 권한을 쓸 수 있습니다. 넓게 줄수록 피해도 넓어집니다. 그래서 바꾸는 권한은 기한을 두게 했습니다.
- backend나 DB가 뚫리면 가짜 세션이나 권한을 만들 수 있습니다. 이때도 한도는 admission 정책과 보호 네임스페이스입니다.
- 수정·만들기 권한이 있는 사람은 그 네임스페이스의 Secret을 Pod에 넣어 읽을 수 있습니다. 쿠버네티스 자체가 그렇습니다. 만들기는 `default` ServiceAccount만 쓸 수 있게 막아 두었으니, **`default` 에는 권한을 연결하지 마세요.**
- 사용자 신원은 `system:serviceaccounts`, `system:authenticated` 그룹에도 들어갑니다. 이 그룹들에 바인딩을 걸면 KubeScope 사용자 모두에게 적용됩니다.
- `cluster-admin` 처럼 `*` 가 들어간 역할을 사용자 신원에 직접 연결하면 정책 일부를 지나칠 수 있습니다. 권한은 KubeScope 화면에서만 주세요.

## 개발

저장소는 이렇게 나뉘어 있습니다.

| 경로 | 내용 |
|---|---|
| `cmd/agent`, `cmd/backend`, `cmd/live`, `cmd/binder` | 부품의 진입점. 코드는 `internal/agent`, `internal/backend` 아래에 있습니다 |
| `web/` | 화면 (Vite, React, TypeScript). 자세한 것은 `web/README.md` |
| `deploy/` | 배포의 원본인 kustomize 묶음. `base`(부품), `cluster`(클러스터 범위의 권한과 정책), `install`(설치용 덧씌우기), `components`(골라 켜는 것) |
| `charts/` | Helm 차트. `templates/zz-*.yaml` 은 `deploy/` 에서 만들어지므로 직접 고치지 않습니다 |
| `docs/api.md` | HTTP API |

**화면만 띄워 보기.** 클러스터도 백엔드도 없이 가짜 클러스터로 화면을 띄웁니다. Node 22 이상과 pnpm 이 필요합니다.

```sh
cd web && pnpm install
pnpm dev:mock          # http://127.0.0.1:5173
```

**실제 백엔드에 붙이기.** 설치된 KubeScope 의 backend 를 port-forward 하고 개발 서버가 `/api` 를 그리로 넘기게 합니다. 로그인을 켠 배포는 로그인과 바꾸는 요청의 `Origin` 이 `PUBLIC_URL` 과 같아야 받습니다(`docs/api.md`). 개발 서버로는 로그인을 켜지 않은 backend 에 붙이는 편이 간단합니다.

```sh
kubectl -n kubescope port-forward svc/backend 18080:8080
cd web && pnpm dev     # 기본으로 http://127.0.0.1:18080 에 붙습니다. 다른 주소는 KUBESCOPE_API=...
```

**backend 를 직접 띄우기.** PostgreSQL 하나와 환경 변수 두 개면 뜹니다. 표는 시작하면서 만듭니다. 로그인 설정을 주지 않으면 로그인 없이 누구나 보는 상태로 뜨므로 개발할 때만 이렇게 씁니다. agent 는 클러스터 밖에서는 `KUBECONFIG`(없으면 `~/.kube/config`)로 붙습니다.

```sh
DATABASE_URL=postgres://... INGEST_API_KEY=dev go run ./cmd/backend      # HTTP :8080, gRPC :9090
KUBESCOPE_BACKEND_ADDRESS=127.0.0.1:9090 KUBESCOPE_BACKEND_API_KEY=dev \
  KUBESCOPE_BACKEND_TLS_ENABLED=false KUBESCOPE_EXCLUDE_RESOURCES=secrets KUBESCOPE_METRICS_PORT=9091 go run ./cmd/agent
```

**시험과 검사.**

```sh
go test ./...                           # PostgreSQL 시험은 KUBESCOPE_TEST_DSN 이 있을 때만
cd web && pnpm lint && pnpm test
go run ./hack/genchart -check           # deploy/ 를 고쳤다면: 차트가 같은지 확인 (다시 만들려면 -check 없이, kubectl 필요)
```

**차트 내기.** `charts/` 가 바뀌면(이미지 태그를 올리는 배포 커밋 포함) `Chart.yaml` 의 `version` 도 함께 올립니다. 이미 올라간 버전과 내용이 다른데 버전이 같으면 CI 가 실패합니다. main 에 들어가면 CI 가 새 버전을 `oci://ghcr.io/world-to-code/kube-scope/charts` 에 올립니다. 이미지 태그만 바뀌면 patch, 값이나 리소스가 바뀌면 minor 를 올리고, README 의 `--version` 도 맞춥니다.

이미지는 부품 넷이 `Dockerfile` 하나를 `--build-arg CMD=agent|backend|live|binder` 로 나눠 쓰고, 화면은 `web/Dockerfile` 입니다.

API는 `docs/api.md`, 권한 설계는 `deploy/kubescope-live/README.md` 와 `deploy/kubescope-access/README.md` 에 있습니다. 맨 위의 `SPEC.md`, `BACKEND.md`, `AGENT.md` 는 처음의 설계 문서라 지금 구현과 다른 곳이 있습니다. 지금의 동작은 이 문서와 `docs/api.md` 를 기준으로 봅니다.
