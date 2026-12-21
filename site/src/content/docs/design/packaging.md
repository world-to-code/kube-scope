---
title: "배포 방식"
description: "설치의 원본은 kustomize 묶음 하나이고, Helm 차트는 거기서 만들어진다. `deploy/`·`charts/` 가 바뀔 때마다 CI 가 둘이 같은지, 차트가 일회용 클러스터에 실제로 깔리는지, 공개한 차트 버전이 내용과 맞는지를 확인한다."
sidebar:
  order: 9
---

> 설치의 원본은 kustomize 묶음 하나이고, Helm 차트는 거기서 만들어진다. `deploy/`·`charts/` 가 바뀔 때마다 CI 가 둘이 같은지, 차트가 일회용 클러스터에 실제로 깔리는지, 공개한 차트 버전이 내용과 맞는지를 확인한다.
> 경로: `deploy/` (kustomize 원본), `hack/genchart` (차트 생성기), `charts/kubescope`, `charts/kubescope-agent`, `.github/workflows/`

설치 명령은 [빠르게 써 보기](/kube-scope/start/quickstart/)와 [설치하기](/kube-scope/start/install/)에 있습니다.

## 풀려는 문제

설치 방법을 Helm 과 kustomize 둘로 내면 흔히 한쪽만 고쳐져 결과가 어긋납니다. 권한과 admission 정책이 핵심인 도구라, 두 설치의 결과가 한 줄이라도 다르면 보안 경계가 달라집니다. 또 공개 차트는 한 번 올린 버전을 바꿀 수 없어서, 차트를 고치고 버전을 그대로 두면 사용자는 옛 차트를 받습니다.

## 동작

```mermaid
flowchart LR
  D[deploy/<br/>base · cluster · install · components] -->|go run ./hack/genchart| C[charts/kubescope<br/>templates/zz-*.yaml<br/>zz-image-tags.yaml]
  H[손으로 쓰는 것<br/>values · 들어오는 길 · 비밀값 생성 · 값 확인<br/>채널 hooks · 다른 클러스터 수집 · extraObjects] --> C
  C --> CI{deploy CI}
  CI -->|genchart -check| S1[deploy/ 와 같은지]
  CI -->|게시본과 비교| S2[바꿨으면 version 도 올렸는지]
  CI -->|kind| S3[설치 · Ready · 빠른 시작 · 업그레이드 · 두 번째 클러스터]
  S3 -->|main| P[OCI 게시<br/>ghcr.io/.../charts]
```

**kustomize 가 원본.** `deploy/base` 는 부품, `deploy/cluster` 는 클러스터 범위의 권한과 정책, `deploy/install` 은 설치용 덧씌우기, `deploy/components` 는 골라 켜는 것(Cilium 네트워크 정책, External Secrets, Prometheus, Loki, Hubble, GitHub, MCP 클라이언트)입니다.

**Helm 은 생성.** `hack/genchart` 가 kustomize 결과를 차트 템플릿(`templates/zz-*.yaml`)으로 바꾸고, components 가운데 네트워크 정책(portable·cilium), Prometheus·Loki·Hubble 읽기, ServiceMonitor, MCP 클라이언트, GitHub 나가는 길은 값으로 켜는 조건 블록이 됩니다. External Secrets 컴포넌트는 차트에 없고, 차트는 비밀값을 직접 만들거나(`secrets.generate`) 이미 있는 것을 씁니다. 손으로 쓰는 것은 values, 인그레스·HTTPRoute(`expose.yaml`), 비밀값 생성(`secrets.yaml`, 있으면 그대로 두고 `helm uninstall` 해도 남김), 값 확인(`checks.yaml`), 채널의 받는 길(`hooks.yaml`), 다른 클러스터의 수집 길(`ingest.yaml`), 그대로 더하는 매니페스트(`extra-objects.yaml`)입니다. 다른 클러스터용 `charts/kubescope-agent` 도 같은 권한과 Deployment 에서 만들어집니다.

**차트에 이미지 태그가 담깁니다.** `zz-image-tags.yaml` 이 그때의 부품별 이미지 태그를 담아, 차트 버전을 고정하면 같은 이미지가 깔립니다.

## CI

| 워크플로 | 확인하는 것 |
|---|---|
| `go` | `go vet`, `go test -race` (PostgreSQL 시험 포함), 부품 이미지 넷 빌드와 게시 |
| `web` | lint, 시험, 빌드, web 이미지 |
| `deploy` · kustomize | 설치 묶음이 만들어지는지, 설치 묶음에 특정 환경의 값(도메인, 특정 CNI·오퍼레이터 리소스)이 섞이지 않았는지 |
| `deploy` · chart | 차트가 `deploy/` 에서 만든 것과 같은지, `helm lint`, 값 조합마다 렌더링, 잘못된 값(다른 네임스페이스, 경로가 붙은 주소, 모르는 CNI, 대문자 클러스터 이름) 거절, 기본값에 특정 환경의 값이 없는지 |
| `deploy` · helm-install | 일회용 kind 클러스터에 설치해 모든 Job 완료·Deployment Ready, 처음 로그인 링크, 빠른 시작과 같은 값으로 설치해 `/` 는 web, `/api` 는 backend 가 받는지 (인그레스는 Traefik), 업그레이드 뒤 비밀값 유지, 두 번째 kind 클러스터의 agent 가 키로 들어오고 키를 지우면 끊기는지 |
| `rollout` | `go` 와 `web` 이 모두 성공하면 바뀐 구성 요소의 이미지 태그를 올려 main 에 커밋 |

## 병합에서 배포까지

```mermaid
flowchart LR
  m["PR 병합"] --> g["go: 시험, 이미지"]
  m --> w["web: 시험, 이미지"]
  g --> r{"둘 다 성공"}
  w --> r
  r -- 예 --> c["rollout: 태그 커밋"]
  r -- 아니오 --> x["배포하지 않음"]
  c --> a["Argo CD 등이<br/>main 의 차트를 반영"]
```

- `hack/rollout.sh` 가 구성 요소마다 지금 태그의 커밋과 새 커밋을 견줘, 코드가 바뀐 것만 올립니다. Go 구성 요소는 `go list -deps` 로 실제로 쓰는 패키지만 봅니다.
- main 의 차트를 보는 GitOps 도구가 있으면 병합만으로 배포됩니다. 버전을 고정해 설치한 곳에는 영향이 없습니다.
- 되돌릴 때는 문제가 된 PR 을 되돌리는 PR 을 병합합니다. 태그 커밋만 되돌리면 다음 병합 때 다시 새 버전으로 올라갑니다.
- 차트의 `version` 은 릴리스 때만 바뀝니다. 규칙은 [릴리스 내기](/kube-scope/reference/releasing/)에 있습니다.

## 기술 선택

| 선택 | 이유 |
|---|---|
| 원본 하나에서 생성 | 두 설치 방법이 어긋날 수 없게 합니다. 사람이 고치는 곳을 한 곳으로 줄입니다 |
| 릴리스 네임스페이스 고정(`kubescope`) | 권한과 정책이 이 이름을 씁니다. 다른 이름이면 설치가 거절됩니다 |
| OCI 레지스트리 | 별도 차트 저장소 없이 이미지와 같은 곳에 둡니다 |
| CI 에서 kind 설치 | 렌더링만으로는 Job 순서, DB 계정 생성, 첫 로그인 같은 실제 설치 문제를 못 잡습니다 |
