package live

import "strings"

// Masked 는 가린 값 대신 넣는 글이다. 이것이 든 객체를 그대로 적용하면 안 된다.
const Masked = "<가림>"

// 객체 전체의 사본이라 여기서 가린 값이 그대로 들어 있다. 리더 기록은 수시로 바뀐다 (에이전트도 싣지 않는다).
var droppedAnnotations = []string{
	"kubectl.kubernetes.io/last-applied-configuration",
	"control-plane.alpha.kubernetes.io/leader",
	"longhorn.io/last-applied-configmap",
}

// redact 는 비밀이 적혀 있을 수 있는 값을 가린다. obj 를 바꾸고 가린 수를 준다.
func redact(obj map[string]any) int {
	n := 0
	clean(obj)
	spec := child(obj, "spec")
	for _, pod := range []map[string]any{
		spec,                            // Pod
		child(spec, "template", "spec"), // 워크로드, Job
		child(spec, "jobTemplate", "spec", "template", "spec"), // CronJob
	} {
		for _, f := range []string{"containers", "initContainers", "ephemeralContainers"} {
			for _, c := range objects(pod[f]) {
				n += maskContainer(c)
			}
		}
		for _, v := range objects(pod["volumes"]) {
			n += maskMap(child(v, "csi"), "volumeAttributes") + maskMap(child(v, "flexVolume"), "options")
		}
	}
	// 워크로드가 만들 Pod 와 PVC 에도 메타데이터가 있다.
	clean(child(spec, "template"))
	clean(child(spec, "jobTemplate"))
	clean(child(spec, "jobTemplate", "spec", "template"))
	for _, v := range objects(spec["volumeClaimTemplates"]) {
		clean(v)
	}
	return n
}

func clean(obj map[string]any) {
	meta := child(obj, "metadata")
	delete(meta, "managedFields")
	annotations := child(meta, "annotations")
	for _, k := range droppedAnnotations {
		delete(annotations, k)
	}
}

func maskContainer(c map[string]any) int {
	n := maskList(c, "command") + maskList(c, "args")
	for _, e := range objects(c["env"]) {
		n += maskText(e, "value") // valueFrom 은 어디서 가져오는지일 뿐이라 남긴다
	}
	for _, h := range []map[string]any{
		child(c, "livenessProbe"), child(c, "readinessProbe"), child(c, "startupProbe"),
		child(c, "lifecycle", "postStart"), child(c, "lifecycle", "preStop"),
	} {
		n += maskList(child(h, "exec"), "command")
		get := child(h, "httpGet")
		for _, header := range objects(get["httpHeaders"]) {
			n += maskText(header, "value")
		}
		if path, _ := get["path"].(string); strings.Contains(path, "?") {
			get["path"] = path[:strings.Index(path, "?")+1] + Masked
			n++
		}
	}
	return n
}

func maskText(m map[string]any, key string) int {
	if v, ok := m[key].(string); !ok || v == "" {
		return 0
	}
	m[key] = Masked
	return 1
}

// maskList 는 몇 개인지도 알 수 없게 하나로 바꾼다.
func maskList(m map[string]any, key string) int {
	if v, ok := m[key].([]any); !ok || len(v) == 0 {
		return 0
	}
	m[key] = []any{Masked}
	return 1
}

func maskMap(m map[string]any, key string) int {
	values := child(m, key)
	for k := range values {
		values[k] = Masked
	}
	return len(values)
}

// child 는 없으면 nil 이다. nil 맵은 읽고 지울 수 있다. 쓰기는 값을 읽은 뒤에만 하므로 nil 에는 쓰지 않는다.
func child(m map[string]any, path ...string) map[string]any {
	for _, k := range path {
		m, _ = m[k].(map[string]any)
	}
	return m
}

func objects(v any) []map[string]any {
	list, _ := v.([]any)
	out := make([]map[string]any, 0, len(list))
	for _, x := range list {
		if m, ok := x.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}
