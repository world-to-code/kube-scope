{{/* 이미지: <registry>/<부품>:<태그>. postgres 는 따로 정한 이미지 그대로. (list . "부품") */}}
{{- define "kubescope.image" -}}
{{- $root := index . 0 -}}
{{- $name := index . 1 -}}
{{- if eq $name "postgres" -}}
{{- $root.Values.image.postgres -}}
{{- else -}}
{{- $defaults := $root.Files.Get "zz-image-tags.yaml" | fromYaml -}}
{{- $tag := index $root.Values.image.tags $name | default (index $defaults $name) -}}
{{- if not $tag }}{{ fail (printf "%s 의 이미지 태그가 없다" $name) }}{{ end -}}
{{- printf "%s/%s:%s" $root.Values.image.registry $name $tag -}}
{{- end -}}
{{- end -}}

{{/* 부품마다 더하는 환경 변수. (list . "backend") */}}
{{- define "kubescope.extraEnv" -}}
{{- $root := index . 0 -}}
{{- $name := index . 1 -}}
{{- $env := list -}}
{{- if and (ne $name "agent") $root.Values.clientIpHeader -}}
{{- $env = append $env (dict "name" "CLIENT_IP_HEADER" "value" $root.Values.clientIpHeader) -}}
{{- end -}}
{{- if and (has $name (list "backend" "live")) (ne $root.Values.clusterId "default") -}}
{{- $env = append $env (dict "name" "CLUSTER_ID" "value" $root.Values.clusterId) -}}
{{- end -}}
{{- if and (eq $name "live") $root.Values.nodeShell.enabled -}}
{{- $env = append $env (dict "name" "NODE_SHELL_IMAGE" "value" $root.Values.nodeShell.image) -}}
{{- end -}}
{{- if and (eq $name "live") $root.Values.terminal.enabled -}}
{{- $env = append $env (dict "name" "TERMINAL_IMAGE" "value" $root.Values.terminal.image) -}}
{{- $env = append $env (dict "name" "TERMINAL_PROXY_URL" "value" (printf "https://live.%s.svc:8443" $root.Release.Namespace)) -}}
{{- end -}}
{{- if and (eq $name "backend") $root.Values.prometheus.url -}}
{{- $env = append $env (dict "name" "PROMETHEUS_URL" "value" $root.Values.prometheus.url) -}}
{{- end -}}
{{- $q := ($root.Values.quarantine | default dict).label -}}
{{- if and $q (eq $name "agent") -}}
{{- $env = append $env (dict "name" "KUBESCOPE_QUARANTINE_LABELS" "value" $q) -}}
{{- end -}}
{{- if and $q (eq $name "backend") -}}
{{- $env = append $env (dict "name" "QUARANTINE_LABEL" "value" $q) -}}
{{- end -}}
{{- $int := $root.Values.integrations -}}
{{- if and (eq $name "backend") $root.Values.loki.url -}}
{{- $env = append $env (dict "name" "LOKI_URL" "value" $root.Values.loki.url) -}}
{{- if $int.tetragon.enabled -}}
{{- $env = append $env (dict "name" "TETRAGON_LOKI_SELECTOR" "value" $int.tetragon.lokiSelector) -}}
{{- end -}}
{{- if $int.falco.enabled -}}
{{- $env = append $env (dict "name" "FALCO_LOKI_SELECTOR" "value" $int.falco.lokiSelector) -}}
{{- end -}}
{{- if $int.audit.enabled -}}
{{- $env = append $env (dict "name" "AUDIT_LOKI_SELECTOR" "value" $int.audit.lokiSelector) -}}
{{- end -}}
{{- if $int.runtimeJudge.lokiSelector -}}
{{- $env = append $env (dict "name" "RUNTIME_JUDGE_LOKI_SELECTOR" "value" $int.runtimeJudge.lokiSelector) -}}
{{- end -}}
{{- end -}}
{{- if and (eq $name "backend") $int.hubble.enabled $int.hubble.relay -}}
{{- $env = append $env (dict "name" "HUBBLE_RELAY_ADDR" "value" $int.hubble.relay) -}}
{{- end -}}
{{- if and (eq $name "backend") $int.hubble.enabled $int.hubble.lokiSelector $root.Values.loki.url -}}
{{- $env = append $env (dict "name" "HUBBLE_LOKI_SELECTOR" "value" $int.hubble.lokiSelector) -}}
{{- end -}}
{{- if and (eq $name "backend") $int.istio.enabled -}}
{{- $env = append $env (dict "name" "ISTIO_ACCESS_LOGS" "value" "true") -}}
{{- end -}}
{{- $env = concat $env (index $root.Values.extraEnv $name | default list) -}}
{{- if $env }}{{ toYaml $env }}{{ end -}}
{{- end -}}

{{/* 주소의 호스트 이름 */}}
{{- define "kubescope.host" -}}
{{- (urlParse .Values.publicUrl).host | splitList ":" | first -}}
{{- end -}}
