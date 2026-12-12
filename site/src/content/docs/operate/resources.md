---
title: "만들어지는 것"
description: "설치가 만드는 리소스"
sidebar:
  order: 1
---

**`deploy/cluster` (클러스터 관리자가 적용)**

| 종류 | 이름 | 왜 |
|---|---|---|
| Namespace | `kubescope` | KubeScope가 도는 곳. Pod Security `baseline` 강제, `restricted` 경고 |
| Namespace | `kubescope-users` | 사용자 신원의 이름만 있는 곳. 여기엔 아무것도 만들지 않습니다 (정책이 막습니다) |
| ClusterRole, ClusterRoleBinding | `kubescope-agent` | agent의 읽기 권한 |
| ClusterRoleBinding | `kubescope-agent-catalog` | 4단계에서 만드는 역할을 agent에 연결 |
| Role, RoleBinding | `kubescope-users/kubescope-live-impersonate` | `live` 가 사용자 신원을 대신하는 권한 |
| ClusterRole | `kubescope-user-*` (16개) | 사용자 신원에 연결할 역할. 보기, 로그, ConfigMap·Secret 읽기, 재시작, 수정, 터미널 등 |
| ClusterRole | `kubescope-user-root` | 최고 관리자만 받는 표시 역할 (보호 네임스페이스용) |
| ClusterRole, ClusterRoleBinding | `kubescope-access` | `binder` 의 권한 |
| ValidatingAdmissionPolicy (+Binding) | `kubescope-users-no-identities` | `kubescope-users` 에 진짜 ServiceAccount나 Pod를 만들지 못하게 |
| ValidatingAdmissionPolicy (+Binding) | `kubescope-users-changes` | 사용자 신원이 바꿀 수 있는 것을 좁힘 |
| ValidatingAdmissionPolicy (+Binding) | `kubescope-access-manager` | `binder` 가 만들 수 있는 RoleBinding을 좁힘 |

**`deploy/install` (네임스페이스 `kubescope`)**

| 종류 | 이름 |
|---|---|
| StatefulSet, Service | `postgres` (PVC `data-postgres-0`, 5Gi) |
| Deployment, Service | `backend`, `agent`, `live`, `web` |
| Deployment | `binder` |
| ServiceAccount | `kubescope-agent`, `kubescope-live`, `kubescope-access` |
| Job, ConfigMap | `app-db-role-N`, `live-db-role-N`, `binder-db-role-N` (부품마다 DB 계정과 권한을 따로 만듭니다) |
| NetworkPolicy | 부품 사이에 필요한 길만 엽니다 |
| Ingress 또는 HTTPRoute | `kubescope` |

부품마다 DB 계정이 다릅니다. backend는 표를 가진 일반 계정이고, live는 로그인과 권한을 읽고 감사 기록을 쓰기만 하며, binder는 권한을 읽고 자기 상태만 씁니다. 하나가 뚫려도 다른 부품의 일까지 할 수 없게 하려는 것입니다.
