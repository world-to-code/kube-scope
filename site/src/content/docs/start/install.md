---
title: "설치하기 (Helm)"
description: "필요한 것과 Helm 차트로 설치하기"
sidebar:
  order: 2
---

## 필요한 것

- 쿠버네티스 1.30 이상 (ValidatingAdmissionPolicy 를 씁니다)
- 기본 StorageClass (PostgreSQL 이 5Gi 를 씁니다)
- 인그레스 컨트롤러나 Gateway API, 그리고 TLS 인증서. 로그인 쿠키에 `Secure` 를 붙이므로 https 로 열어야 합니다. `http://localhost` 는 시험할 때만 됩니다.
- `kubectl` 1.27 이상 (`-k` 와 `--server-side` 를 씁니다). Helm 으로 설치한다면 Helm 3.8 이상 (OCI 레지스트리)
- 있으면 더 보이는 것: metrics-server(사용량), Prometheus Operator, External Secrets Operator, Cilium

## 설치 방법 고르기

방법은 셋이고, 어느 것으로 설치해도 같은 것이 깔립니다.

| 방법 | 언제 |
|---|---|
| **Helm (권장)** | 차트 하나로 클러스터 범위의 권한·정책, 비밀값, 부품을 한 번에 설치합니다. 이 페이지의 아래에서 설명합니다 |
| [kustomize](/kube-scope/start/kustomize/) | 클러스터 관리자와 앱 설치자가 나뉘어 있거나, 매니페스트를 직접 고쳐 쓰고 싶을 때 |
| [install.yaml](/kube-scope/start/install-yaml/) | Helm 도 kustomize 도 쓰지 않을 때. 릴리스에 첨부된 파일 하나로 설치합니다 |

설치가 끝나면 어느 방법이든 [설치한 뒤](/kube-scope/start/after-install/)의 첫 로그인으로 갑니다.

## Helm 으로 설치하기

차트는 OCI 레지스트리 `oci://ghcr.io/world-to-code/kube-scope/charts/kubescope` 에 있습니다. 차트의 버전마다 그때의 이미지 태그가 담겨 있어, 버전을 고정하면 같은 것이 깔립니다. 버전 목록은 [패키지 화면](https://github.com/world-to-code/kube-scope/pkgs/container/kube-scope%2Fcharts%2Fkubescope)에서 봅니다.

먼저 차트의 값과 설명을 받아 읽어 봅니다.

```sh
CHART=oci://ghcr.io/world-to-code/kube-scope/charts/kubescope
helm show values $CHART --version 0.3.0 > values-default.yaml
```

`values-default.yaml` 은 읽는 용도로만 두고, 기본값과 다르게 줄 값만 담은 `values.yaml` 을 따로 만듭니다. 기본값 전체를 넘기면, 업그레이드할 때 새 차트가 바꾼 기본값을 옛 값이 덮어 버립니다. 꼭 줄 값은 주소와 들어오는 길입니다.

```yaml
# values.yaml
publicUrl: https://kubescope.example.com   # 브라우저로 열 주소
ingress:
  className: nginx                         # 클러스터의 IngressClass
  tlsSecret: kubescope-tls                 # 인증서 Secret (cert-manager 라면 annotations 에 cluster-issuer)
```

Gateway API 를 쓴다면 `expose: gateway` 와 `gateway.parentRefs` 를, Cilium 이라면 `networkPolicy: cilium` 을 함께 줍니다.

무엇이 깔리는지 읽어 본 뒤 설치합니다.

```sh
helm template kubescope $CHART --version 0.3.0 -n kubescope -f values.yaml | less
helm install kubescope $CHART --version 0.3.0 -n kubescope --create-namespace -f values.yaml
```

저장소를 받아 `charts/kubescope` 로 설치해도 같습니다. 차트는 `deploy/` 의 kustomize 묶음에서 만들어지고 CI 가 둘이 같은지 확인하므로, kustomize 로 설치한 것과 결과가 같습니다 ([배포 방식](/kube-scope/design/packaging/)).

## 값

| 값 | 기본값 | 뜻 |
|---|---|---|
| `publicUrl` | `https://kubescope.example.com` | 브라우저가 여는 주소 (경로 없이) |
| `clusterId` | `default` | 이 클러스터의 이름. 여러 클러스터를 볼 때 화면에 나옵니다. 바꾸면 그 앞의 기록은 옛 이름으로 남습니다 |
| `ingest.remote.*` | 끔 | 다른 클러스터의 agent 를 받습니다. [여러 클러스터 보기](/kube-scope/guide/multicluster/) |
| `expose` | `ingress` | 들어오는 길. `ingress`, `gateway`, `none`(직접 만들 때) |
| `ingress.className`, `ingress.tlsSecret`, `ingress.annotations` | 빈 값, `kubescope-tls`, nginx 의 제한 시간 3600초 | `expose=ingress` 일 때. 인증서가 든 Secret 은 미리 만들거나 cert-manager 의 어노테이션을 `ingress.annotations` 에 넣습니다. 제한 시간은 터미널과 로그 이어보기가 끊기지 않게 하는 값입니다 |
| `gateway.parentRefs` | `my-gateway` (예시) | `expose=gateway` 일 때 HTTPRoute 가 붙을 Gateway. 꼭 자기 것으로 바꿉니다 |
| `networkPolicy` | `portable` | `portable`(어느 CNI 에서나, 포트로 좁힘) 또는 `cilium`(예약 신원으로 더 좁게) |
| `clusterResources` | `true` | 클러스터 범위의 역할·정책도 설치. 클러스터 관리자가 따로 적용한다면 `false` |
| `secrets.generate` | `true` | 비밀값 다섯 개를 만듭니다. 있으면 그대로 두고, `helm uninstall` 해도 남습니다. 직접 만들었다면 `false` |
| `postgres.storage` | `5Gi` | PostgreSQL 의 PVC 크기 |
| `backend.retentionDays` | `7` | 이벤트와 변경 이력을 두는 날 수 ([설정](/kube-scope/operate/configuration/)의 `RETENTION_DAYS`) |
| `prometheus.url` | 없음 | 48시간보다 앞의 사용량과 노드 사용 추이 ([설정](/kube-scope/operate/configuration/)의 `PROMETHEUS_URL`) |
| `prometheus.serviceMonitors` | `false` | Prometheus Operator 의 ServiceMonitor |
| `loki.url` | 없음 | Tetragon 이벤트나 런타임 판단기 로그가 쌓이는 Loki ([설정](/kube-scope/operate/configuration/)의 `LOKI_URL`) |
| `integrations.*` | 모두 꺼짐 | 클러스터에 있는 보안·네트워크 도구를 골라 켭니다: `tetragon`, `falco`, `audit`, `runtimeJudge`, `hubble`, `istio`. [선택 연동](/kube-scope/guide/integrations/)을 봅니다 |
| `mcp.clients` | `false` | 라벨 `kubescope.io/mcp-client: "true"` 인 Pod 가 `/mcp` 에 닿는 길을 엽니다. [AI 에이전트 잇기](/kube-scope/guide/mcp/) |
| `hooks.from` | 없음 | Alertmanager 나 챗봇이 `/hooks/` 에 닿는 길을 엽니다 (NetworkPolicy 의 `from`). [채널](/kube-scope/guide/channels/) |
| `github.egress` | 없음 | 저장소 연결(GitHub App)에서 backend 가 `api.github.com:443` 으로 나가는 길. `portable`(사설 대역만 빼고 443) 또는 `cilium`(이름으로만) |
| `extraObjects` | 없음 | 차트에 없는, 그 클러스터에만 있는 매니페스트를 그대로 더합니다 (예: External Secrets 의 ExternalSecret, 알림 규칙). 템플릿으로 풀지 않습니다 |
| `image.registry`, `image.tags.<부품>`, `image.postgres` | `ghcr.io/world-to-code/kube-scope`, 차트에 담긴 태그, `postgres:17-alpine` | 이미지를 사내 레지스트리로 옮겼을 때 바꿉니다. 태그는 부품(agent, backend, live, binder, web)마다 따로 줄 수 있습니다 |
| `clientIpHeader` | 없음 | 감사 기록에 남길 접속 IP 의 헤더 ([설정](/kube-scope/operate/configuration/)의 `CLIENT_IP_HEADER`) |
| `extraEnv.<부품>` | 없음 | agent, backend, live 에 더할 환경 변수. OIDC 설정과 agent 의 수집 설정을 여기에 넣습니다. 예: `{ backend: [{ name: USAGE_RETENTION_HOURS, value: "72" }] }` |

값의 전체 목록과 설명은 `charts/kubescope/values.yaml` 에 있습니다 (`helm show values` 로도 봅니다).

## 알아 둘 것

- 릴리스 네임스페이스는 `kubescope` 여야 합니다. 권한과 정책이 이 이름을 쓰므로, 다른 이름이면 설치가 거절됩니다.
- 네임스페이스는 Helm 이 만들기 때문에 Pod 보안 레이블은 설치한 뒤에 붙입니다. `helm install` 이 끝나면 붙일 명령이 나옵니다.
- 다음은 [설치한 뒤](/kube-scope/start/after-install/)입니다. 업그레이드와 삭제는 [업그레이드와 삭제](/kube-scope/operate/upgrade/)에 있습니다.
