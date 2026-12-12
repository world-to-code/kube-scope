---
title: "빠르게 써 보기"
description: "kind 클러스터에서 5분 안에 띄워 봅니다"
sidebar:
  order: 1
---

노트북의 [kind](https://kind.sigs.k8s.io/) 클러스터에서 5분 안에 띄워 보는 방법입니다. docker, kind, kubectl, Helm 3.8 이상이 필요합니다. CI(`.github/workflows/deploy.yml` 의 `helm-install`)가 `deploy/`·`charts/` 가 바뀔 때마다 같은 값으로 차트를 설치해 화면(`/`)과 API(`/api`) 경로를 확인합니다. 실제 클러스터에 설치할 때는 아래 [설치하기](/kube-scope/start/install/)를 따르세요.

```sh
kind create cluster --name kubescope

# 들어오는 길 (Traefik). 시험이라 포트를 열지 않고 port-forward 로 씁니다.
helm install traefik traefik --repo https://traefik.github.io/charts \
  -n traefik --create-namespace --set service.spec.type=ClusterIP --wait

# KubeScope. 시험할 때만 http://localhost 로 엽니다 (TLS 없음).
helm install kubescope oci://ghcr.io/world-to-code/kube-scope/charts/kubescope --version 0.2.1 \
  -n kubescope --create-namespace --wait --timeout 10m \
  --set publicUrl=http://localhost:8080 \
  --set ingress.className=traefik --set ingress.tlsSecret=

kubectl -n traefik port-forward svc/traefik 8080:80 &
kubectl -n kubescope exec deploy/backend -- /app root-link   # 나온 링크를 브라우저로 엽니다
```

링크에서 아이디와 비밀번호를 정하면 최고 관리자로 들어갑니다. 다 봤으면 `kind delete cluster --name kubescope` 로 지웁니다.

클러스터 없이 화면만 보고 싶다면 [개발](/kube-scope/reference/development/)의 "화면만 띄워 보기" 로 가짜 데이터를 띄울 수 있습니다.
