# 쿠버네티스 권한 관리기

KubeScope 에서 준 쿠버네티스 권한(`cluster.*`)을 RoleBinding 으로 맞추는 `binder` 에 필요한 것이다. **Argo CD 는 이 폴더를 보지 않는다.**

| 파일 | 내용 | 적용하는 곳 |
|---|---|---|
| `policy.yaml` | 관리기가 만들고 지울 수 있는 바인딩을 좁히는 정책 | 클러스터 관리자 (platform). **가장 먼저** |
| `manager.yaml` | 관리기의 RBAC | 클러스터 관리자 (platform) |
| `db-role.sql` | 관리기의 DB 권한 | Job 이 실행 (`../kubescope/binder.yaml` 의 ConfigMap 에 같은 내용이 있고, 시험이 확인한다) |
| `../kubescope/binder.yaml` | ServiceAccount, DB 비밀번호와 계정, Deployment, 네트워크 정책 | Argo CD (`deploy/kubescope`) |

## 켜는 순서
1. `kubescope-live/rbac.yaml` 의 ClusterRole 이 있는지 확인하고 `policy.yaml` 을 적용한다.
2. `manager.yaml` 을 적용하고, 관리기의 계정으로 자기 자신에게 바인딩하는 것을 **정책이** 거부하는지 확인한다 (`--dry-run=server`). 관리기는 아직 켜지 않는다.
3. 새 백엔드를 배포한다 (`cluster_binding` 표를 만든다). 그다음 `binder.yaml` 을 적용하고 Job 이 끝났는지 본다.
4. 권한을 줄 네임스페이스에 Git 으로 `kubescope.io/user-access: "true"` 를 붙인다.
5. 웹을 배포한다.

끄려면 `binder` 의 replicas 를 0 으로 바꾼다. 이미 만든 바인딩은 남고, 더 이상 거두지도 않는다. 모두 없애려면 `app.kubernetes.io/managed-by=kubescope-access` 인 RoleBinding 을 지운다.

## 역할을 더할 때
`internal/backend/access` 의 목록, `policy.yaml` 의 목록, `manager.yaml` 의 `bind` 목록과 ClusterRole 을 함께 고친다. Secret 읽기, RBAC 변경, impersonation, 토큰 발급이 든 역할은 넣지 않는다. Pod 를 만들거나 바꾸거나 exec 할 수 있는 역할은 그 네임스페이스의 ServiceAccount 와 Secret 까지 쓸 수 있으므로 따로 검토한다.

## 남는 위험
- 관리기가 뚫리면 허용한 네임스페이스에서 이 세 역할을 아무 KubeScope 사용자에게나 줄 수 있고, 관리기가 만든 바인딩을 거둘 수 있다. 모든 네임스페이스의 RoleBinding 을 읽을 수 있다.
- 백엔드나 DB 가 뚫리면 가짜 권한을 만들 수 있다. 이때도 한도는 정책이다.
- 정책은 RBAC 변경만 막는다. 관리기가 다른 길로 `cluster-admin` 을 얻으면 정책을 지울 수 있다.
- 표시(`managed-by`)는 다른 사람도 붙일 수 있다. 이름, 역할, 대상까지 관리기가 만든 것과 똑같은 바인딩은 관리기의 것으로 보고 거둔다.
