---
title: "설치한 뒤"
description: "전체 종류 화면의 읽기 권한, 첫 로그인"
sidebar:
  order: 5
---

## 4. 전체 종류 화면의 읽기 권한 만들기 (선택)

"전체 종류" 화면은 클러스터에 설치된 CRD까지 이름과 상태를 보여 줍니다. 무엇이 설치돼 있는지는 클러스터마다 달라서, 역할을 클러스터를 보고 만듭니다. 동작은 `list` 하나뿐이고 Secret, RBAC, Event, Lease는 넣지 않습니다.

```sh
docker run --rm -v ~/.kube:/kube:ro -e KUBECONFIG=/kube/config \
  $(kubectl -n kubescope get deploy agent -o jsonpath='{.spec.template.spec.containers[0].image}') rbac > catalog-role.yaml   # 설치된 agent 와 같은 이미지
# Go가 있다면: go run ./cmd/agent rbac > catalog-role.yaml
less catalog-role.yaml        # 읽어 보고
kubectl apply -f catalog-role.yaml
```

agent 의 `KUBESCOPE_CATALOG_EXCLUDE` 로 뺀 종류가 있다면 `rbac --exclude 그룹,그룹/리소스` 로 같게 맞춥니다. 바인딩은 1단계에서 이미 만들어졌습니다. 이 단계를 건너뛰면 그 종류들이 화면에 "권한 없음" 으로 나올 뿐 다른 것은 그대로 됩니다. 나중에 CRD를 새로 설치하면 다시 만들어 적용하세요.

## 5. 최고 관리자로 처음 로그인하기

```sh
kubectl -n kubescope exec deploy/backend -- /app root-link
```

한 시간 동안 한 번 쓸 수 있는 링크가 나옵니다. 열어서 아이디와 비밀번호를 정하면 최고 관리자로 들어갑니다. 비밀번호를 잊었을 때도 같은 명령을 쓰면 됩니다. 이때 예전 비밀번호와 세션은 없어집니다.

최고 관리자는 모든 네임스페이스에서 모든 것을 할 수 있습니다. 따로 권한을 줄 필요가 없고, `binder` 가 최고 관리자의 신원에 역할을 자동으로 연결합니다.

**Secret 만은 예외입니다.** 최고 관리자도 Secret 목록·값 권한을 받아야 봅니다 (**권한 → 사용자** 에서 자기에게 줄 수 있고, 주고 거둔 일이 감사 기록에 남습니다). 받아도 아래 보호하는 다섯 네임스페이스의 Secret 은 볼 수 없습니다.
