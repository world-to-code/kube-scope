package normalizer

import (
	"maps"
	"slices"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// extractScheduling 은 스케줄러가 보는 Pod 전체의 요청량과, 백엔드가 계산하지 않는 조건이 있는지를 싣는다.
// 요청량을 하나라도 읽지 못하면 싣지 않는다. 틀린 값보다 "모름" 이 낫다.
func extractScheduling(raw map[string]interface{}) map[string]interface{} {
	out := map[string]interface{}{}
	if req, ok := podRequests(raw); ok {
		text := make(map[string]interface{}, len(req))
		for name, q := range req {
			text[string(name)] = q.String()
		}
		out["requests"] = text
	}
	for _, f := range []string{"resourceClaims", "schedulingGates"} {
		if v, ok, _ := unstructured.NestedSlice(raw, "spec", f); ok && len(v) > 0 {
			out[f] = true
		}
	}
	spread, _, _ := unstructured.NestedSlice(raw, "spec", "topologySpreadConstraints")
	for _, c := range spread {
		if m, ok := c.(map[string]interface{}); ok && m["whenUnsatisfiable"] == "DoNotSchedule" {
			out["topologySpread"] = true
		}
	}
	for _, f := range []string{"containers", "initContainers"} {
		cs, _, _ := unstructured.NestedSlice(raw, "spec", f)
		for _, c := range cs {
			m, _ := c.(map[string]interface{})
			ports, _, _ := unstructured.NestedSlice(m, "ports")
			for _, p := range ports {
				if v, ok := p.(map[string]interface{}); ok && v["hostPort"] != nil {
					out["hostPorts"] = true
				}
			}
		}
	}
	return out
}

// podRequests 는 쿠버네티스와 같은 방식으로 요청량을 구한다: 함께 도는 컨테이너(사이드카 포함)의 합과
// 초기화 단계의 최댓값 중 큰 값에, Pod 단위 요청을 적용하고 overhead 를 더한다.
func podRequests(raw map[string]interface{}) (corev1.ResourceList, bool) {
	total, sidecars, peak := corev1.ResourceList{}, corev1.ResourceList{}, corev1.ResourceList{}
	cs, _, err := unstructured.NestedSlice(raw, "spec", "containers")
	if err != nil {
		return nil, false
	}
	for _, c := range cs {
		req, ok := quantities(c, "resources", "requests")
		if !ok {
			return nil, false
		}
		add(total, req)
	}
	inits, _, err := unstructured.NestedSlice(raw, "spec", "initContainers")
	if err != nil {
		return nil, false
	}
	for _, c := range inits {
		req, ok := quantities(c, "resources", "requests")
		if !ok {
			return nil, false
		}
		if c.(map[string]interface{})["restartPolicy"] == "Always" { // quantities 가 map 인 것을 확인했다
			add(sidecars, req)
			add(total, req)
			raise(peak, sidecars)
			continue
		}
		add(req, sidecars)
		raise(peak, req)
	}
	raise(total, peak)
	pod, ok := quantities(raw, "spec", "resources", "requests")
	if !ok {
		return nil, false
	}
	maps.Copy(total, pod)
	overhead, ok := quantities(raw, "spec", "overhead")
	if !ok {
		return nil, false
	}
	add(total, overhead)
	return total, true
}

func quantities(v interface{}, path ...string) (corev1.ResourceList, bool) {
	m, ok := v.(map[string]interface{})
	if !ok {
		return nil, false
	}
	found, _, err := unstructured.NestedFieldNoCopy(m, path...)
	if err != nil {
		return nil, false
	}
	out := corev1.ResourceList{}
	if found == nil {
		return out, true
	}
	values, ok := found.(map[string]interface{})
	if !ok {
		return nil, false
	}
	for _, name := range slices.Sorted(maps.Keys(values)) {
		text, ok := values[name].(string)
		if !ok {
			return nil, false
		}
		q, err := resource.ParseQuantity(text)
		if err != nil {
			return nil, false
		}
		out[corev1.ResourceName(name)] = q
	}
	return out, true
}

func add(to, v corev1.ResourceList) {
	for name, q := range v {
		cur := to[name]
		sum := cur.DeepCopy()
		sum.Add(q)
		to[name] = sum
	}
}

func raise(to, v corev1.ResourceList) {
	for name, q := range v {
		if cur, ok := to[name]; !ok || q.Cmp(cur) > 0 {
			to[name] = q.DeepCopy()
		}
	}
}
