---
title: "설정"
description: "환경 변수"
sidebar:
  order: 4
---

부품의 설정은 환경 변수로 줍니다. 여기에는 자주 바꾸는 것만 적고, 나머지는 각 `cmd/*/main.go` 의 위쪽 주석과 [HTTP API](/kube-scope/reference/api/)에 있습니다. Helm 으로 설치했다면 대부분 차트 값이 채우고, 차트 값이 없는 것은 `extraEnv.<부품>` 으로 넣습니다.

| 부품 | 환경 변수 | 기본값 | 뜻 |
|---|---|---|---|
| backend | `RETENTION_DAYS` | `7` | 이벤트와 변경 이력을 두는 날 수. `0` 이면 지우지 않습니다 |
| backend | `USAGE_RETENTION_HOURS` | `48` | Pod 사용량을 두는 시간 |
| backend | `PROMETHEUS_URL` | 없음 | 있으면 48시간보다 앞의 사용량(보존 기간까지)과 노드 사용 추이를 Prometheus 에서 읽습니다 (예: `http://kube-prometheus-kube-prome-prometheus.monitoring.svc:9090`). backend 가 Prometheus 의 9090 에 닿아야 하고(`deploy/components/prometheus` 의 NetworkPolicy), Prometheus 쪽에 들어오는 정책이 있으면 kubescope 의 backend 를 허용해야 합니다. cAdvisor(kubelet)와 node-exporter 를 긁고 있어야 합니다 |
| backend | `LOKI_URL`, `TETRAGON_LOKI_SELECTOR` | 없음 | 둘 다 있으면 격리된 파드의 경과에 Tetragon 이벤트(셸에서 실행한 명령, 정책이 막은 실행과 그 조치)를 Loki 에서 읽어 넣습니다. 셀렉터는 Tetragon 의 JSON 이벤트 줄이 있는 스트림입니다 (예: `{namespace="kube-system", container="export-stdout"}`). 파드 하나, 격리 전 2시간~격리 뒤 30분, 2000줄까지만 읽습니다. backend 가 Loki 의 3100 에 닿아야 합니다(`deploy/components/loki` 의 NetworkPolicy) |
| backend | `RUNTIME_JUDGE_LOKI_SELECTOR` | 없음 | `LOKI_URL` 과 함께 있으면 워크로드 보안의 **런타임 판단** 보기에 런타임 이상 판단기(`{"step": "flagged", ...}` 모양의 JSON 줄을 남기는 것)가 파드 안 세션을 이상·심각으로 올린 기록을 보입니다: 단계와 점수, 이유(신호), 실행한 명령. 명령줄이 들어 있어 그 파드의 ‘로그 보기’ 권한이 있어야 보입니다. 최근 24시간(최대 7일), 2000줄까지 읽습니다. 채널에 들어온 알림 가운데 이름이 `RuntimeSession` 으로 시작하는 것과 그 조사 결과에는 이 보기로 가는 ‘판단 근거 보기’ 링크가 붙습니다 |
| backend | `HUBBLE_RELAY_ADDR` | 없음 | 있으면 격리된 파드의 경과에 Hubble Relay 에서 읽은 네트워크 흐름(연결, 막힌 연결과 막은 정책, HTTP·DNS)을 넣습니다 (예: `hubble-relay.kube-system.svc:80`). 파드 하나, 최대 6시간, 5000개까지 읽습니다. backend 가 Relay 의 4245 에 닿아야 합니다(`deploy/components/hubble` 의 NetworkPolicy). `GET /api/v1/network/flows` |
| backend | `FALCO_LOKI_SELECTOR` | 없음 | `LOKI_URL` 과 함께 있으면 격리된 파드의 경과와 재연에 Falco 의 JSON 경보(규칙, 명령줄, 부모, 파일)를 넣습니다. 경보의 `output_fields` 에 `k8s.ns.name`·`k8s.pod.name` 이 있어야 합니다. 파드 하나, 최대 6시간, 2000줄 |
| backend | `AUDIT_LOKI_SELECTOR` | 없음 | `LOKI_URL` 과 함께 있으면 격리된 파드의 경과와 재연에 쿠버네티스 감사 로그의 exec(누가, 명령, 출발 IP, 도구)를 넣습니다. 감사 정책이 `pods/exec` 를 Metadata 이상으로 남겨야 합니다. 파드 하나, 최대 6시간, 2000줄 |
| backend | `HUBBLE_LOKI_SELECTOR` | 없음 | `LOKI_URL` 과 함께 있으면 네트워크 흐름을 Relay 대신 Loki 에 모인 Hubble 흐름 내보내기에서 읽습니다 (지난 사건). 파드 이름이 든 줄만, 2000줄까지 |
| backend | `ISTIO_ACCESS_LOGS` | `false` | `true` 면 웹 요청 찾기가 `istio-proxy` 사이드카의 접근 로그도 읽습니다 |
| backend | `SECRET_KEY` | 없음 | 다시 꺼내 쓸 비밀(GitHub App 의 개인 키)을 DB 에 잠그는 열쇠. base64 로 적은 32바이트 (`openssl rand -base64 32`). 없으면 [저장소 연결](/kube-scope/guide/github-app/)이 꺼집니다. 바꾸면 다시 연결해야 합니다 |
| backend | `GITHUB_URL`, `GITHUB_API_URL` | `https://github.com`, `https://api.github.com` | GitHub Enterprise 를 쓸 때의 주소 |
| backend | `QUARANTINE_LABEL` | `kubescope.io/quarantine` | 워크로드 보안 › 격리된 파드가 찾는 라벨 하나. 근거·시각·원래 라벨은 같은 앞부분의 어노테이션에서 읽습니다. Helm 값 `quarantine.label` 이 agent 와 같은 값으로 채웁니다 |
| backend, live | `CLIENT_IP_HEADER` | 없음 | 감사 기록에 남길 접속 IP 의 헤더 (예: `X-Forwarded-For`). **믿을 수 있는 프록시가 덮어쓰는 헤더만** 쓰세요 |
| live | `NODE_SHELL_IMAGE` | 없음 | 있으면 [긴급 노드 셸](/kube-scope/operate/users/)을 켭니다. digest 로 고정한 이미지만 받습니다 (`busybox@sha256:…` 처럼, `nsenter` 와 `sh` 가 있어야 합니다). `deploy/components/node-shell` 을 함께 적용해야 합니다. Helm 은 `nodeShell.enabled`, `nodeShell.image` |
| live | `TERMINAL_IMAGE` | 없음 | 있으면 [kubectl 터미널](#kubectl-터미널)을 켭니다. digest 로 고정한 이미지만 받습니다. Helm 은 `terminal.enabled`, `terminal.image` |
| backend | `CHANNEL_ALERT_SILENT_HOURS` | `25` | 채널의 발생 중인 알림이 이 시간 동안 다시 오지 않으면 끝난 것으로 봅니다. Alertmanager 의 `repeat_interval` 보다 길게 둡니다. `0` 이면 보지 않습니다 |
| backend | `SIEM_NOTIFY_SEVERITY` | `medium` | 채널로 알릴 보안 경보의 가장 낮은 심각도 (`low`, `medium`, `high`, `critical`). 보안 관제의 규칙 탭에서 바꾸면 그 값이 앞섭니다 |
| backend | `SIEM_RETENTION_DAYS` | `90` | 보안 이벤트를 두는 날 수. `0` 이면 지우지 않습니다. 닫은 경보는 1년 동안 둡니다 |
| agent | `KUBESCOPE_EXTRA_RESOURCES` | `all` | 기본 종류 말고 더 볼 종류. 쉼표로 이름(`virtualservices.networking.istio.io` 처럼 `<복수형>.<그룹>`)을 적거나 `all`. `all` 은 [생태계 리소스](/kube-scope/guide/ecosystem/)의 렌즈도 모두 포함합니다. 없는 CRD 나 권한 없는 종류는 건너뜁니다 |
| agent | `KUBESCOPE_EXCLUDE_NAMESPACES` | `kube-public,kube-node-lease` | 지켜보지 않을 네임스페이스 |
| agent | `KUBESCOPE_QUARANTINE_LABELS` | `kubescope.io/quarantine` | 값이 `true` 면 격리로 보는 라벨 키 (쉼표로 여럿). 격리된 파드는 컨테이너가 멀쩡해도 오류(`Quarantined`)로 기록됩니다. `-` 면 끕니다. Helm 값 `quarantine.label` 이 채웁니다 |
| agent | `KUBESCOPE_EXCLUDE_RESOURCES` | `secrets` | 지켜보지 않을 종류. `secrets` 는 빼지 마세요 |
| agent | `KUBESCOPE_CATALOG` | `true` | 전체 종류 화면에 쓸, 모든 API 종류의 이름과 상태 열을 10분마다 읽습니다 |
| agent | `KUBESCOPE_CATALOG_EXCLUDE` | `reports.kyverno.io` | 전체 종류 화면에서 뺄 것 (`그룹` 이나 `그룹/리소스`) |
| agent | `KUBESCOPE_NODE_METRICS`, `KUBESCOPE_POD_METRICS` | `true` | 사용량 수집 (metrics-server 필요) |
| agent | `KUBESCOPE_LOG_LEVEL` | `info` | agent 의 로그 수준 |

기본값은 `deploy/base` 의 매니페스트(차트도 같습니다)에 적힌 값입니다. agent 의 수집 설정을 어떻게 고르는지는 [수집 대상 고르기](/kube-scope/guide/collection/)에, 로그인 설정은 [OIDC 로 로그인하기](/kube-scope/operate/users/#oidc-로-로그인하기)에 있습니다.

설정을 바꿀 때는 `deploy/base` 를 직접 고치기보다 `deploy/install/kustomization.yaml` 에 `patches` 를 더하는 편이 업그레이드할 때 편합니다. Helm 이라면 값 파일에 덮어쓸 값만 적습니다.

## kubectl 터미널

기본은 꺼져 있습니다. 켜면 네임스페이스 `kubescope-terminal` 과 그곳의 Pod 만 받는 정책, 네트워크 정책이 생깁니다. 0.3.0 차트에는 아직 없고 다음 릴리스부터 들어갑니다.

```yaml
terminal:
  enabled: true
  image: docker.io/alpine/k8s:1.35.0@sha256:<digest>   # kubectl 과 셸이 든 이미지
```

kustomize 로 설치했다면 `deploy/components/terminal` 을 더하고 live 에 `TERMINAL_IMAGE` 를 줍니다. `clusterResources: false` 로 설치했다면 `deploy/components/terminal/terminal.yaml` 을 따로 적용합니다.

여는 사람에게는 `terminal.kubectl` 과 명령마다 맞는 권한을 줍니다.

## 감사 기록의 보존

**감사 기록은 자동으로 지우지 않습니다.** `RETENTION_DAYS` 는 이벤트와 변경 이력만 정리합니다. 감사 기록에는 터미널에서 입력한 명령도 들어 있으니, 오래 두고 싶지 않다면 DB 에서 직접 정리하는 절차를 정해 두세요.
