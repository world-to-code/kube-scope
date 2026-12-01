package normalizer

import (
	"sort"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// 상세 화면에 보여 줄 설정. 정한 필드만 하나씩 옮긴다.
// env, command, args, 마운트 경로, 프로브의 exec 명령과 HTTP 헤더, Secret 의 이름은 읽지 않는다 (비밀이 섞일 수 있다).

const (
	maxEndpointDetails = 50
	maxPorts           = 30
	maxVolumes         = 40
)

// copyScalars 는 from 의 단순 값(문자열, 숫자, 참/거짓) 중 정한 것만 to 로 옮긴다. 객체와 배열은 옮기지 않는다.
func copyScalars(to, from map[string]interface{}, fields ...string) {
	for _, f := range fields {
		switch v := from[f].(type) {
		case string:
			if v != "" {
				to[f] = v
			}
		case bool, int64, float64:
			to[f] = v
		}
	}
}

func child(m map[string]interface{}, path ...string) map[string]interface{} {
	for _, p := range path {
		next, ok := m[p].(map[string]interface{})
		if !ok {
			return map[string]interface{}{}
		}
		m = next
	}
	return m
}

func objectsIn(v interface{}) []map[string]interface{} {
	items, _ := v.([]interface{})
	out := make([]map[string]interface{}, 0, len(items))
	for _, it := range items {
		if m, ok := it.(map[string]interface{}); ok {
			out = append(out, m)
		}
	}
	return out
}

// textList 는 문자열 배열만 옮긴다.
func textList(v interface{}, max int) []interface{} {
	items, _ := v.([]interface{})
	var out []interface{}
	for _, it := range items {
		if s, ok := it.(string); ok && s != "" && len(out) < max {
			out = append(out, s)
		}
	}
	return out
}

func setList(to map[string]interface{}, key string, v []interface{}) {
	if len(v) > 0 {
		to[key] = v
	}
}

func setMap(to map[string]interface{}, key string, v map[string]interface{}) {
	if len(v) > 0 {
		to[key] = v
	}
}

func portList(v interface{}, fields ...string) []interface{} {
	var out []interface{}
	for _, p := range objectsIn(v) {
		e := map[string]interface{}{}
		copyScalars(e, p, fields...)
		if len(e) > 0 && len(out) < maxPorts {
			out = append(out, e)
		}
	}
	return out
}

// valuesOf 는 요청·제한처럼 이름 → 수량인 것만 옮긴다.
func valuesOf(v interface{}) map[string]interface{} {
	m, _ := v.(map[string]interface{})
	out := map[string]interface{}{}
	for k, q := range m {
		switch q.(type) {
		case string, int64, float64:
			out[k] = q
		}
	}
	return out
}

// probeOf 는 상태 검사의 방식과 간격이다. 명령과 헤더는 읽지 않는다.
func probeOf(p map[string]interface{}) map[string]interface{} {
	if len(p) == 0 {
		return nil
	}
	out := map[string]interface{}{}
	copyScalars(out, p, "initialDelaySeconds", "periodSeconds", "timeoutSeconds", "successThreshold", "failureThreshold")
	for _, how := range []string{"httpGet", "tcpSocket", "grpc", "exec"} {
		h, ok := p[how].(map[string]interface{})
		if !ok {
			continue
		}
		out["type"] = how
		if how != "exec" {
			copyScalars(out, h, "port", "scheme")
		}
		if how == "httpGet" {
			if path, ok := h["path"].(string); ok {
				out["path"] = withoutQuery(path) // 쿼리에 토큰을 넣기도 한다
			}
		}
	}
	return out
}

func withoutQuery(path string) string {
	for i, c := range path {
		if c == '?' || c == '#' {
			return path[:i]
		}
	}
	return path
}

// describeContainer 는 컨테이너의 포트와 상태 검사다. 이미지와 자원은 부르는 쪽이 넣는다.
func describeContainer(to, c map[string]interface{}) {
	copyScalars(to, c, "imagePullPolicy", "restartPolicy")
	setList(to, "ports", portList(c["ports"], "name", "containerPort", "hostPort", "protocol"))
	for _, p := range []string{"livenessProbe", "readinessProbe", "startupProbe"} {
		setMap(to, p, probeOf(child(c, p)))
	}
}

// volumesOf 는 정한 종류의 볼륨만 남긴다. ConfigMap 과 PVC 는 이름도 남긴다 (관계에 이미 쓴다).
// Secret, projected, csi 같은 나머지는 볼륨 이름이 Secret 이름과 같은 일이 많아 수만 센다.
func volumesOf(v interface{}) (out []interface{}, others int64) {
	for _, vol := range objectsIn(v) {
		e := map[string]interface{}{}
		for _, typ := range []string{"configMap", "persistentVolumeClaim", "emptyDir", "hostPath", "ephemeral", "downwardAPI"} {
			m, ok := vol[typ].(map[string]interface{})
			if !ok {
				continue
			}
			e["type"] = typ
			switch typ {
			case "configMap":
				if n, ok := m["name"].(string); ok {
					e["source"] = n
				}
			case "persistentVolumeClaim":
				if n, ok := m["claimName"].(string); ok {
					e["source"] = n
				}
			case "emptyDir":
				copyScalars(e, m, "medium", "sizeLimit")
			case "hostPath":
				copyScalars(e, m, "path")
			}
			break
		}
		if len(e) == 0 || len(out) == maxVolumes {
			others++
			continue
		}
		out = append(out, e)
	}
	return out, others
}

func podSpecDetail(to, spec map[string]interface{}) {
	vols, others := volumesOf(spec["volumes"])
	setList(to, "volumes", vols)
	if others > 0 {
		to["otherVolumes"] = others
	}
	copyScalars(to, spec, "restartPolicy", "terminationGracePeriodSeconds", "dnsPolicy", "hostNetwork")
}

func containersOf(v interface{}) []interface{} {
	var out []interface{}
	for _, c := range objectsIn(v) {
		if len(out) == maxPodContainers {
			break
		}
		e := map[string]interface{}{}
		copyScalars(e, c, "name", "image")
		res := map[string]interface{}{}
		for _, k := range []string{"requests", "limits"} {
			setMap(res, k, valuesOf(child(c, "resources")[k]))
		}
		setMap(e, "resources", res)
		describeContainer(e, c)
		out = append(out, e)
	}
	return out
}

func selectorOf(v interface{}) map[string]interface{} {
	sel, _ := v.(map[string]interface{})
	out := map[string]interface{}{}
	setMap(out, "matchLabels", valuesOf(sel["matchLabels"]))
	var exprs []interface{}
	for _, x := range objectsIn(sel["matchExpressions"]) {
		e := map[string]interface{}{}
		copyScalars(e, x, "key", "operator")
		setList(e, "values", textList(x["values"], maxPorts))
		exprs = append(exprs, e)
	}
	setList(out, "matchExpressions", exprs)
	return out
}

// templateOf 는 워크로드가 만들 Pod 의 모습이다.
func templateOf(tmpl map[string]interface{}) map[string]interface{} {
	spec := child(tmpl, "spec")
	out := map[string]interface{}{}
	podSpecDetail(out, spec)
	copyScalars(out, spec, "serviceAccountName", "priorityClassName")
	setList(out, "containers", containersOf(spec["containers"]))
	setList(out, "initContainers", containersOf(spec["initContainers"]))
	return out
}

func strategyOf(v interface{}) map[string]interface{} {
	m, _ := v.(map[string]interface{})
	out := map[string]interface{}{}
	copyScalars(out, m, "type")
	copyScalars(out, child(m, "rollingUpdate"), "maxSurge", "maxUnavailable", "partition")
	return out
}

// describeDetail 은 종류마다의 설정을 기존 추출 결과에 더한다. 이미 있는 필드는 바꾸지 않는다.
func describeDetail(gvr schema.GroupVersionResource, obj *unstructured.Unstructured, result map[string]interface{}) {
	switch gvr.Group {
	case "", "apps", "batch", "discovery.k8s.io":
	default:
		return // 이름만 같은 CRD
	}
	raw := obj.Object
	from, live := child(raw, "spec"), child(raw, "status")
	spec, status := map[string]interface{}{}, map[string]interface{}{}

	switch gvr.Resource {
	case "deployments", "replicasets", "statefulsets", "daemonsets":
		copyScalars(spec, from, "minReadySeconds", "revisionHistoryLimit", "progressDeadlineSeconds", "paused", "serviceName", "podManagementPolicy")
		setMap(spec, "selector", selectorOf(from["selector"]))
		strategy := from["strategy"]
		if strategy == nil {
			strategy = from["updateStrategy"]
		}
		setMap(spec, "strategy", strategyOf(strategy))
		setMap(spec, "template", templateOf(child(from, "template")))
		var claims []interface{}
		for _, t := range objectsIn(from["volumeClaimTemplates"]) {
			e := map[string]interface{}{}
			copyScalars(e, child(t, "metadata"), "name")
			copyScalars(e, child(t, "spec"), "storageClassName")
			copyScalars(e, child(t, "spec", "resources", "requests"), "storage")
			setList(e, "accessModes", textList(child(t, "spec")["accessModes"], 4))
			claims = append(claims, e)
		}
		setList(spec, "volumeClaimTemplates", claims)
		if rev := obj.GetAnnotations()["deployment.kubernetes.io/revision"]; rev != "" {
			status["revision"] = rev
		}
		copyScalars(status, live, "currentRevision", "updateRevision", "unavailableReplicas")
	case "pods":
		podSpecDetail(spec, from)
		setList(spec, "initContainers", containersOf(from["initContainers"]))
		// 기존 컨테이너 목록(이미지, 자원)에 나머지를 더한다.
		byName := map[string]map[string]interface{}{}
		for _, c := range objectsIn(from["containers"]) {
			name, _ := c["name"].(string)
			byName[name] = c
		}
		if cs, ok := child(result, "spec")["containers"].([]interface{}); ok {
			for _, c := range objectsIn(cs) {
				name, _ := c["name"].(string)
				describeContainer(c, byName[name])
			}
		}
	case "jobs":
		copyScalars(spec, from, "completions", "parallelism", "backoffLimit", "activeDeadlineSeconds", "ttlSecondsAfterFinished", "suspend", "completionMode")
		setMap(spec, "template", templateOf(child(from, "template")))
		copyScalars(status, live, "startTime")
	case "cronjobs":
		copyScalars(spec, from, "schedule", "timeZone", "concurrencyPolicy", "suspend", "startingDeadlineSeconds", "successfulJobsHistoryLimit", "failedJobsHistoryLimit")
		setMap(spec, "template", templateOf(child(from, "jobTemplate", "spec", "template")))
	case "services":
		setList(spec, "ports", portList(from["ports"], "name", "protocol", "port", "targetPort", "nodePort", "appProtocol"))
		copyScalars(spec, from, "externalName", "sessionAffinity", "externalTrafficPolicy", "internalTrafficPolicy", "ipFamilyPolicy", "publishNotReadyAddresses", "loadBalancerClass")
		setList(spec, "clusterIPs", textList(from["clusterIPs"], 4))
		setList(spec, "externalIPs", textList(from["externalIPs"], maxPorts))
		var lb []interface{}
		for _, in := range objectsIn(child(live, "loadBalancer")["ingress"]) {
			e := map[string]interface{}{}
			copyScalars(e, in, "ip", "hostname")
			lb = append(lb, e)
		}
		setList(status, "loadBalancer", lb)
	case "endpointslices":
		copyScalars(result, raw, "addressType")
		setList(result, "ports", portList(raw["ports"], "name", "port", "protocol", "appProtocol"))
		var eps []map[string]interface{}
		for _, ep := range objectsIn(raw["endpoints"]) {
			e := map[string]interface{}{}
			copyScalars(e, ep, "nodeName", "zone", "hostname")
			setList(e, "addresses", textList(ep["addresses"], 4))
			copyScalars(e, child(ep, "conditions"), "ready", "serving", "terminating")
			endpointTarget(e, ep)
			eps = append(eps, e)
		}
		setEndpoints(result, eps)
	case "endpoints":
		var eps []map[string]interface{}
		var ports []interface{}
		for _, sub := range objectsIn(raw["subsets"]) {
			ports = append(ports, portList(sub["ports"], "name", "port", "protocol", "appProtocol")...)
			for _, field := range []string{"addresses", "notReadyAddresses"} { // 순서를 정해 둔다
				for _, a := range objectsIn(sub[field]) {
					e := map[string]interface{}{"ready": field == "addresses"}
					copyScalars(e, a, "nodeName", "hostname")
					if ip, ok := a["ip"].(string); ok {
						e["addresses"] = []interface{}{ip}
					}
					endpointTarget(e, a)
					eps = append(eps, e)
				}
			}
		}
		if len(ports) > maxPorts {
			ports = ports[:maxPorts]
		}
		setList(result, "ports", ports)
		setEndpoints(result, eps)
	case "persistentvolumeclaims":
		copyScalars(spec, from, "volumeMode")
		copyScalars(spec, child(from, "resources", "requests"), "storage")
		setList(spec, "accessModes", textList(from["accessModes"], 4))
		copyScalars(status, child(live, "capacity"), "storage")
	case "persistentvolumes":
		// 드라이버의 volumeAttributes 와 Secret 참조는 읽지 않는다.
		copyScalars(spec, from, "persistentVolumeReclaimPolicy", "volumeMode")
		copyScalars(spec, child(from, "capacity"), "storage")
		setList(spec, "accessModes", textList(from["accessModes"], 4))
		copyScalars(spec, child(from, "csi"), "driver")
	default:
		return
	}
	for key, add := range map[string]map[string]interface{}{"spec": spec, "status": status} {
		if len(add) == 0 {
			continue
		}
		have, ok := result[key].(map[string]interface{})
		if !ok {
			result[key] = add
			continue
		}
		for k, v := range add {
			if _, taken := have[k]; !taken {
				have[k] = v
			}
		}
	}
}

func endpointTarget(to, ep map[string]interface{}) {
	ref := map[string]interface{}{}
	copyScalars(ref, child(ep, "targetRef"), "kind", "namespace", "name", "uid")
	setMap(to, "target", ref)
}

// setEndpoints 는 순서만 바뀐 것을 새 기록으로 만들지 않게 첫 주소로 정렬해 넣는다.
func setEndpoints(result map[string]interface{}, eps []map[string]interface{}) {
	first := func(e map[string]interface{}) string {
		if a, ok := e["addresses"].([]interface{}); ok && len(a) > 0 {
			s, _ := a[0].(string)
			return s
		}
		return ""
	}
	sort.SliceStable(eps, func(i, j int) bool { return first(eps[i]) < first(eps[j]) })
	out := make([]interface{}, 0, min(len(eps), maxEndpointDetails))
	for _, e := range eps[:min(len(eps), maxEndpointDetails)] {
		out = append(out, e)
	}
	setList(result, "endpoints", out)
	if len(eps) > len(out) {
		result["endpointsOmitted"] = int64(len(eps) - len(out))
	}
}

// extractAll 은 판정에 쓰는 필드에 상세를 더한 것이다. 변경 감지도 이것으로 한다.
func extractAll(gvr schema.GroupVersionResource, extractor extractorFn, obj *unstructured.Unstructured) map[string]interface{} {
	fields := extractor(obj)
	if fields == nil {
		fields = map[string]interface{}{}
	}
	describeDetail(gvr, obj, fields)
	return fields
}
