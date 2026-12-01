# 실시간 조회 (초안, 적용하지 않음)

ConfigMap 값을 로그인한 사용자의 쿠버네티스 권한으로 읽는 `live` 의 배포 초안이다. **Argo CD 는 이 폴더를 보지 않는다.** 검토하고 승인한 뒤에 옮긴다.

| 파일 | 내용 | 적용하는 곳 |
|---|---|---|
| `rbac.yaml` | 네임스페이스 `kubescope-users`, 사용자를 대신하는 권한, 실제 계정과 Pod 를 막는 정책, 값 읽기 역할 | 클러스터 관리자 (platform) |
| `live.yaml` | `live` 의 Deployment, Service, DB 비밀번호, DB 계정을 만드는 Job, 네트워크 정책 | `deploy/kubescope` |
| `db-role.sql` | `live` 의 DB 권한. `internal/backend/store` 의 시험이 이 파일을 그대로 쓴다 | Job 이 실행 (ConfigMap 으로 넣는다) |
| `binding.example.yaml` | 사용자 한 명에게 네임스페이스 하나의 ConfigMap 읽기를 허용하는 예 | 관리자가 사용자마다 |

## 켜는 순서
1. `rbac.yaml` 을 적용하고, `kubescope-users` 에 ServiceAccount 를 만들 수 없는지 확인한다 (`--dry-run=server`).
2. `live.yaml` 과 `db-role.sql` 을 적용하고 Job 이 끝났는지 확인한다. `postgres` 의 NetworkPolicy 는 기존 것에 더해진다.
3. HTTPRoute `kubescope` 의 `/api/` 앞에 `/api/v1/live/` → `live:8080` 규칙을 더한다. 경로가 더 긴 규칙이 먼저 적용된다.
4. `configmap.values.view` 를 `Ready` 로 바꾼 백엔드를 배포하고 `LIVE_ENABLED=true` 를 넣는다. 이때부터 화면에 단추가 나오고 권한을 줄 수 있다.
5. 사용자 한 명에게 네임스페이스 하나만 `binding.example.yaml` 처럼 허용해 확인한다. 최고 관리자도 이 바인딩이 필요하다.

끄려면 `live` 의 replicas 를 0 으로 바꾼다. 권한까지 없애려면 RoleBinding `kubescope-users/kubescope-live-impersonate` 를 지운다.

## 남는 위험
- `live` 가 뚫리면 `kubescope-users` 의 **모든 사용자에게 준 RBAC** 을 쓸 수 있다. 바인딩으로 준 범위가 피해의 한도다.
- 백엔드는 세션과 권한을 DB 에 쓴다. 백엔드나 DB 가 뚫리면 가짜 세션으로 `live` 를 속일 수 있다. DB 계정을 나누는 것은 `live` 가 뚫렸을 때 DB 를 지키는 것이지, 이것을 막지는 못한다. 이때도 한도는 RBAC 이다.
- 쿠버네티스 RBAC 은 ConfigMap 전체를 허용한다. 키를 가리는 것은 KubeScope 다.
- `live` 의 사용자는 그룹 `system:serviceaccounts:kubescope-users`, `system:serviceaccounts`, `system:authenticated` 에도 들어간다. 이 그룹에 새 바인딩을 만들면 모두에게 적용된다.
