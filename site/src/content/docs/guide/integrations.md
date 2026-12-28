---
title: "선택 연동"
description: "Prometheus, Loki, Tetragon, Hubble, Istio 등"
sidebar:
  order: 4
---

KubeScope 는 쿠버네티스 API 만으로 돕니다. 보안·네트워크 도구는 있으면 골라 켜는 것이고, 없어도 기본 기록으로 돕니다.

## 도구 없이 보이는 것

- 파드 로그, 이벤트, 변경 이력, 재연
- KubeScope 터미널에서 친 명령과 터미널 이상 판단 (감사 기록). 격리된 파드의 경과와 재연의 보안 장면에도 들어갑니다
- 웹 서버 접근 로그에서 찾은 웹 요청 (격리 카드의 ‘파드 로그에서 웹 요청 찾기’)

## 골라 켜는 도구

클러스터에 있는 도구를 Helm 값 `integrations` 로 골라 켭니다. 런타임 보안은 Tetragon 과 Falco, 네트워크는 Hubble, 서비스 메시는 Istio 입니다. 켜지 않은 도구는 읽지 않고, 그 도구로 나가는 NetworkPolicy 도 만들지 않습니다.

화면의 **연결 › 연동** 에서 무엇이 켜졌는지, 클러스터에 설치돼 있지만(CRD 로 알아봄) 꺼진 것은 무엇인지, 켜면 무엇이 더 보이는지 봅니다.

| 값 | 필요한 것 | 켜면 더 보이는 것 |
|---|---|---|
| `integrations.tetragon.enabled`, `.lokiSelector` | Tetragon, 그 JSON 이벤트를 모으는 Loki (`loki.url`) | 터미널 밖(웹셸, 명령 주입, `kubectl exec`)의 실행과 정책이 막은 시도. 격리 경과와 재연의 보안 장면 |
| `integrations.falco.enabled`, `.lokiSelector` | Falco (`json_output: true`), 그 경보를 모으는 Loki | Falco 규칙에 걸린 실행·파일 접근 경보. 격리 경과와 재연의 보안 장면 (Tetragon 대신이나 함께) |
| `integrations.runtimeJudge.lokiSelector` | `{"step": "flagged", ...}` 줄을 남기는 런타임 이상 판단기와 Loki | 워크로드 보안 › 런타임 판단 |
| `integrations.hubble.enabled`, `.relay`, `.lokiSelector` | Cilium 과 Hubble Relay (서버 TLS 꺼짐, Cilium 기본값). 지난 사건까지 보려면 흐름 내보내기(`hubble.export`)를 Loki 로 모은 스트림 | 격리된 파드가 주고받은 연결, 막힌 연결과 막은 정책, L7 가시성이 켜져 있으면 HTTP·DNS 요청. Relay 는 노드마다 최근 흐름만 메모리에 두어(기본 4095개) 바쁜 클러스터에서는 몇 초~몇 분 전까지만 보입니다. `lokiSelector` 가 있으면 그쪽을 읽습니다 |
| `integrations.istio.enabled` | Istio 사이드카와 메시의 접근 로그 (`meshConfig.accessLogFile: /dev/stdout`) | 앱이 접근 로그를 남기지 않아도 사이드카(`istio-proxy`)의 접근 로그에서 웹 요청을 찾습니다 |

Cilium, Hubble, Tetragon 이 있는 클러스터라면 이렇게 켭니다.

```bash
helm upgrade --install kubescope ./charts/kubescope -n kubescope \
  --set loki.url=http://loki.monitoring.svc:3100 \
  --set integrations.tetragon.enabled=true \
  --set integrations.hubble.enabled=true
```

Tetragon, 런타임 판단기, Hubble 이 주는 명령줄, URL, DNS 이름은 로그와 같이 다뤄 그 파드의 **로그 보기** 권한이 있는 사람에게만 보입니다. Istio 사이드카 로그는 파드 로그와 같은 길(사용자 신원, 감사 기록)로 읽습니다.

kustomize 로 설치할 때는 `deploy/components/loki`, `deploy/components/hubble` 를 넣고 backend 에 환경 변수(`LOKI_URL`, `TETRAGON_LOKI_SELECTOR`, `FALCO_LOKI_SELECTOR`, `AUDIT_LOKI_SELECTOR`, `HUBBLE_LOKI_SELECTOR`, `RUNTIME_JUDGE_LOKI_SELECTOR`, `HUBBLE_RELAY_ADDR`, `ISTIO_ACCESS_LOGS`)를 줍니다.

## Hubble 의 지난 흐름 모으기

Hubble Relay 는 최근 흐름만 메모리에 둡니다. 지난 흐름을 보려면 Cilium 에서 흐름 내보내기를 켜고 로그 수집기(Alloy·Promtail·Fluent Bit 등)가 그 줄을 Loki 로 보내게 합니다. 흐름이 많은 클러스터라면 집계로 줄이는 것이 좋습니다. 아래는 Cilium 1.16 이상의 동적 내보내기로 cilium-agent 의 표준 출력에 남기는 예입니다.

```yaml
# Cilium Helm 값
hubble:
  export:
    dynamic:
      enabled: true
      config:
        content:
          - name: kubescope
            filePath: stdout            # cilium-agent 로그로 → 수집기 → Loki
            aggregationInterval: "60s"  # 같은 상대·포트·판정을 1분에 한 줄로 (줄마다 aggregate 개수)
            fieldAggregate: [verdict, drop_reason_desc, traffic_direction, is_reply, IP.source, IP.destination,
              l4.TCP.destination_port, l4.UDP.destination_port, source.namespace, source.pod_name, source.workloads,
              destination.namespace, destination.pod_name, destination.workloads, destination_names,
              l7.type, l7.http.method, l7.http.url, l7.http.code, l7.dns.query, egress_denied_by, ingress_denied_by]
            includeFilters:             # 새 연결의 정책 판정, 막힘, L7 만
              - event_type: [{ type: 5 }]
              - event_type: [{ type: 1 }]
              - event_type: [{ type: 129 }]
```

그리고 KubeScope 에 `integrations.hubble.lokiSelector: '{namespace="kube-system", container="cilium-agent"}'` 를 줍니다. 처음 켤 때 cilium-agent 가 한 번 다시 뜹니다. 그 뒤의 거르개·집계 변경은 ConfigMap `cilium-flowlog-config` 만 바뀌어 재시작이 없습니다.

## 쿠버네티스 감사 로그

감사 로그(`integrations.audit`)는 KubeScope 밖에서 파드에 들어간 exec 를 누가, 어떤 도구로, 어느 IP 에서 했는지 보여 줍니다. Tetragon·Falco 가 있으면 "컨테이너 밖에서 셸이 열렸다" 까지는 이미 보이고, 감사 로그는 그 사람이 누구인지를 더합니다. 보안 도구가 없는 클러스터라면 exec 를 볼 유일한 길입니다.

1. API 서버에 감사 정책을 줍니다. exec 만 남기면 양이 아주 적습니다.

   ```yaml
   # /etc/kubernetes/audit-policy.yaml
   apiVersion: audit.k8s.io/v1
   kind: Policy
   omitStages: [RequestReceived]
   rules:
     - level: Metadata              # 명령은 requestURI 의 command= 에 있다. 본문(Request)은 필요 없다
       resources: [{ group: "", resources: [pods/exec, pods/attach] }]
     - level: None                  # 나머지는 남기지 않는다 (다른 용도로 감사가 필요하면 위에 규칙을 더한다)
   ```

   kubeadm 이면 `/etc/kubernetes/manifests/kube-apiserver.yaml` 에 `--audit-policy-file=/etc/kubernetes/audit-policy.yaml`, `--audit-log-path=/var/log/kubernetes/audit/audit.log`, `--audit-log-maxsize=100`, `--audit-log-maxbackup=3` 와 두 경로의 hostPath 마운트를 더합니다 (저장하면 kubelet 이 API 서버를 다시 띄웁니다). 관리형(EKS·GKE·AKS)은 각 클라우드의 감사 로그 내보내기를 켜고 그 줄을 Loki 로 보냅니다.
2. 로그 수집기가 컨트롤 플레인 노드의 `/var/log/kubernetes/audit/*.log` 를 Loki 로 보냅니다. 아래는 Grafana Alloy 의 예이고, 컨트롤 플레인 노드에서 그 폴더를 hostPath 로 읽기 전용 마운트합니다.

   ```alloy
   local.file_match "audit" { path_targets = [{ "__path__" = "/var/log/kubernetes/audit/*.log", job = "kubernetes-audit" }] }
   loki.source.file "audit" {
     targets    = local.file_match.audit.targets
     forward_to = [loki.write.default.receiver]
   }
   ```
3. KubeScope 값: `integrations.audit.enabled: true`, `integrations.audit.lokiSelector: '{job="kubernetes-audit"}'`. 연결 › 연동 화면에서 켜짐으로 보이면 됩니다.

감사 줄은 API 서버가 남긴 것이라 파드 안에서 지울 수 없습니다. KubeScope 는 거절된 요청(4xx·5xx)을 빼고, 한 요청이 단계마다 남긴 여러 줄은 하나로 칩니다.

## 0.2.0 보다 앞의 차트에서 올릴 때

예전에는 `loki.url` 만 주면 Tetragon 을 읽었습니다. 지금은 `integrations.tetragon.enabled=true` 를 함께 줘야 합니다. `loki.tetragonSelector` 는 `integrations.tetragon.lokiSelector` 로 옮겼습니다.
