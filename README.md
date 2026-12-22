# KubeScope

**지나간 장애를 다시 재생하는 쿠버네티스 대시보드.** 쿠버네티스는 Event 를 1시간 뒤에 지우고, 지워진 Pod 는 아무것도 남기지 않습니다. KubeScope 는 리소스가 바뀔 때마다 기록해 두었다가, 장애 앞뒤에 무엇이 어떤 순서로 바뀌었는지 보여 줍니다.

[문서](https://world-to-code.github.io/kube-scope/) · [데모 (설치 없이 브라우저에서)](https://world-to-code.github.io/kube-scope/demo/) · [빠르게 써 보기](#빠르게-써-보기)

![데모의 checkout-api 장애를 재생하는 모습: ConfigMap 변경, 생존 검사 실패, 재시작 반복, Deployment 저하가 단계 기록에 차례로 쌓입니다](site/public/replay.gif)

- **장애 근거**: 재시작·OOM·크래시 루프를 워크로드별로 묶고, 그때의 종료 코드, 한도와 사용량, 앞서 있었던 배포와 설정 변경을 붙입니다.
- **재연과 과거 시점**: 장애 10분 전부터 상태 변화와 Event 를 재생하고, 관계 그래프·목록·상세를 어느 시각으로든 되돌려 봅니다.
- **변화 기록**: 무엇이 언제 바뀌었는지, kubectl·Helm·Argo CD 가운데 누가 바꿨는지 남깁니다.
- **통신 확인**: 네트워크 정책을 계산해 어디서 어디로 보낼 수 있는지 보이고, 고치기 전에 영향을 미리 봅니다.
- **생태계 리소스**: Istio, Linkerd, Flux, KEDA, cert-manager 등 40종의 CRD 를 하는 일에 맞는 메뉴와 그래프 자리에 놓습니다.
- **터미널**: 브라우저에서 클러스터 안의 kubectl 과 노드 셸을 엽니다. kubeconfig 없이 내 신원과 KubeScope 권한으로 실행하고, 친 줄과 바꾼 요청을 감사 기록에 남깁니다.
- **채널과 수정안**: 알림을 채널로 받고, 챗봇이 기록을 읽어 원인을 설명하고, 고칠 YAML 을 PR 로 올립니다.

에이전트는 클러스터에서 읽기(get, list, watch)만 합니다. 권한을 받은 사람이 화면에서 로그를 보거나 재시작·YAML 수정·터미널을 쓰면, 그 요청은 로그인한 사람의 쿠버네티스 신원으로 API 서버에 가므로 KubeScope 권한과 RBAC 을 둘 다 통과해야 합니다.

## 빠르게 써 보기

노트북의 [kind](https://kind.sigs.k8s.io/) 클러스터에 띄워 보는 방법입니다. 5분쯤 걸리고, docker, kind, kubectl, Helm 3.8 이상이 필요합니다. 실제 클러스터에 설치할 때는 아래 [설치하기](#설치하기)를 봅니다.

```sh
kind create cluster --name kubescope

# 들어오는 길(Traefik). 시험용이라 포트를 열지 않고 port-forward 로 씁니다.
helm install traefik traefik --repo https://traefik.github.io/charts \
  -n traefik --create-namespace --set service.spec.type=ClusterIP --wait

# KubeScope. TLS 없이 http://localhost 로 여는 것은 시험할 때만 됩니다.
helm install kubescope oci://ghcr.io/world-to-code/kube-scope/charts/kubescope --version 0.3.0 \
  -n kubescope --create-namespace --wait --timeout 10m \
  --set publicUrl=http://localhost:8080 \
  --set ingress.className=traefik --set ingress.tlsSecret=

kubectl -n traefik port-forward svc/traefik 8080:80 &
kubectl -n kubescope exec deploy/backend -- /app root-link   # 나온 링크를 브라우저로 엽니다
```

링크에서 아이디와 비밀번호를 정하면 최고 관리자로 들어갑니다. 다 봤으면 `kind delete cluster --name kubescope` 로 지웁니다.

클러스터 없이 화면만 보고 싶다면 [데모](https://world-to-code.github.io/kube-scope/demo/)를 엽니다.

## 설치하기

쿠버네티스 1.30 이상, 기본 StorageClass, 인그레스 컨트롤러나 Gateway API, 그리고 TLS 인증서가 필요합니다.

```sh
helm install kubescope oci://ghcr.io/world-to-code/kube-scope/charts/kubescope --version 0.3.0 \
  -n kubescope --create-namespace --set publicUrl=https://kubescope.example.com
```

- [Helm 으로 설치하기](https://world-to-code.github.io/kube-scope/start/install/): 값 고르기, Gateway API, Cilium
- [kustomize 로 설치하기](https://world-to-code.github.io/kube-scope/start/kustomize/), [Helm 없이 install.yaml 로](https://world-to-code.github.io/kube-scope/start/install-yaml/)
- [설치한 뒤](https://world-to-code.github.io/kube-scope/start/after-install/): 최고 관리자로 처음 로그인, 전체 종류 화면의 읽기 권한
- [업그레이드와 삭제](https://world-to-code.github.io/kube-scope/operate/upgrade/), [문제가 생기면](https://world-to-code.github.io/kube-scope/operate/troubleshooting/)

## 문서

| 묶음 | 내용 |
|---|---|
| [사용 안내](https://world-to-code.github.io/kube-scope/guide/features/) | 할 수 있는 일, 화면, 동작 구조, 선택 연동, 수집 대상, 여러 클러스터, 저장소 연결, MCP, 채널 |
| [운영](https://world-to-code.github.io/kube-scope/operate/resources/) | 만들어지는 것, 부품별 권한, 사용자와 권한 나눠 주기, 설정, 업그레이드, 알고 써야 할 것 |
| [설계](https://world-to-code.github.io/kube-scope/design/overview/) | 권한 구조, 수집과 기록, 장애 판정, 재연과 보안 사건, 배포 방식, 겪은 문제 |
| [참고](https://world-to-code.github.io/kube-scope/reference/api/) | HTTP API, 개발, 릴리스 |

문서의 원본은 이 저장소의 `site/` 에 있습니다 (API 와 릴리스 절차는 `docs/`). 고칠 곳이 보이면 문서 페이지 아래의 "페이지 편집" 으로 PR 을 올릴 수 있습니다.

## 개발

```sh
cd web && pnpm install && pnpm dev:mock   # 클러스터 없이 가짜 데이터로 화면 띄우기 (http://127.0.0.1:5173)
go test ./...                              # PostgreSQL 시험은 KUBESCOPE_TEST_DSN 이 있을 때만
cd site && pnpm install && pnpm dev        # 문서 사이트 (Node 22.23.4 이상)
```

저장소 구조, 실제 백엔드에 붙이기, 시험과 검사는 [개발](https://world-to-code.github.io/kube-scope/reference/development/)에, 릴리스 절차는 [`docs/releasing.md`](docs/releasing.md) 에 있습니다.
