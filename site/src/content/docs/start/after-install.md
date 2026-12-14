---
title: "설치한 뒤"
description: "첫 로그인과 전체 종류 화면의 읽기 권한"
sidebar:
  order: 5
---

Helm, kustomize, install.yaml 가운데 어느 것으로 설치했든 다음 순서는 같습니다.

## 최고 관리자로 처음 로그인하기

```sh
kubectl -n kubescope exec deploy/backend -- /app root-link
```

한 시간 안에 한 번 쓸 수 있는 링크가 나옵니다. 링크를 열어 아이디와 비밀번호를 정하면 최고 관리자로 들어갑니다. 비밀번호를 잊었을 때도 같은 명령을 씁니다. 이때 예전 비밀번호와 세션은 모두 끊깁니다.

최고 관리자는 모든 네임스페이스에서 모든 것을 할 수 있습니다. 따로 권한을 줄 필요가 없고, `binder` 가 최고 관리자의 쿠버네티스 신원에 역할을 알아서 연결합니다.

예외는 Secret 하나입니다. 최고 관리자도 Secret 목록과 값을 보려면 권한을 받아야 합니다. **권한 → 사용자** 에서 자기에게 줄 수 있고, 주고 거둔 일은 감사 기록에 남습니다. 권한을 받아도 [보호하는 네임스페이스](/kube-scope/operate/permissions/#보호하는-네임스페이스) 다섯 곳(`kube-system`, `kube-public`, `kube-node-lease`, `kubescope`, `kubescope-users`)의 Secret 은 볼 수 없습니다.

## 전체 종류 화면의 읽기 권한 만들기

건너뛰어도 되는 단계입니다. 건너뛰면 "전체 종류" 화면의 CRD 들이 "권한 없음" 으로 나올 뿐, 다른 화면은 그대로 씁니다.

"전체 종류" 화면은 클러스터에 설치된 CRD 까지 이름과 상태를 보여 줍니다. 어떤 CRD 가 있는지는 클러스터마다 다르므로, 읽기 역할은 설치한 뒤에 그 클러스터를 보고 만듭니다. 역할에 들어가는 동작은 `list` 하나이고, Secret, RBAC, Event, Lease 는 넣지 않습니다.

```sh
# 설치된 agent 와 같은 이미지로 역할을 만듭니다
IMAGE=$(kubectl -n kubescope get deploy agent -o jsonpath='{.spec.template.spec.containers[0].image}')
docker run --rm -v ~/.kube:/kube:ro -e KUBECONFIG=/kube/config "$IMAGE" rbac > catalog-role.yaml
# Go 가 있다면 저장소에서: go run ./cmd/agent rbac > catalog-role.yaml

less catalog-role.yaml          # 내용을 읽어 본 뒤
kubectl apply -f catalog-role.yaml
```

- 이 역할을 agent 에 잇는 바인딩(`kubescope-agent-catalog`)은 설치할 때 이미 만들어졌습니다.
- agent 의 `KUBESCOPE_CATALOG_EXCLUDE` 로 뺀 종류가 있다면 `rbac --exclude 그룹,그룹/리소스` 로 같게 맞춥니다.
- 나중에 CRD 를 새로 설치했다면 같은 명령으로 다시 만들어 적용합니다.
