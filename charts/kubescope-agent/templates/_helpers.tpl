{{/* 이미지: <registry>/<부품>:<태그>. (list . "agent") */}}
{{- define "kubescope.image" -}}
{{- $root := index . 0 -}}
{{- $name := index . 1 -}}
{{- $defaults := $root.Files.Get "zz-image-tags.yaml" | fromYaml -}}
{{- $tag := index $root.Values.image.tags $name | default (index $defaults $name) -}}
{{- if not $tag }}{{ fail (printf "%s 의 이미지 태그가 없다" $name) }}{{ end -}}
{{- printf "%s/%s:%s" $root.Values.image.registry $name $tag -}}
{{- end -}}

{{/* 부품마다 더하는 환경 변수. (list . "agent") */}}
{{- define "kubescope.extraEnv" -}}
{{- $root := index . 0 -}}
{{- $env := list -}}
{{- with ($root.Values.quarantine | default dict).label -}}
{{- $env = append $env (dict "name" "KUBESCOPE_QUARANTINE_LABELS" "value" .) -}}
{{- end -}}
{{- $env = concat $env (index $root.Values.extraEnv (index . 1) | default list) -}}
{{- if $env }}{{ toYaml $env }}{{ end -}}
{{- end -}}
