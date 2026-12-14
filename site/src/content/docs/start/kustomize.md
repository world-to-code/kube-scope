---
title: "설치하기 (kustomize)"
description: "Helm 없이 kustomize 로 설치하기"
sidebar:
  order: 3
---

Helm 없이 kustomize 로 설치하는 순서입니다. 1단계는 클러스터 관리자가 하고, 2~3단계는 `kubescope` 네임스페이스만 다룰 수 있는 앱 설치자가 해도 됩니다.

## 1. 클러스터 범위의 것 적용하기 (클러스터 관리자)

```sh
git clone https://github.com/world-to-code/kube-scope.git && cd kube-scope
kubectl apply --server-side -k deploy/cluster
```

네임스페이스 두 개(`kubescope`, `kubescope-users`), 부품들의 ClusterRole 과 바인딩, 사용자에게 줄 역할, admission 정책 세 개가 만들어집니다. 무엇이 왜 들어가는지는 [부품별 권한](/kube-scope/operate/permissions/)에 있습니다. 적용하기 전에 `kubectl kustomize deploy/cluster` 로 내용을 먼저 읽어 보기를 권합니다.

## 2. 비밀값 만들기

DB 비밀번호 네 개와 agent 가 backend 에 보내는 키 하나입니다. 영문과 숫자만 씁니다 (DB 연결 문자열에 그대로 들어갑니다).

```sh
for s in kubescope-postgres kubescope-app-db kubescope-live-db kubescope-binder-db; do
  kubectl -n kubescope create secret generic "$s" --from-literal=password="$(openssl rand -hex 20)"
done
kubectl -n kubescope create secret generic kubescope-ingest --from-literal=api-key="$(openssl rand -hex 32)"
```

External Secrets Operator 가 있다면 이 단계 대신 `deploy/install/kustomization.yaml` 에서 `../components/external-secrets` 를 켭니다. 값을 클러스터 안에서 만들기 때문에 사람도 저장소도 값을 모르게 됩니다.

## 3. 주소 정하고 설치하기

`deploy/install/kustomization.yaml` 에서 `PUBLIC_URL` 을 브라우저로 열 주소로 바꿉니다. 이 값 하나가 backend 와 live 의 설정, 인그레스의 호스트 이름에 모두 들어갑니다.

```yaml
configMapGenerator:
  - name: kubescope-install
    literals:
      - PUBLIC_URL=https://kubescope.example.com   # ← 이것만 바꿉니다
```

인그레스를 쓴다면 `deploy/install/ingress.yaml` 의 TLS Secret 이름과 `ingressClassName` 을 확인하세요. Gateway API 를 쓴다면 `kustomization.yaml` 에서 `ingress.yaml` 대신 `gateway.yaml` 을 켜고 `parentRefs` 를 고칩니다.

```sh
kubectl apply -k deploy/install
kubectl -n kubescope get pods -w
```

처음에는 `app-db-role-*`, `live-db-role-*`, `binder-db-role-*` Job 이 몇 번 실패할 수 있습니다. backend 가 표를 만들 때까지 다시 시도하는 것이라 정상입니다. 모든 Deployment 가 Ready 가 되고 Job 이 `Completed` 가 되면 끝입니다.

### 네트워크 정책

기본으로 켜진 `components/portable-network` 는 API 서버(443, 6443)로 나가는 길과 8080 으로 들어오는 길을 엽니다. 어느 CNI 에서나 쓰도록 포트로만 좁혔으니, 인그레스 컨트롤러의 네임스페이스를 안다면 `from` 을 더 좁힙니다. Cilium 이라면 대신 `components/cilium` 을 켭니다. 예약 신원(`kube-apiserver`, `ingress`)으로 더 좁게 열립니다.

다음은 [설치한 뒤](/kube-scope/start/after-install/)입니다.
