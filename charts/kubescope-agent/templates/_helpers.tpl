{{/*
Expand the name of the chart.
*/}}
{{- define "kubescope-agent.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
Truncate at 63 characters because some Kubernetes name fields have that limit.
*/}}
{{- define "kubescope-agent.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Create chart label value: "<chart-name>-<chart-version>".
*/}}
{{- define "kubescope-agent.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels applied to every resource.
*/}}
{{- define "kubescope-agent.labels" -}}
helm.sh/chart: {{ include "kubescope-agent.chart" . }}
{{ include "kubescope-agent.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
Selector labels — stable across upgrades (used in matchLabels).
*/}}
{{- define "kubescope-agent.selectorLabels" -}}
app.kubernetes.io/name: {{ include "kubescope-agent.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: agent
{{- end }}

{{/*
ServiceAccount name.
*/}}
{{- define "kubescope-agent.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "kubescope-agent.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{/*
Target namespace — either the chart-managed namespace or the release namespace.
*/}}
{{- define "kubescope-agent.namespace" -}}
{{- if .Values.namespace.create }}
{{- .Values.namespace.name }}
{{- else }}
{{- .Release.Namespace }}
{{- end }}
{{- end }}

{{/*
ClusterRole name — cluster-scoped, so must be globally unique.
*/}}
{{- define "kubescope-agent.clusterRoleName" -}}
{{- printf "kubescope-agent:%s" (include "kubescope-agent.fullname" .) | trunc 253 | trimSuffix "-" }}
{{- end }}

{{/*
Resolve effective buffer.maxRecords from clusterSize profile or explicit override.
Profiles (per AGENT.md §9):
  small  → 10 000
  medium → 50 000
  large  → 200 000
*/}}
{{- define "kubescope-agent.bufferMaxRecords" -}}
{{- if gt (.Values.buffer.maxRecords | int) 0 -}}
{{- .Values.buffer.maxRecords -}}
{{- else if eq .Values.clusterSize "large" -}}
200000
{{- else if eq .Values.clusterSize "medium" -}}
50000
{{- else -}}
10000
{{- end -}}
{{- end }}

{{/*
Resolve effective flush.intervalSeconds from clusterSize profile or explicit override.
Profiles: small → 5s, medium → 5s, large → 5s (same threshold, larger batch).
*/}}
{{- define "kubescope-agent.flushIntervalSeconds" -}}
{{- if gt (.Values.flush.intervalSeconds | int) 0 -}}
{{- .Values.flush.intervalSeconds -}}
{{- else -}}
5
{{- end -}}
{{- end }}

{{/*
Resolve effective flush.maxRecords from clusterSize profile or explicit override.
Profiles (per AGENT.md §9): small → 500, medium → 500, large → 1000.
*/}}
{{- define "kubescope-agent.flushMaxRecords" -}}
{{- if gt (.Values.flush.maxRecords | int) 0 -}}
{{- .Values.flush.maxRecords -}}
{{- else if eq .Values.clusterSize "large" -}}
1000
{{- else -}}
500
{{- end -}}
{{- end }}

{{/*
Resolve effective flush.maxBytes from clusterSize profile or explicit override.
Profiles: small → 2097152 (2 MiB), medium → 4194304 (4 MiB), large → 8388608 (8 MiB).
Always renders as a decimal integer string (avoids scientific notation for large values).
*/}}
{{- define "kubescope-agent.flushMaxBytes" -}}
{{- if gt (.Values.flush.maxBytes | int) 0 -}}
{{- .Values.flush.maxBytes | int -}}
{{- else if eq .Values.clusterSize "large" -}}
8388608
{{- else if eq .Values.clusterSize "medium" -}}
4194304
{{- else -}}
2097152
{{- end -}}
{{- end }}

{{/*
Resolve effective resource requests / limits from clusterSize profile or explicit override.
Returns a resources: block ready to embed under a container spec.
Profiles (per AGENT.md §9):
  small  → 100m/256Mi requests, 500m/512Mi limits
  medium → 250m/512Mi requests, 1000m/1Gi limits
  large  → 500m/1Gi requests, 2000m/2Gi limits
Individual resources.* values override the profile when non-empty.
*/}}
{{- define "kubescope-agent.resources" -}}
{{- $cpu_req := .Values.resources.requests.cpu }}
{{- $mem_req := .Values.resources.requests.memory }}
{{- $cpu_lim := .Values.resources.limits.cpu }}
{{- $mem_lim := .Values.resources.limits.memory }}
{{- if eq .Values.clusterSize "large" }}
{{- $cpu_req = default "500m" $cpu_req }}
{{- $mem_req = default "1Gi" $mem_req }}
{{- $cpu_lim = default "2000m" $cpu_lim }}
{{- $mem_lim = default "2Gi" $mem_lim }}
{{- else if eq .Values.clusterSize "medium" }}
{{- $cpu_req = default "250m" $cpu_req }}
{{- $mem_req = default "512Mi" $mem_req }}
{{- $cpu_lim = default "1000m" $cpu_lim }}
{{- $mem_lim = default "1Gi" $mem_lim }}
{{- else }}
{{- $cpu_req = default "100m" $cpu_req }}
{{- $mem_req = default "256Mi" $mem_req }}
{{- $cpu_lim = default "500m" $cpu_lim }}
{{- $mem_lim = default "512Mi" $mem_lim }}
{{- end }}
requests:
  cpu: {{ $cpu_req | quote }}
  memory: {{ $mem_req | quote }}
limits:
  cpu: {{ $cpu_lim | quote }}
  memory: {{ $mem_lim | quote }}
{{- end }}
