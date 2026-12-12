---
title: "권한 구조"
description: "대시보드가 클러스터의 뒷문이 되지 않게, 화면에서 하는 모든 조회·변경을 '그 사람의 쿠버네티스 권한' 으로만 하게 만든 구조."
sidebar:
  order: 2
---

> 대시보드가 클러스터의 뒷문이 되지 않게, 화면에서 하는 모든 조회·변경을 "그 사람의 쿠버네티스 권한" 으로만 하게 만든 구조.
> 코드: `internal/backend/access`, `internal/backend/authz`, `internal/backend/live`, `internal/backend/binder` · 매니페스트: `deploy/kubescope-live`, `deploy/kubescope-access`

설치할 때 만들어지는 역할과 정책의 목록은 [만들어지는 것](/kube-scope/operate/resources/)과 [부품별 권한](/kube-scope/operate/permissions/)에 있습니다. 이 페이지는 그 구조가 어떻게 맞물리는지를 적습니다.

## 풀려는 문제

로그 보기, 재시작, YAML 수정, 터미널 같은 기능을 대시보드의 ServiceAccount 로 하면 두 가지가 생깁니다.

- 대시보드 코드의 권한 검사 하나만 틀려도 사용자가 클러스터 관리자 권한을 씁니다.
- 대시보드 파드가 뚫리면 그 강한 토큰이 그대로 새어 나갑니다.

그래서 순서를 "신원 먼저, 실시간 조회·변경은 그 다음" 으로 정했습니다. 저장된 기록을 읽는 일과 API 서버에 지금 묻거나 바꾸는 일을 부품부터 나눴습니다.

## 동작

```mermaid
sequenceDiagram
  participant B as 브라우저
  participant L as live
  participant DB as PostgreSQL
  participant API as API 서버
  B->>L: 재시작 (세션 쿠키)
  L->>DB: 세션·KubeScope 권한 확인
  alt KubeScope 권한 없음
    L-->>B: 거절
  else 있음
    L->>DB: 감사 기록 먼저
    L->>API: PATCH (Impersonate-User: kubescope-users:u-ID)
    API->>API: RBAC (binder 가 만든 RoleBinding)
    API->>API: admission 정책 kubescope-users-changes
    API-->>L: 결과
    L-->>B: 결과
  end
```

**두 겹 검사.** live 는 먼저 KubeScope 권한(누가, 어느 네임스페이스·리소스·키에, 무슨 동작을, 언제까지)을 보고, 통과하면 `system:serviceaccount:kubescope-users:u-<사용자 ID>` 라는 이름을 대신(impersonate)해 API 서버에 요청합니다. API 서버의 RBAC 이 그 신원에 연결된 RoleBinding 으로 다시 판단합니다. KubeScope 가 실수로 허락해도 RBAC 이 막고, 누가 RBAC 을 넓게 줘도 KubeScope 권한이 없으면 화면에서 할 수 없습니다.

**사용자 신원은 이름뿐.** `kubescope-users` 네임스페이스에 실제 ServiceAccount 나 토큰을 만들지 않습니다. live 가 가진 권한은 이 이름들을 대신하는 것 하나뿐입니다. admission 정책 `kubescope-users-no-identities` 가 그 네임스페이스에 진짜 ServiceAccount·Pod 를 만들지 못하게 막아, 이름을 훔쳐 토큰을 만드는 길을 닫습니다.

**binder 가 RBAC 을 따라오게 합니다.** 화면에서 "dev 그룹에 team-a 의 재시작" 을 주면 binder 가 그룹 사람들의 신원에 `kubescope-user-workload-restart` 를 연결하는 RoleBinding 을 만들고, 거두거나 기한이 지나면 지웁니다. 사람마다 kubeconfig 를 나눠 줄 필요가 없어집니다. binder 가 뚫렸을 때를 생각해 정책 `kubescope-access-manager` 가 binder 의 RoleBinding 을 정해진 역할(`kubescope-user-*`), 정해진 대상(사용자 신원), 정해진 이름과 표시로만 좁힙니다. ClusterRoleBinding 은 만들지 않습니다.

**RBAC 으로 못 나누는 것은 정책으로.** 재시작과 이미지 변경은 둘 다 `patch` 라 RBAC 만으로는 구분할 수 없습니다. 정책 `kubescope-users-changes` 가 사용자 신원의 변경을 보고, 재시작은 재시작 어노테이션만, 크기 조정은 replicas 만 바꾸게 합니다. hostPath·hostNetwork·privileged 파드는 만들 수 없고, attach·port-forward·proxy 는 막혀 있습니다.

## KubeScope 권한의 모양

- **허용만 있습니다.** 거부 규칙을 섞으면 실제로 무엇이 되는지 알기 어려워서 두지 않았습니다.
- **나눠 주기는 포함 관계로.** 주려는 권한을 자기가 가진 "나눠 줄 수 있는 권한" 하나가 동작·범위·만료까지 모두 포함해야 합니다. 근거가 된 권한이 지워지면 함께 지워집니다 (PostgreSQL 의 `GRANT OPTION`, `REVOKE … CASCADE` 와 같은 생각).
- **관리 영역은 나무 구조.** 관리 권한은 자기 영역보다 아래로만 줄 수 있어 같은 급의 관리자를 만들 수 없습니다.
- **워크로드로 정하는 범위.** Pod 이름은 배포마다 바뀌므로 "이 Deployment 가 만든 것" 으로 권한을 줄 수 있습니다. 소유 사슬은 DB 트리거가 기록하고 모든 조회가 같은 조건을 SQL 로 겁니다.
- **바꾸는 권한은 기한이 필수입니다** (최대 30일). 필요할 때만 쓰는 **권한 요청**(30분~24시간, 다른 관리자 승인)도 있습니다.
- **아직 없는 기능의 권한은 줄 수 없습니다.** 미리 주면 기능을 배포하는 순간 아무도 모르게 권한이 생기기 때문입니다.

## Secret 다루기

- agent 는 Secret 을 읽지 않습니다. ClusterRole 에 `secrets` 가 없어 DB 에 Secret 객체가 없습니다.
- 보는 길은 live 하나입니다. 목록, 키, 값을 누를 때마다 그 사람의 신원으로 그때 읽고 저장하지 않습니다 (`Cache-Control: no-store`).
- 이름까지(`secret.view`)와 키·값(`secret.values.view`, 키 단위 가능)을 나눴고, 각각 쿠버네티스 역할이 그 네임스페이스에 연결돼야 실제로 읽힙니다.
- **최고 관리자도 Secret 은 권한을 받아야 봅니다.** 주고 거둔 일이 감사 기록에 남게 하려는 것입니다. 보호하는 다섯 네임스페이스(`kube-system`, `kube-public`, `kube-node-lease`, `kubescope`, `kubescope-users`)의 Secret 은 아무도 화면으로 볼 수 없습니다.
- 볼 때마다, 거부됐을 때도 누가 어느 키를 요청했는지 감사 기록에 남습니다. 기록하지 못하면 값도 주지 않습니다.

## 부품마다 DB 계정

backend 는 표를 가진 일반 계정, live 는 로그인·권한을 읽고 감사 기록을 쓰기만, binder 는 권한을 읽고 자기 상태만 씁니다. 하나가 뚫려도 다른 부품의 일까지 할 수 없게 하려는 것입니다. 설치할 때 `*-db-role` Job 이 계정을 만들고, 시험이 매니페스트의 SQL 과 코드의 기대가 같은지 확인합니다.

## 확인한 방법

- 실제 API 서버(일회용 클러스터)에서 사용자 신원, 정책, 갱신, live 전 구간, binder, 변경 규칙, SubjectAccessReview, Secret 읽기를 단계별 스크립트로 시험했습니다.
- 보호 네임스페이스 목록은 네 곳(admission 정책 두 개, backend 의 `cluster.go`, 화면의 `policy.ts`)에 있고 시험이 서로 같은지 확인합니다.

## 알고 쓸 것

- live 가 뚫리면 사용자들이 받은 모든 권한을 쓸 수 있습니다. 그래서 바꾸는 권한에 기한을 두었습니다.
- 수정·만들기 권한이 있는 사람은 그 네임스페이스의 Secret 을 Pod 에 넣어 읽을 수 있습니다. 쿠버네티스 자체의 성질이라, 만들기는 `default` ServiceAccount 만 쓰게 했고 `default` 에 권한을 연결하지 말라고 안내합니다.
