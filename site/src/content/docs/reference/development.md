---
title: "개발"
description: "저장소 구조, 로컬 실행, 시험"
sidebar:
  order: 2
---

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

**릴리스.** main 의 커밋에 `v0.3.0` 같은 태그를 찍으면 릴리스 워크플로가 이미지 버전 태그·서명·SBOM, 같은 버전의 차트 게시, `install.yaml`, GitHub Release 를 만듭니다. main 에서는 차트를 게시하지 않습니다. 절차와 서명 확인은 [릴리스 내기](/kube-scope/reference/releasing/)에 있습니다.

이미지는 부품 넷이 `Dockerfile` 하나를 `--build-arg CMD=agent|backend|live|binder` 로 나눠 쓰고, 화면은 `web/Dockerfile` 입니다.

API 는 `docs/api.md`, 권한 설계는 `deploy/kubescope-live/README.md` 와 `deploy/kubescope-access/README.md` 에 있습니다. 맨 위의 `SPEC.md`, `BACKEND.md`, `AGENT.md` 는 처음의 설계 문서라 지금 구현과 다른 곳이 있습니다. 지금의 동작은 이 사이트를 기준으로 봅니다.
