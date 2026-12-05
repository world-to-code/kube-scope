# 이 저장소를 만든 사람의 클러스터

**설치 안내가 아니라 덧씌우기(overlay)의 예다.** 다른 클러스터에 설치하려면 저장소 맨 위의 README.md 와 `deploy/install`(또는 Helm 차트 `charts/kubescope`)을 본다. 이 폴더의 주소와 이름은 이 클러스터의 것이므로 그대로 쓰지 않는다.

Argo CD 가 이 폴더를 적용한다. `../base` 에 이 클러스터에만 있는 것을 덧씌운다:

- `components/external-secrets`: 비밀값을 External Secrets Operator 의 Password 생성기로 만든다
- `components/cilium`: API 서버와 게이트웨이를 Cilium 의 예약 신원으로 좁게 연다
- `components/prometheus`: ServiceMonitor, 권한 요청 알림 규칙, backend 에서 Prometheus 로 나가는 길
- `components/loki`: backend 에서 Loki 로 나가는 길 (격리된 파드의 Tetragon 기록)
- `components/mcp-clients`: 라벨을 붙인 Pod 가 `/mcp` 에 닿는 길
- `route.yaml`: 앞단 인증 프록시 뒤의 Gateway 로 들어오는 HTTPRoute
- `hooks-from.yaml`: Alertmanager 와 챗봇이 `/hooks/` 에 닿는 길 (차트의 `hooks.from` 과 같은 일)
- 환경 변수 덧씌우기: `PUBLIC_URL`, `CLIENT_IP_HEADER`(앞단 프록시가 넣는 헤더), `PROMETHEUS_URL`, `LOKI_URL`, `TETRAGON_LOKI_SELECTOR`, `RUNTIME_JUDGE_LOKI_SELECTOR`, 그리고 알림 규칙의 레이블과 `runbook_url`

클러스터 범위의 권한과 정책(`deploy/cluster`)은 이 클러스터에서는 플랫폼 저장소가 같은 내용으로 적용한다.

이미지를 바꿀 때는 `deploy/base/*.yaml` 의 태그를 고친다.
