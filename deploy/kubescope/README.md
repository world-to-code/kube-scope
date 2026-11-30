# 한 클러스터에 통째로 올리는 매니페스트

네임스페이스 `kubescope` 에 PostgreSQL, 백엔드, 에이전트를 올린다. Argo CD 가 이 폴더를 그대로 적용한다.

이 폴더에 없는 것 (클러스터 관리자가 만든다):
- 네임스페이스 `kubescope`
- 에이전트의 ClusterRole 과 ClusterRoleBinding (읽기 전용. ServiceAccount `kubescope/kubescope-agent` 에 묶는다)

비밀값은 저장소에 없다. External Secrets Operator 의 Password 생성기가 클러스터 안에서 만든다 (`credentials.yaml`).
