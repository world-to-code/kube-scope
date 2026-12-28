---
title: "부품별 권한"
description: "agent, live, binder 의 권한과 보호 장치"
sidebar:
  order: 2
---

KubeScope 를 설치하는 것은 클러스터에 꽤 강한 권한을 들이는 일입니다. 무엇이 어디까지 할 수 있는지 숨김없이 적습니다.

```mermaid
flowchart LR
  AG[agent] -->|"get, list, watch<br/>Secret 없음"| API[("API 서버")]
  LV[live] -->|"impersonate<br/>kubescope-users:u-*"| API
  BD[binder] -->|"RoleBinding<br/>kubescope-user-* 만"| API
  P1{{"정책<br/>kubescope-access-manager"}} -.->|binder 를 좁힘| BD
  P2{{"정책<br/>kubescope-users-changes"}} -.->|사용자 신원의 변경을 좁힘| LV
```

backend 와 web, postgres 는 쿠버네티스 권한이 없습니다.

## agent: 읽기만

`deploy/kubescope-agent/rbac.yaml` 에 적힌 종류를 get, list, watch 합니다. **Secret 은 목록에도 없고, agent 설정으로도 수집하지 않습니다.** ConfigMap 은 이름과 소유자만 보내고 값은 버립니다. 그 밖에도 비밀이 섞일 수 있는 곳(어노테이션의 last-applied, StorageClass 의 parameters, ServiceAccount 의 Secret 이름 등)은 agent 가 보내기 전에 버립니다. RBAC 객체는 모으지만 최고 관리자에게만 보여 줍니다. 다른 사람의 권한이 드러나기 때문입니다.

## live: 사용자 신원으로만

`live` 는 사람마다 `system:serviceaccount:kubescope-users:u-<사용자 ID>` 라는 신원으로 API 서버에 요청합니다. 실제 ServiceAccount 나 토큰은 만들지 않고 이름만 대신(impersonate)합니다. `live` 자신에게는 이 대신하기 권한 말고는 아무 권한이 없습니다. 그래서 어떤 사람이 무엇을 할 수 있는지는 **그 신원에 연결된 RoleBinding** 이 정합니다.

ConfigMap·Secret 값, 로그, YAML 은 요청할 때 그 자리에서 읽어 보여 주고, 저장하거나 로그에 남기지 않습니다. 감사 기록에는 누가 어느 것의 어떤 키를 봤는지만 남습니다.

## Secret 값 다루기

- agent 는 Secret 을 읽지 않습니다. ClusterRole 에 `secrets` 가 없고, 전체 종류 화면의 역할을 만드는 `rbac` 명령도 Secret 을 넣지 않습니다. 그래서 KubeScope 의 DB 에는 Secret 객체가 없습니다.
- Secret 을 보는 길은 `live` 하나입니다. **전체 종류 → Secret** 에서 네임스페이스를 고르면 그때 그 사람의 신원으로 목록을 읽고, **키 보기**, **값 보기** 를 누를 때마다 다시 읽습니다. 응답은 브라우저에만 가고(`Cache-Control: no-store`) 저장하지 않습니다.
- 권한은 둘로 나뉩니다. `secret.view` 는 이름과 종류, 키 개수까지, `secret.values.view` 는 키 이름과 값입니다(키 단위로도 줄 수 있습니다). 각각 쿠버네티스 역할 `kubescope-user-secret-list`, `kubescope-user-secret-read` 가 그 네임스페이스에 연결돼야 실제로 읽힙니다.
- 볼 때마다, 거부됐을 때도 감사 기록에 누가 어느 Secret 의 어떤 키를 요청했는지 남습니다. 값은 남기지 않고, 기록하지 못하면 값도 주지 않습니다.
- 그 밖의 화면도 Secret 을 피해 갑니다. YAML 보기는 Secret 과 ConfigMap 을 지원하지 않고 env 값·command·args 를 가립니다. "애드온" 의 Helm 차트 목록은 릴리스 Secret 을 읽지 않고 워크로드의 라벨과 Argo CD 앱에서 찾습니다. 다른 클러스터의 Secret 은 볼 수 없습니다.

## binder: 정해진 역할만, 정해진 곳에만

화면에서 "dev 그룹에게 team-a 네임스페이스의 재시작" 을 주면, `binder` 가 그 그룹 사람들의 신원에 `kubescope-user-workload-restart` 를 연결하는 RoleBinding 을 만듭니다. 권한을 거두거나 기한이 지나면 지웁니다. `*` 나 `team-*` 로 주면 나중에 생긴 네임스페이스에도 따라 붙습니다. ClusterRoleBinding 은 만들지 않습니다.

`binder` 가 뚫렸을 때를 생각해 admission 정책 `kubescope-access-manager` 가 다음만 허락합니다.
- `kubescope-user-` 로 시작하는 정해진 역할만
- 대상은 `kubescope-users` 의 사용자 신원만
- 이름과 표시(`app.kubernetes.io/managed-by=kubescope-access`)가 정해진 꼴일 때만

## 보호하는 네임스페이스

`kube-system`, `kube-public`, `kube-node-lease`, `kubescope`, `kubescope-users`, `kubescope-breakglass`, `kubescope-terminal` 일곱 곳에는 **최고 관리자만** 권한이 연결됩니다 (Secret 역할은 최고 관리자에게도 연결하지 않습니다). 일반 사용자에게 `*` 로 줘도 이 일곱은 빠집니다. 정책 `kubescope-users-changes` 는 이 일곱 곳에서의 변경과 터미널을 최고 관리자의 표시 역할(`kubescope-user-root`)이 있을 때만 허락합니다. 목록을 바꾸려면 `deploy/kubescope-access/policy.yaml`, `deploy/kubescope-live/changes-policy.yaml`, `internal/backend/access/cluster.go`, `web/src/lib/policy.ts` 를 함께 고쳐야 합니다 (시험이 서로 같은지 확인합니다).

## 사용자 신원이 바꿀 수 있는 것

RBAC만으로는 "재시작은 되고 이미지 변경은 안 되는" 식의 구분을 할 수 없습니다. 둘 다 `patch` 이기 때문입니다. 그래서 `kubescope-users-changes` 정책이 사용자 신원의 변경을 한 번 더 봅니다. 재시작은 재시작 어노테이션만, 크기 조정은 replicas 만 바꿀 수 있습니다. 호스트에 닿는 Pod(hostPath, hostNetwork, privileged 등)는 만들거나 그렇게 고칠 수 없습니다. attach, port-forward, proxy 는 막혀 있습니다. 자세한 규칙은 `deploy/kubescope-live/changes-policy.yaml` 에 주석과 함께 있습니다.
