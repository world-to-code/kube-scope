---
title: "여러 클러스터"
description: "다른 클러스터에는 agent 만 깔고, 기록과 화면은 본체 하나에 모으는 구조. 클러스터는 agent 가 하는 말이 아니라 키로 정한다."
sidebar:
  order: 8
---

> 다른 클러스터에는 agent 만 깔고, 기록과 화면은 본체 하나에 모으는 구조. 클러스터는 agent 가 하는 말이 아니라 키로 정한다.
> 차트: `charts/kubescope-agent` · 설정: [여러 클러스터 보기](/kube-scope/guide/multicluster/)

## 풀려는 문제

DB 의 표는 처음부터 `cluster_id` 로 나뉘어 있었지만, backend 는 키 하나만 알고 배치 안의 `cluster_id` 를 그대로 믿었습니다. 키를 가진 agent 는 아무 클러스터인 척할 수 있었습니다.

## 동작

```mermaid
flowchart LR
  subgraph 다른 클러스터
    A2[agent<br/>clusterId=east]
  end
  subgraph 본체 클러스터
    A1[agent] --> BE
    GW[TLS 게이트웨이<br/>GRPCRoute] --> BE[backend :9090]
    BE --> DB[(PostgreSQL<br/>cluster 표: 키의 SHA-256)]
    LV[live·binder<br/>본체 API 서버만]
  end
  A2 -->|gRPC + 키| GW
```

**클러스터는 키로 정합니다.** 최고 관리자가 화면에서 클러스터를 등록하면 키를 한 번만 보여 주고, DB 에는 SHA-256 만 둡니다. backend 는 배치 안의 클러스터 이름을 무시하고 키의 클러스터로 덮어씁니다. 키를 지우면 1분 안에 그 연결을 끊습니다.

**live 와 binder 는 본체 클러스터만.** 지금 값, 로그, YAML, 바꾸기, 터미널, Secret 보기는 본체 클러스터에서만 됩니다. 다른 클러스터의 API 서버 자격 증명을 backend 에 두면 가장 큰 위험을 들이게 되므로 두지 않았습니다.

**다른 클러스터는 최고 관리자만 봅니다.** 지금의 권한(네임스페이스, 종류, 이름)에는 클러스터가 없어서, 그대로 넓히면 `shop` 의 보기 권한이 모든 클러스터의 `shop` 을 엽니다. 또 다른 클러스터에서는 사용자 신원의 RBAC 을 확인할 길이 없어 "KubeScope 권한과 RBAC 을 둘 다 통과" 라는 규칙을 지킬 수 없습니다. 필요해지면 다른 클러스터에도 binder 를 깔아 그곳에서 확인하는 방법을 검토합니다.

## 확인

CI 가 일회용 kind 클러스터 두 개를 띄워, 두 번째 클러스터의 agent 가 등록한 키로 `east` 로 들어오는지, 키를 지우면 끊기는지까지 봅니다 ([배포 방식](/kube-scope/design/packaging/)).

## 알고 쓸 것

- backend 의 gRPC 는 TLS 를 하지 않으므로 TLS 를 끝내는 게이트웨이 뒤에 둡니다.
- Prometheus 는 본체 클러스터의 것이라, 다른 클러스터에는 48시간보다 앞의 사용량이 없습니다.
