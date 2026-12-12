---
title: "업그레이드와 삭제"
description: "Helm·kustomize 업그레이드와 삭제"
sidebar:
  order: 5
---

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
