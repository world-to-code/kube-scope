# 실시간 조회의 쿠버네티스 권한

지금 값(ConfigMap·Secret 값, 로그, YAML)을 읽고 클러스터를 바꾸는 일을 로그인한 사용자의 쿠버네티스 신원으로 하는 `live` 에 필요한 권한이다. 이 폴더는 클러스터 범위의 것이라 `deploy/cluster` 가 묶어 **클러스터 관리자가** 적용한다 (Helm 차트에서는 `clusterResources`). 시험은 이 폴더의 파일을 그대로 쓴다.

| 파일 | 내용 | 적용하는 곳 |
|---|---|---|
| `rbac.yaml` | 사용자를 대신하는 권한, `kubescope-users` 에 실제 계정과 Pod 를 막는 정책, 사용자 신원에 연결할 역할 `kubescope-user-*` (보기, 로그, ConfigMap·Secret 읽기, 재시작, 수정, 만들기, 삭제, 터미널, 최고 관리자 표시) | 클러스터 관리자 |
| `changes-policy.yaml` | 사용자 신원의 변경을 좁히는 정책 `kubescope-users-changes` | 클러스터 관리자. 바꾸는 역할보다 **먼저** |
| `../base/live.yaml` | `live` 의 Deployment, Service, DB 계정을 만드는 Job, 네트워크 정책 | `deploy/install` (네임스페이스 `kubescope`) |
| `db-role.sql` | `live` 의 DB 권한. `internal/backend/store` 의 시험이 이 파일을 그대로 쓴다 | Job 이 실행 (`live.yaml` 의 ConfigMap 에 같은 내용이 있고, 시험이 확인한다) |
| `binding.example.yaml` | 사용자 한 명에게 네임스페이스 하나의 읽기를 손으로 허용하는 예. 보통은 `binder` 가 화면에서 준 권한에 맞춰 만들므로 쓸 일이 없다 | 관리기 없이 확인할 때만 |

## 켜는 순서
1. `rbac.yaml` 을 적용하고, `kubescope-users` 에 ServiceAccount 를 만들 수 없는지 확인한다 (`--dry-run=server`).
2. `live.yaml` 을 적용하고 Job 이 끝났는지 확인한다. `postgres` 의 NetworkPolicy 는 기존 것에 더해진다.
3. 인그레스나 HTTPRoute `kubescope` 의 `/api/` 앞에 `/api/v1/live/` → `live:8080` 규칙을 둔다 (`deploy/install` 의 `ingress.yaml`, `gateway.yaml` 에는 이미 있다). 경로가 더 긴 규칙이 먼저 적용된다.
4. 백엔드에 `LIVE_ENABLED=true` 를 넣는다. 이때부터 화면에 단추가 나오고 권한을 줄 수 있다.
5. 화면에서 사용자 한 명에게 네임스페이스 하나의 권한만 줘서 확인한다. 바인딩은 관리기(`binder`)가 만들고, 최고 관리자의 바인딩도 자동으로 만든다. 관리기 없이 확인하려면 `binding.example.yaml` 처럼 손으로 만든다.

끄려면 `live` 의 replicas 를 0 으로 바꾼다. 권한까지 없애려면 RoleBinding `kubescope-users/kubescope-live-impersonate` 를 지운다.

## 남는 위험
- `live` 가 뚫리면 `kubescope-users` 의 **모든 사용자에게 준 RBAC** 을 쓸 수 있다. 바인딩으로 준 범위가 피해의 한도다.
- 백엔드는 세션과 권한을 DB 에 쓴다. 백엔드나 DB 가 뚫리면 가짜 세션으로 `live` 를 속일 수 있다. DB 계정을 나누는 것은 `live` 가 뚫렸을 때 DB 를 지키는 것이지, 이것을 막지는 못한다. 이때도 한도는 RBAC 이다.
- 쿠버네티스 RBAC 은 네임스페이스의 ConfigMap 과 Secret 전체를 허용한다. 이름과 키로 좁히는 것은 KubeScope(`live`)다.
- `live` 의 사용자는 그룹 `system:serviceaccounts:kubescope-users`, `system:serviceaccounts`, `system:authenticated` 에도 들어간다. 이 그룹에 새 바인딩을 만들면 모두에게 적용된다.

## 바꾸기 (재시작, 크기 조정, ConfigMap 수정, 삭제, YAML 수정, 만들기, 터미널)

1. `changes-policy.yaml` 을 **먼저** 적용하고, 사용자 신원의 dry-run 변경이 이 정책의 이유로 거부되는지 확인한다.
2. `rbac.yaml` 의 바꾸는 역할(`kubescope-user-` 로 시작하는 것 중 새로 생긴 것)과 `kubescope-access` 의 정책과 RBAC 을 적용한다.
3. 백엔드, `live`, `binder`, 웹을 차례로 배포한다.

- RBAC 의 `patch` 로는 재시작만 허용할 수 없어서 정책이 좁힌다. **정책 없이 재시작 역할을 쓰지 않는다.**
- 사용자 신원이 더 넓은 역할을 실수로 받아도 정책이 다른 변경을 막는다. 다만 쿠버네티스는 admission 정책 객체에는 admission 정책을 적용하지 않는다. `validatingadmissionpolicybindings` 를 지울 수 있는 역할을 받으면 정책을 지울 수 있다.
- `live` 가 뚫리면 사용자들이 받은 네임스페이스에서 워크로드를 재시작하고 0개에서 100개까지 크기를 바꿀 수 있다. KubeScope 에서 정한 이름의 범위는 `live` 가 지키는 것이라 이때는 지켜지지 않는다.
- 재시작과 YAML 수정은 RBAC 에서 모두 `patch` 라서, 수정 역할에만 있는 동사 `kubescope-edit` 로 나눈다. 동사 `*` 가 있는 역할도 이것을 통과한다.
- 수정이나 만들기 역할이 있으면 네임스페이스의 Secret 을 Pod 에 넣어 읽을 수 있다. 수정 역할은 워크로드의 ServiceAccount 도 쓸 수 있다. 만들기는 `default` 만 되므로, **`default` 에는 권한을 연결하지 않는다.**
- **터미널(exec)은 컨테이너가 할 수 있는 모든 것을 허용한다.** 그 Pod 의 Secret, 환경 변수, ServiceAccount 를 쓸 수 있고, 호스트에 접근하는 Pod 라면 노드까지 바꿀 수 있다. 정책은 보호한 네임스페이스의 exec 과 모든 곳의 attach, portforward, proxy 를 막지만, 컨테이너 안에서 하는 일과 실행하는 명령은 막지 않는다. `cluster-admin` 을 실수로 주면 exec 도 된다.
- exec 에는 dry-run 이 없다. 운영에서는 **없는 Pod 이름**과 업그레이드 없는 요청으로 확인한다. 정책과 RBAC 을 지나면 `NotFound` 가 나온다. `kubectl auth can-i` 로는 `create pods --subresource=exec` 를 쓴다 (`pods/exec` 는 이름이 `exec` 인 Pod 라는 뜻이다).
- apps/v1 의 spec 에 새 필드가 생기면 정책에도 더한다.
