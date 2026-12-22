# 쿠버네티스 권한 관리기

KubeScope 에서 준 권한에 맞춰 사용자 신원의 RoleBinding 을 만들고 거두는 `binder`(권한 관리기)에 필요한 것이다. 실시간 조회나 변경에 쓰는 KubeScope 권한(`pod.logs`, `workload.restart` 등)마다 연결할 ClusterRole 이 정해져 있고(`internal/backend/access` 의 `Catalog`), 관리기가 그것을 네임스페이스마다 연결한다.

이 폴더는 클러스터 범위의 것이라 `deploy/cluster` 가 묶어 **클러스터 관리자가** 적용한다 (Helm 차트에서는 `clusterResources`). 네임스페이스 `kubescope` 에 들어가는 것은 `deploy/base` 에 있다.

| 파일 | 내용 | 적용하는 곳 |
|---|---|---|
| `policy.yaml` | 관리기가 만들고 지울 수 있는 바인딩을 좁히는 정책 | 클러스터 관리자. **가장 먼저** |
| `manager.yaml` | 관리기의 RBAC | 클러스터 관리자 |
| `db-role.sql` | 관리기의 DB 권한 | Job 이 실행 (`../base/binder.yaml` 의 ConfigMap 에 같은 내용이 있고, 시험이 확인한다) |
| `../base/binder.yaml` | ServiceAccount, DB 계정을 만드는 Job, Deployment, 네트워크 정책 | `deploy/install` (네임스페이스 `kubescope`) |

## 적용 순서

보통은 `kubectl apply --server-side -k deploy/cluster` 나 Helm 차트가 한 번에 적용하므로 신경 쓸 일이 없습니다. 파일을 하나씩 손으로 적용한다면 순서는 이렇습니다.

1. `../kubescope-live/rbac.yaml` 의 ClusterRole 이 있는지 확인하고 `policy.yaml` 을 적용한다. 정책이 RBAC 보다 먼저 있어야, 관리기가 켜지는 순간부터 정책의 제한을 받는다.
2. `manager.yaml` 을 적용하고, 관리기의 계정으로 자기 자신에게 바인딩하는 것을 정책이 거부하는지 `--dry-run=server` 로 확인한다.
3. backend 가 뜬 뒤(`cluster_binding` 표를 만든다) `../base/binder.yaml` 을 적용하고 DB 계정 Job 이 끝났는지 본다.

관리기를 멈추려면 `binder` 의 replicas 를 0 으로 바꾼다. 이미 만든 바인딩은 남고, 기한이 지나도 거두지 않는다. 모두 없애려면 `app.kubernetes.io/managed-by=kubescope-access` 인 RoleBinding 과 ClusterRoleBinding 을 지운다.

## 네임스페이스
클러스터의 핵심(`kube-system`, `kube-public`, `kube-node-lease`)과 KubeScope 자신(`kubescope`, `kubescope-users`, `kubescope-breakglass`)만 빼고 모두 된다. 이 여섯 곳에는 일반 사용자의 역할을 연결하지 않는다. 최고 관리자는 이곳에서도 모든 역할을 받는데, 최고 관리자가 누구인지 정책은 알 수 없으므로 관리기가 표시 역할 `kubescope-user-root` 를 그 네임스페이스에 먼저 연결하고, 정책은 그 사용자가 표시를 이미 가졌을 때만 다른 역할의 연결을 허용한다. 모든 동사(`*`)가 든 역할은 표시로 보지 않는다. 목록을 바꾸려면 `policy.yaml`, `../kubescope-live/changes-policy.yaml`, `internal/backend/access/cluster.go`, `web/src/lib/policy.ts` 를 함께 고친다 (시험이 확인한다). `*` 나 `team-*` 로 주면 관리기가 네임스페이스 목록을 보고 나중에 생긴 것에도 연결한다. ClusterRoleBinding 은 네임스페이스가 없는 노드의 역할(`kubescope-user-node-cordon`, `kubescope-user-node-drain`, `kubescope-user-node-logs`)에만 만든다. 정책이 다른 역할의 ClusterRoleBinding 을 막는다.

## 역할을 더할 때
`internal/backend/access` 의 목록, `policy.yaml` 의 목록, `manager.yaml` 의 `bind` 목록과 ClusterRole(`../kubescope-live/rbac.yaml`)을 함께 고친다. RBAC 변경, impersonation, 토큰 발급이 든 역할은 넣지 않는다. Secret 을 읽는 역할은 `kubescope-user-secret-list`, `kubescope-user-secret-read` 둘뿐이다. Pod 를 만들거나 바꾸거나 exec 할 수 있는 역할은 그 네임스페이스의 ServiceAccount 와 Secret 까지 쓸 수 있으므로 따로 검토한다.

## 남는 위험
- 관리기가 뚫리면 막아 둔 여섯을 뺀 모든 네임스페이스에서 정해 둔 역할(`manager.yaml` 의 `bind` 목록: 보기, 로그, Secret 읽기, 수정, 터미널 등)을 아무 KubeScope 사용자에게나 줄 수 있고, 관리기가 만든 바인딩을 거둘 수 있다. 모든 네임스페이스의 RoleBinding 과 네임스페이스 목록을 읽을 수 있다. 노드 역할을 클러스터 전체로 줄 수 있어, 아무 사용자나 모든 노드의 배치를 멈추고 보호하는 네임스페이스 밖의 Pod 를 eviction 으로 옮길 수 있게 된다 (정책이 그 밖의 노드 변경과 종료 대기를 바꾸는 eviction 은 막는다). 노드 로그 역할의 `nodes/proxy` 는 kubelet API 전체로 가는 문이라 읽기 정책으로는 막지 못한다.
- `live` 가 뚫리면 사용자들이 받은 모든 권한을 쓸 수 있다: 받은 네임스페이스의 ConfigMap, Secret, 로그, YAML 을 읽고, 바꾸는 권한을 받은 곳에서는 바꾸고 터미널을 연다. 넓게 줄수록 이 범위도 넓어진다.
- 백엔드나 DB 가 뚫리면 가짜 권한을 만들 수 있다. 이때도 한도는 정책이다.
- 정책은 RBAC 변경만 막는다. 관리기가 다른 길로 `cluster-admin` 을 얻으면 정책을 지울 수 있다.
- 표시(`managed-by`)는 다른 사람도 붙일 수 있다. 이름, 역할, 대상까지 관리기가 만든 것과 똑같은 바인딩은 관리기의 것으로 보고 거둔다.
