---
title: "수집 대상 고르기"
description: "agent 가 모으는 종류와 범위"
sidebar:
  order: 5
---

무엇을 지켜볼지는 관리자가 `agent` 의 환경 변수로 정합니다. agent 가 보내지 않은 것은 backend 에도 화면에도 없습니다. 수집은 자세히 수집하는 종류, 전체 종류 화면, 사용량의 세 갈래입니다.

```mermaid
flowchart LR
  API[(API 서버)] --> AG[agent]
  AG -->|"자세히 수집<br/>상태·이력·관계"| H[시점 이동, 그래프, 재연, 장애]
  AG -->|"전체 종류<br/>10분마다 이름·상태 열"| C[전체 종류 화면]
  MS[(metrics-server)] --> AG
  AG -->|사용량| U[사용량 차트]
  AG -.->|보내기 전에 버림| X["ConfigMap 값, env 값,<br/>command·args"]
  S[(Secret)] -.-x|읽지 않음| AG
```

## 자세히 수집하는 종류

상태와 설정 일부, 변경 이력, 관계까지 남기는 종류입니다. 시점 이동, 그래프, 재연, 장애가 이 기록으로 만들어집니다.

- 늘 보는 기본 종류: Deployment, ReplicaSet, StatefulSet, DaemonSet, Pod, Job, CronJob, Service, Endpoints, EndpointSlice, Ingress, ConfigMap(키 이름만), PersistentVolumeClaim, PersistentVolume, Node, 그리고 Event.
- `KUBESCOPE_EXTRA_RESOURCES` 로 켜는 종류: HPA, PodDisruptionBudget, ResourceQuota, LimitRange, Namespace, ServiceAccount, 각종 클래스(Priority, Storage, Ingress, Gateway), VolumeAttachment, Gateway API(Gateway, HTTPRoute, GRPCRoute), NetworkPolicy, RBAC 4종, 그리고 오퍼레이터의 것(Argo CD Application, Argo Workflows, CloudNativePG Cluster, KServe InferenceService, cert-manager Certificate, Cilium 정책, Kyverno 정책(ValidatingPolicy·ImageValidatingPolicy 와 네임스페이스판, 옛 ClusterPolicy·Policy)과 PolicyReport). 기본 배포는 `all` 이라 모두 켜져 있고, 클러스터에 없는 CRD 나 읽을 권한이 없는 종류는 시작할 때 건너뛰고 로그에 남깁니다. 일부만 보려면 `<복수형>.<그룹>` 을 쉼표로 적습니다 (예: `horizontalpodautoscalers.autoscaling,namespaces,networkpolicies.networking.k8s.io`). 쓸 수 있는 이름은 `internal/agent/informer/gvr.go` 의 `OptionalGVRs` 에 있습니다.
- `KUBESCOPE_EXCLUDE_RESOURCES` 는 기본 종류에서 뺄 것(복수형 이름)이고, `KUBESCOPE_EXCLUDE_NAMESPACES` 는 통째로 지켜보지 않을 네임스페이스입니다. 뺀 네임스페이스의 Role 과 RoleBinding 도 보안 화면에 나오지 않습니다. Node 나 PersistentVolume 같은 클러스터 범위 리소스는 네임스페이스 제외와 상관없이 봅니다.

## 전체 종류 화면

위에 없는 종류(설치한 CRD 전부)는 이름, 네임스페이스, 만든 시각과 상태 열만 10분마다 읽어 옵니다. 이력은 남기지 않습니다. `KUBESCOPE_CATALOG=false` 로 끄고, `KUBESCOPE_CATALOG_EXCLUDE` 로 `그룹` 이나 `그룹/리소스` 단위로 뺍니다. Secret, RBAC, Event, Lease 는 설정과 상관없이 이 목록에 넣지 않습니다. agent 가 읽을 수 있는 종류는 [설치한 뒤](/kube-scope/start/after-install/#전체-종류-화면의-읽기-권한-만들기) 만든 ClusterRole 이 정하므로, 그 파일에서 줄을 지워도 범위가 좁아집니다.

## 사용량

`KUBESCOPE_NODE_METRICS`, `KUBESCOPE_POD_METRICS` 가 metrics-server 에서 노드와 Pod 의 CPU·메모리를 읽습니다. metrics-server 가 없으면 끕니다. 기본 ClusterRole `kubescope-agent` 에 `metrics.k8s.io` 읽기 규칙이 들어 있습니다.

## 어떤 설정으로도 모으지 않는 것

**Secret** 은 agent 의 ClusterRole 에 없고 기본 설정(`KUBESCOPE_EXCLUDE_RESOURCES=secrets`)에서도 빠져 있습니다. ConfigMap 의 값, 컨테이너의 env 값·command·args, 어노테이션의 last-applied 사본, ServiceAccount 에 적힌 Secret 이름, StorageClass 의 parameters 는 agent 가 보내기 전에 버립니다. 값이 필요할 때는 `live` 가 그 사람의 권한으로 그때 읽습니다.

## 설정 바꾸기

kustomize 로 설치했다면 `deploy/install/kustomization.yaml` 에 덧씌우기를 더합니다.

```yaml
patches:
  - patch: |
      apiVersion: apps/v1
      kind: Deployment
      metadata: { name: agent, namespace: kubescope }
      spec:
        template:
          spec:
            containers:
              - name: agent
                env:
                  - { name: KUBESCOPE_EXCLUDE_NAMESPACES, value: "kube-public,kube-node-lease,sandbox" }
                  - { name: KUBESCOPE_EXTRA_RESOURCES, value: "horizontalpodautoscalers.autoscaling,namespaces" }
```

Helm 이라면 `extraEnv.agent` 에 같은 이름과 값을 넣습니다 (다른 클러스터의 agent 는 `charts/kubescope-agent` 의 `extraEnv.agent`). 환경 변수의 기본값은 [설정](/kube-scope/operate/configuration/)에 있습니다. 수집 범위를 넓히면 agent 의 ClusterRole(`deploy/kubescope-agent/rbac.yaml`)에도 그 종류의 get, list, watch 가 있어야 합니다. 기본 역할에는 위의 종류가 모두 들어 있습니다.
