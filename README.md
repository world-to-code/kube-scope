# KubeScope

KubeScope는 쿠버네티스 클러스터에서 **무슨 일이 언제 일어났는지** 시간 순서대로 보여 주는 도구입니다. 배포가 어떻게 진행됐는지, 어느 Pod가 왜 재시작했는지, 경고가 언제부터 쌓였는지를 한 화면에서 되짚어 볼 수 있습니다. 권한을 받은 사람은 화면에서 바로 로그를 보고, 재시작하고, YAML을 고치고, 터미널에 접속할 수도 있습니다. 이 모든 동작은 로그인한 사람의 쿠버네티스 신원으로 요청하므로 KubeScope 권한과 RBAC 을 둘 다 통과해야 합니다.

**📖 문서: <https://world-to-code.github.io/kube-scope/>** · **▶ 데모 (설치 없이 브라우저에서): <https://world-to-code.github.io/kube-scope/demo/>**

![개요 화면: 지금 문제가 있는 워크로드, 문제 앞의 ConfigMap 변경, 격리된 파드 알림](site/src/assets/screens/overview.png)

## 빠르게 써 보기

노트북의 [kind](https://kind.sigs.k8s.io/) 클러스터에서 5분 안에 띄워 보는 방법입니다. docker, kind, kubectl, Helm 3.8 이상이 필요합니다. CI(`.github/workflows/deploy.yml` 의 `helm-install`)가 `deploy/`·`charts/` 가 바뀔 때마다 같은 값으로 차트를 설치해 화면(`/`)과 API(`/api`) 경로를 확인합니다. 실제 클러스터에 설치할 때는 아래 [설치하기](#설치하기)를 봅니다.

```sh
kind create cluster --name kubescope

# 들어오는 길 (Traefik). 시험이라 포트를 열지 않고 port-forward 로 씁니다.
helm install traefik traefik --repo https://traefik.github.io/charts \
  -n traefik --create-namespace --set service.spec.type=ClusterIP --wait

# KubeScope. 시험할 때만 http://localhost 로 엽니다 (TLS 없음).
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

쿠버네티스 1.30 이상, 기본 StorageClass, 인그레스 컨트롤러나 Gateway API 와 TLS 인증서가 필요합니다.

```sh
helm install kubescope oci://ghcr.io/world-to-code/kube-scope/charts/kubescope --version 0.3.0 \
  -n kubescope --create-namespace --set publicUrl=https://kubescope.example.com
```

- [Helm 으로 설치하기](https://world-to-code.github.io/kube-scope/start/install/): 값 고르기, Gateway API, Cilium
- [kustomize 로 설치하기](https://world-to-code.github.io/kube-scope/start/kustomize/), [Helm 없이 install.yaml 로](https://world-to-code.github.io/kube-scope/start/install-yaml/)
- [설치한 뒤](https://world-to-code.github.io/kube-scope/start/after-install/): 전체 종류 화면의 읽기 권한, 최고 관리자로 처음 로그인
- [업그레이드와 삭제](https://world-to-code.github.io/kube-scope/operate/upgrade/), [문제가 생기면](https://world-to-code.github.io/kube-scope/operate/troubleshooting/)

## 문서

| 묶음 | 내용 |
|---|---|
| [사용 안내](https://world-to-code.github.io/kube-scope/guide/features/) | 할 수 있는 일, 화면, 동작 구조, 선택 연동, 수집 대상, 여러 클러스터, 저장소 연결, MCP, 채널 |
| [운영](https://world-to-code.github.io/kube-scope/operate/resources/) | 만들어지는 것, 부품별 권한, 사용자와 권한 나눠 주기, 설정, 업그레이드, 알고 써야 할 것 |
| [설계](https://world-to-code.github.io/kube-scope/design/overview/) | 권한 구조, 수집과 기록, 장애 판정, 재연과 보안 사건, 배포 방식, 겪은 문제 |
| [참고](https://world-to-code.github.io/kube-scope/reference/api/) | HTTP API, 개발, 릴리스 |

문서의 원본은 이 저장소의 `site/` 에 있습니다 (API 와 릴리스 절차는 `docs/`). 고칠 곳이 보이면 문서 쪽 아래의 "페이지 편집" 으로 PR 을 올릴 수 있습니다.

## 개발

```sh
cd web && pnpm install && pnpm dev:mock   # 클러스터 없이 가짜 데이터로 화면 띄우기 (http://127.0.0.1:5173)
go test ./...                              # PostgreSQL 시험은 KUBESCOPE_TEST_DSN 이 있을 때만
cd site && pnpm install && pnpm dev        # 문서 사이트 (Node 22.23.4 이상)
```

저장소 구조, 실제 백엔드에 붙이기, 시험과 검사는 [개발](https://world-to-code.github.io/kube-scope/reference/development/)에, 릴리스 절차는 [`docs/releasing.md`](docs/releasing.md) 에 있습니다.
