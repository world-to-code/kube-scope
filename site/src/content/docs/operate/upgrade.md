---
title: "업그레이드와 삭제"
description: "Helm·kustomize 업그레이드와 삭제"
sidebar:
  order: 5
---

## Helm 으로 업그레이드

새 버전에서 기본값이 무엇이 바뀌었는지 확인하고 올립니다. 비밀값은 그대로 남습니다.

```sh
CHART=oci://ghcr.io/world-to-code/kube-scope/charts/kubescope
helm show values $CHART --version <새 버전> | diff values-default.yaml - | less   # 기본값에서 바뀐 것
helm upgrade kubescope $CHART --version <새 버전> -n kubescope -f values.yaml
```

## kustomize 로 업그레이드

저장소를 새로 받고 `deploy/cluster` 와 `deploy/install` 을 다시 적용합니다. 새 부품이 새 역할을 쓸 수 있으므로 `deploy/cluster` 를 **먼저** 적용합니다. DB 표는 backend 가 시작하면서 맞춥니다.

```sh
kubectl apply --server-side -k deploy/cluster
kubectl apply -k deploy/install
```

## 삭제

Helm 으로 설치했다면:

```sh
helm uninstall kubescope -n kubescope
kubectl delete rolebindings -A -l app.kubernetes.io/managed-by=kubescope-access   # binder 가 만든 사용자 바인딩
kubectl delete clusterrole kubescope-agent-catalog                                # 전체 종류 화면의 역할을 만들었다면
```

비밀값 다섯 개는 다시 설치할 때를 위해 남습니다. 완전히 지우려면 네임스페이스 `kubescope` 를 지웁니다.

kustomize 로 설치했다면:

```sh
kubectl delete -k deploy/install
kubectl delete rolebindings -A -l app.kubernetes.io/managed-by=kubescope-access   # binder 가 만든 사용자 바인딩
kubectl delete -k deploy/cluster
kubectl delete clusterrole kubescope-agent-catalog                                # 전체 종류 화면의 역할을 만들었다면
```

PostgreSQL 의 PVC `kubescope/data-postgres-0` 은 StatefulSet 을 지워도 남고, 네임스페이스를 지울 때 함께 지워집니다 (kustomize 는 `deploy/cluster` 삭제). 기록이 모두 사라지고 **되돌릴 수 없으니** 필요하면 먼저 백업합니다.
