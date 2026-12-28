---
title: "만들어지는 것"
description: "설치가 만드는 리소스"
sidebar:
  order: 1
---

설치가 만드는 리소스입니다. Helm 차트도 같은 것을 만듭니다 (`clusterResources: false` 면 클러스터 범위의 것은 빠집니다).

## 클러스터 범위: `deploy/cluster`

클러스터 관리자가 적용합니다.

| 종류 | 이름 | 왜 |
|---|---|---|
| Namespace | `kubescope` | KubeScope 가 도는 곳. Pod Security `baseline` 강제, `restricted` 경고 |
| Namespace | `kubescope-users` | 사용자 신원의 이름만 있는 곳. 여기엔 아무것도 만들지 않습니다 (정책이 막습니다) |
| ClusterRole, ClusterRoleBinding | `kubescope-agent` | agent 의 읽기 권한 |
| ClusterRoleBinding | `kubescope-agent-catalog` | 설치한 뒤 만드는 [전체 종류 화면의 역할](/kube-scope/start/after-install/#전체-종류-화면의-읽기-권한-만들기)을 agent 에 연결 |
| Role, RoleBinding | `kubescope-users/kubescope-live-impersonate` | `live` 가 사용자 신원을 대신하는 권한 |
| ClusterRole | `kubescope-user-*` (16개) | 사용자 신원에 연결할 역할. 보기, 로그, ConfigMap·Secret 읽기, 재시작, 수정, 터미널 등 |
| ClusterRole | `kubescope-user-root` | 최고 관리자만 받는 표시 역할 (보호 네임스페이스용) |
| ClusterRole, ClusterRoleBinding | `kubescope-access` | `binder` 의 권한 |
| ValidatingAdmissionPolicy (+Binding) | `kubescope-users-no-identities` | `kubescope-users` 에 진짜 ServiceAccount 나 Pod 를 만들지 못하게 |
| ValidatingAdmissionPolicy (+Binding) | `kubescope-users-changes` | 사용자 신원이 바꿀 수 있는 것을 좁힘 |
| ValidatingAdmissionPolicy (+Binding) | `kubescope-access-manager` | `binder` 가 만들 수 있는 RoleBinding 을 좁힘 |

긴급 노드 셸을 켜면(`deploy/components/node-shell`, Helm `nodeShell.enabled`) 다음이 더 생깁니다.

| 종류 | 이름 | 하는 일 |
|---|---|---|
| Namespace | `kubescope-breakglass` | 노드 셸 Pod 만 뜨는 곳. Pod Security `privileged`. 사용자의 역할은 연결하지 않습니다 (정책이 막습니다) |
| ServiceAccount, Role, RoleBinding | `kubescope-breakglass/opener` | Pod 를 만들고 지우고 셸을 여는 유일한 신원. `live` 는 이 신원만 대신할 수 있습니다 |
| ValidatingAdmissionPolicy (+Binding) | `kubescope-node-shell` | 이 네임스페이스의 Pod 는 `opener` 만, 정해진 모양으로만 만들게 (컨테이너 하나, digest 이미지, 노드 고정, 토큰·볼륨 없음, 31분 뒤 종료) |

kubectl 터미널을 켜면(`deploy/components/terminal`, Helm `terminal.enabled`) 다음이 더 생깁니다.

| 종류 | 이름 | 하는 일 |
|---|---|---|
| Namespace | `kubescope-terminal` | 사람마다 하나인 작업 Pod 만 뜨는 곳. 사용자의 역할은 연결하지 않습니다 |
| ServiceAccount, Role, RoleBinding | `kubescope-terminal/opener` | 작업 Pod 를 만들고 지우고 셸을 여는 신원 |
| ValidatingAdmissionPolicy (+Binding) | `kubescope-terminal` | 이 네임스페이스의 Pod 는 `opener` 만, 정해진 모양으로만 만들게 (digest 이미지, 토큰 없음, 시간 제한) |
| NetworkPolicy | `kubescope-terminal/workspace` | 들어오는 연결은 없고, 나가는 연결은 DNS 와 `live` 의 프록시만 |

## 네임스페이스 `kubescope`: `deploy/install`

| 종류 | 이름 |
|---|---|
| StatefulSet, Service | `postgres` (PVC `data-postgres-0`, 5Gi) |
| Deployment, Service | `backend`, `agent`, `live`, `web` |
| Deployment | `binder` |
| ServiceAccount | `kubescope-agent`, `kubescope-live`, `kubescope-access` |
| Job, ConfigMap | `app-db-role-N`, `live-db-role-N`, `binder-db-role-N` (부품마다 DB 계정과 권한을 따로 만듭니다) |
| NetworkPolicy | 부품 사이에 필요한 길만 엽니다 |
| Ingress 또는 HTTPRoute | `kubescope` |

부품마다 DB 계정이 다릅니다. backend 는 표를 가진 일반 계정이고, live 는 로그인과 권한을 읽고 감사 기록을 쓰기만 하며, binder 는 권한을 읽고 자기 상태만 씁니다. 하나가 뚫려도 다른 부품의 일까지 할 수 없게 하려는 것입니다.
