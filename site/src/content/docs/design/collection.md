---
title: "수집과 기록"
description: "agent 가 클러스터의 변화만 골라 보내고, backend 가 이를 쌓아 '어느 시점이든 그때의 모습' 을 다시 그리게 하는 부분."
sidebar:
  order: 3
---

> agent 가 클러스터의 변화만 골라 보내고, backend 가 이를 쌓아 "어느 시점이든 그때의 모습" 을 다시 그리게 하는 부분.
> 코드: `internal/agent` (informer, normalizer, buffer, transport), `internal/backend/ingest`, `internal/backend/store`

수집 대상을 고르는 환경 변수는 [수집 대상 고르기](/kube-scope/guide/collection/)에 있습니다.

## 풀려는 문제

API 서버는 지금 상태만 줍니다. 지난 Pod 의 상태, 지워진 ReplicaSet, 1시간이 지난 Event 는 남지 않습니다. 반대로 모든 객체를 통째로 저장하면 양이 많고, ConfigMap 값이나 env 처럼 비밀이 섞인 것까지 DB 에 쌓입니다.

## 동작

```mermaid
flowchart LR
  I[informer<br/>watch] --> N[정규화<br/>필요한 칸만, 비밀 버리기]
  N --> BF[버퍼<br/>모아서 배치]
  BF -->|gRPC, Bearer 키| IG[backend ingest]
  IG -->|ack| BF
  IG --> O[(관측<br/>상태가 바뀐 줄)]
  IG --> E[(Event)]
  IG --> R[(관계<br/>소유·노드·Service·볼륨)]
```

**바뀐 것만 보냅니다.** agent 는 informer 로 리소스를 지켜보다가, 상태·준비·재시작 수·설정 일부처럼 화면이 쓰는 칸이 바뀐 때만 관측 한 줄을 만듭니다. 배치마다 backend 의 ack 를 받고, 끊기면 버퍼에 쌓아 두었다가 다시 보냅니다. 연결돼 ack 를 받아야 Ready 가 됩니다.

**보내기 전에 버립니다.** ConfigMap 은 키 이름만, 컨테이너의 env 값·command·args, 어노테이션의 last-applied 사본, ServiceAccount 의 Secret 이름, StorageClass 의 parameters 는 agent 에서 버립니다. 값이 필요하면 live 가 그 사람의 권한으로 그때 읽습니다 ([권한 구조](/kube-scope/design/access-model/)).

**누가 바꿨는지 남깁니다.** 관측마다 managedFields 의 최근 manager(최대 5개)를 함께 남깁니다. 값은 읽지 않고 이름만이라, "kubectl edit 로 직접 고친 변경" 을 배포와 구분할 수 있습니다 ([장애 판정과 근거](/kube-scope/design/incidents/)).

**관계를 기록합니다.** 소유 참조(Deployment → ReplicaSet → Pod), Pod 가 도는 노드, Service 가 가리키는 Pod(EndpointSlice), Ingress·HTTPRoute 의 대상, PVC 와 PV 를 관계로 남겨 그래프와 원인 사슬, 워크로드 단위 권한에 씁니다.

## 시간 여행

화면 상단의 시점 막대로 과거를 고르면, backend 는 그 시각 이전의 마지막 관측으로 목록·그래프·상세를 다시 만듭니다. 기본 보존은 7일이고(`RETENTION_DAYS`), 그 안이면 지워진 리소스도 그때의 모습으로 보입니다. 보고 있는 네임스페이스·시점·리소스는 주소에 담겨 링크를 그대로 건네면 같은 화면이 열립니다.

## 사용량

agent 가 metrics-server 에서 노드와 Pod 의 CPU·메모리를 30초마다 읽어 48시간까지 둡니다. 그보다 앞의 사용량과 컨테이너 단위 값, CPU 스로틀링은 Prometheus 를 이으면(`prometheus.url`) 거기서 읽습니다.

## 전체 종류 화면

자세히 수집하는 종류 밖의 것(설치된 CRD 전부)은 이름, 네임스페이스, 만든 시각, 상태 열만 10분마다 읽어 옵니다. 이력은 남기지 않습니다. 어떤 CRD 가 있는지는 클러스터마다 달라서, 읽기 권한은 설치한 뒤 `agent rbac` 명령이 그 클러스터를 보고 만듭니다 (동작은 `list` 하나, Secret·RBAC·Event·Lease 는 넣지 않음).

## 기술 선택

| 선택 | 이유 |
|---|---|
| 관측을 줄 단위로 쌓기 (스냅숏 아님) | 바뀐 것만 저장해 양을 줄이고, 어느 시각이든 "그 이전의 마지막 줄" 로 다시 그립니다 |
| gRPC 배치 + ack | 끊겼다 이어져도 잃지 않고, 같은 길로 다른 클러스터의 agent 도 받습니다 ([여러 클러스터](/kube-scope/design/multicluster/)) |
| agent 는 하나만 | watch 가 겹치지 않게 합니다. 재시작하면 informer 가 처음부터 다시 맞춥니다 |
