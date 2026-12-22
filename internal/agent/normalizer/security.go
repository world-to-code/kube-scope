package normalizer

import (
	"sort"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// 보안 보기에 쓰는 추출기. 판단에 필요한 것만 남긴다:
//   - Cilium 의 L7 규칙(HTTP 헤더 등)은 비밀이 섞일 수 있어 종류 이름만 남긴다.
//   - Kyverno 의 검사식·서명 검증 설정, PolicyReport 의 메시지와 properties 는 읽지 않는다.

const (
	maxReportResults = 40
	maxPolicyTargets = 40
)

func objects(v interface{}) []map[string]interface{} {
	list, _ := v.([]interface{})
	out := make([]map[string]interface{}, 0, len(list))
	for _, item := range list {
		m, _ := item.(map[string]interface{})
		if m == nil {
			m = map[string]interface{}{} // 빈 규칙({} 나 null)도 자리를 지킨다: 규칙 수가 기본 차단을 정한다
		}
		out = append(out, m)
	}
	return out
}

func pick(m map[string]interface{}, fields ...string) map[string]interface{} {
	out := map[string]interface{}{}
	for _, f := range fields {
		if v, ok := m[f]; ok && v != nil {
			out[f] = v
		}
	}
	return out
}

func extractNetworkPolicy(obj *unstructured.Unstructured) map[string]interface{} {
	spec, _, _ := unstructured.NestedMap(obj.Object, "spec")
	return map[string]interface{}{"spec": pick(spec, "podSelector", "policyTypes", "ingress", "egress")}
}

// extractAdminPolicy 는 AdminNetworkPolicy 와 BaselineAdminNetworkPolicy 에 같이 쓴다. 우선순위, 대상, 규칙을 그대로 남긴다
// (규칙에는 이름, 동작, 상대, 포트만 있다).
func extractAdminPolicy(obj *unstructured.Unstructured) map[string]interface{} {
	spec, _, _ := unstructured.NestedMap(obj.Object, "spec")
	return map[string]interface{}{"spec": pick(spec, "priority", "subject", "ingress", "egress")}
}

// extractCalicoPolicy 는 Calico 의 NetworkPolicy 와 GlobalNetworkPolicy 에 같이 쓴다. 계층, 순서, 대상, 규칙을 남긴다.
// 규칙의 HTTP 조건은 내용을 버리고 있었다는 사실만 남긴다 (l7).
func extractCalicoPolicy(obj *unstructured.Unstructured) map[string]interface{} {
	spec, _, _ := unstructured.NestedMap(obj.Object, "spec")
	out := pick(spec, "tier", "order", "selector", "namespaceSelector", "serviceAccountSelector", "types", "doNotTrack", "preDNAT", "applyOnForward")
	for _, section := range []string{"ingress", "egress"} {
		rules := objects(spec[section])
		if _, ok := spec[section]; !ok {
			continue
		}
		list := make([]interface{}, 0, len(rules))
		for _, r := range rules {
			rule := pick(r, "action", "protocol", "notProtocol", "ipVersion", "source", "destination", "icmp", "notICMP")
			if _, ok := r["http"]; ok {
				rule["l7"] = true
			}
			list = append(list, rule)
		}
		out[section] = list
	}
	return map[string]interface{}{"spec": out}
}

// extractCalicoTier 는 Calico 계층의 순서와 끝의 동작만 남긴다.
func extractCalicoTier(obj *unstructured.Unstructured) map[string]interface{} {
	spec, _, _ := unstructured.NestedMap(obj.Object, "spec")
	return map[string]interface{}{"spec": pick(spec, "order", "defaultAction")}
}

// extractAntreaPolicy 는 Antrea 의 ClusterNetworkPolicy 와 NetworkPolicy 에 같이 쓴다. 계층, 우선순위, 대상, 규칙을 남긴다.
// L7 조건(l7Protocols)은 내용을 버리고 있었다는 것만 남긴다.
func extractAntreaPolicy(obj *unstructured.Unstructured) map[string]interface{} {
	spec, _, _ := unstructured.NestedMap(obj.Object, "spec")
	out := pick(spec, "tier", "priority", "appliedTo")
	for _, section := range []string{"ingress", "egress"} {
		if _, ok := spec[section]; !ok {
			continue
		}
		rules := objects(spec[section])
		list := make([]interface{}, 0, len(rules))
		for _, r := range rules {
			rule := pick(r, "name", "action", "from", "to", "appliedTo", "ports", "protocols", "toServices")
			if _, ok := r["l7Protocols"]; ok {
				rule["l7Protocols"] = true
			}
			list = append(list, rule)
		}
		out[section] = list
	}
	return map[string]interface{}{"spec": out}
}

// extractAntreaTier 는 Antrea 계층의 priority 만 남긴다.
func extractAntreaTier(obj *unstructured.Unstructured) map[string]interface{} {
	spec, _, _ := unstructured.NestedMap(obj.Object, "spec")
	return map[string]interface{}{"spec": pick(spec, "priority")}
}

// ciliumPeerFields 는 그대로 남기는 상대 조건이다 (라벨, 주소, 이름).
var ciliumPeerFields = []string{"fromEndpoints", "toEndpoints", "fromEntities", "toEntities", "fromCIDR", "toCIDR",
	"fromCIDRSet", "toCIDRSet", "toFQDNs", "toServices", "fromNodes", "toNodes", "icmps"}

// extractCiliumPolicy 는 CiliumNetworkPolicy 와 CiliumClusterwideNetworkPolicy 에 같이 쓴다 (spec 과 specs 를 합친다).
func extractCiliumPolicy(obj *unstructured.Unstructured) map[string]interface{} {
	var specs []map[string]interface{}
	if s, ok := obj.Object["spec"].(map[string]interface{}); ok {
		specs = append(specs, s)
	}
	specs = append(specs, objects(obj.Object["specs"])...)

	rules := make([]interface{}, 0, len(specs))
	for _, s := range specs {
		rule := pick(s, "endpointSelector", "nodeSelector", "enableDefaultDeny")
		for _, section := range []string{"ingress", "ingressDeny", "egress", "egressDeny"} {
			entries := objects(s[section])
			if len(entries) == 0 {
				continue
			}
			out := make([]interface{}, 0, len(entries))
			for _, e := range entries {
				out = append(out, ciliumEntry(e))
			}
			rule[section] = out
		}
		rules = append(rules, rule)
	}
	return map[string]interface{}{"rules": rules}
}

func ciliumEntry(e map[string]interface{}) map[string]interface{} {
	out := pick(e, ciliumPeerFields...)
	known := map[string]bool{"toPorts": true}
	for _, f := range ciliumPeerFields {
		known[f] = true
	}
	var other []string
	for k := range e {
		if !known[k] {
			other = append(other, k)
		}
	}
	if len(other) > 0 { // 해석하지 않는 조건이 있다는 사실은 남긴다. 없는 셈 치면 실제보다 넓게 열린 것으로 보인다.
		sort.Strings(other)
		out["other"] = other
	}
	if _, ok := e["toPorts"]; ok {
		ports := []interface{}{}
		for _, tp := range objects(e["toPorts"]) {
			entry := pick(tp, "ports")
			if l7, ok := tp["rules"].(map[string]interface{}); ok && len(l7) > 0 {
				kinds := make([]string, 0, len(l7))
				for k := range l7 {
					kinds = append(kinds, k)
				}
				sort.Strings(kinds)
				entry["l7"] = kinds
			}
			ports = append(ports, entry)
		}
		out["toPorts"] = ports
	}
	return out
}

// extractAdmissionPolicy 는 Kyverno 의 ValidatingPolicy 와 ImageValidatingPolicy 에서 동작(Audit/Deny)과 대상 종류만 남긴다.
func extractAdmissionPolicy(obj *unstructured.Unstructured) map[string]interface{} {
	spec := map[string]interface{}{}
	if v, ok, _ := unstructured.NestedStringSlice(obj.Object, "spec", "validationActions"); ok {
		spec["validationActions"] = v
	}
	rules, _, _ := unstructured.NestedSlice(obj.Object, "spec", "matchConstraints", "resourceRules")
	seen := map[string]bool{}
	for _, r := range objects(rules) {
		names, _, _ := unstructured.NestedStringSlice(r, "resources")
		for _, n := range names {
			seen[n] = true
		}
	}
	if len(seen) > 0 {
		names := make([]string, 0, len(seen))
		for n := range seen {
			names = append(names, n)
		}
		sort.Strings(names)
		if len(names) > maxPolicyTargets {
			names = names[:maxPolicyTargets]
		}
		spec["resources"] = names
	}
	return map[string]interface{}{"spec": spec}
}

// extractKyvernoPolicy 는 Kyverno 의 ClusterPolicy·Policy(kyverno.io/v1)에서 동작과 대상 종류만 남긴다.
// 검사(validate)·이미지 검사(verifyImages) 규칙만 본다 (바꾸기·만들기 규칙은 요청을 막지 않는다).
// 동작은 ValidatingPolicy 와 같은 말로 바꾼다: Enforce → Deny, Audit → Audit. 정하지 않으면 Kyverno 기본값 Audit.
// 검사식·패턴·서명 설정은 버린다.
func extractKyvernoPolicy(obj *unstructured.Unstructured) map[string]interface{} {
	def, _, _ := unstructured.NestedString(obj.Object, "spec", "validationFailureAction")
	rules, _, _ := unstructured.NestedSlice(obj.Object, "spec", "rules")
	actions, kinds := map[string]bool{}, map[string]bool{}
	for _, r := range objects(rules) {
		var picked []string
		if v, ok := r["validate"].(map[string]interface{}); ok {
			a, _ := v["failureAction"].(string)
			picked = append(picked, a)
		}
		for _, vi := range objects(r["verifyImages"]) {
			a, _ := vi["failureAction"].(string)
			picked = append(picked, a)
		}
		if len(picked) == 0 {
			continue
		}
		for _, a := range picked {
			if a == "" {
				a = def
			}
			switch strings.ToLower(a) {
			case "enforce":
				actions["Deny"] = true
			default:
				actions["Audit"] = true
			}
		}
		match, _ := r["match"].(map[string]interface{})
		filters := append(objects(match["any"]), objects(match["all"])...)
		if res, ok := match["resources"].(map[string]interface{}); ok {
			filters = append(filters, map[string]interface{}{"resources": res})
		}
		for _, f := range filters {
			res, _ := f["resources"].(map[string]interface{})
			list, _ := res["kinds"].([]interface{})
			for _, k := range list {
				if s, ok := k.(string); ok && s != "" {
					kinds[kyvernoKind(s)] = true
				}
			}
		}
	}
	spec := map[string]interface{}{}
	if len(actions) > 0 {
		spec["validationActions"] = sortedKeys(actions, 0)
	}
	if len(kinds) > 0 {
		spec["resources"] = sortedKeys(kinds, maxPolicyTargets)
	}
	return map[string]interface{}{"spec": spec}
}

// kyvernoKind 는 Kyverno 의 kinds 항목(`Pod`, `v1/Pod`, `apps/v1/Deployment`, `Pod/exec`, `*`)에서 그룹·판을 뗀다.
// 종류는 대문자로 시작하고 그룹·판·하위 리소스는 소문자이므로, 첫 대문자 조각부터 남긴다 (`Pod/exec` 는 그대로).
func kyvernoKind(s string) string {
	parts := strings.Split(s, "/")
	for i, p := range parts {
		if p != "" && p[0] >= 'A' && p[0] <= 'Z' {
			return strings.Join(parts[i:], "/")
		}
	}
	return parts[len(parts)-1]
}

// sortedKeys 는 집합의 키를 정렬해 limit 개까지 (0 이면 모두) 돌려준다.
func sortedKeys(set map[string]bool, limit int) []string {
	out := make([]string, 0, len(set))
	for k := range set {
		out = append(out, k)
	}
	sort.Strings(out)
	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}
	return out
}

// extractPolicyReport 는 대상 리소스와 정책별 결과만 남긴다. 시각은 다시 검사할 때마다 바뀌므로 싣지 않는다.
func extractPolicyReport(obj *unstructured.Unstructured) map[string]interface{} {
	result := map[string]interface{}{}
	if scope, ok := obj.Object["scope"].(map[string]interface{}); ok {
		result["scope"] = pick(scope, "kind", "namespace", "name", "uid")
	}
	entries := objects(obj.Object["results"])
	bad := func(m map[string]interface{}) bool {
		r, _ := m["result"].(string)
		return r != "pass" && r != "skip"
	}
	key := func(m map[string]interface{}) string {
		p, _ := m["policy"].(string)
		r, _ := m["rule"].(string)
		res, _ := m["result"].(string)
		return p + "\x00" + r + "\x00" + res
	}
	sort.SliceStable(entries, func(i, j int) bool { // 상한에 걸려도 위반이 남도록 먼저 둔다
		if a, b := bad(entries[i]), bad(entries[j]); a != b {
			return a
		}
		return key(entries[i]) < key(entries[j])
	})
	if len(entries) > maxReportResults {
		result["resultsOmitted"] = int64(len(entries) - maxReportResults)
		entries = entries[:maxReportResults]
	}
	out := make([]interface{}, 0, len(entries))
	for _, e := range entries {
		out = append(out, pick(e, "policy", "rule", "result", "severity", "source"))
	}
	result["results"] = out
	return result
}

// extractPodSecurity 는 Pod 의 권한 설정을 돌려준다. 기본값인 것은 싣지 않는다.
// 컨테이너에 없으면 Pod 의 값을 쓰는 항목(사용자, seccomp)은 합친 값이다.
// 비어 있어도 containers 는 싣는다: 이 필드가 없으면 "아직 수집하지 않았다" 는 뜻이다.
func extractPodSecurity(raw map[string]interface{}) map[string]interface{} {
	spec, _, _ := unstructured.NestedMap(raw, "spec")
	out := map[string]interface{}{}
	for _, f := range []string{"hostNetwork", "hostPID", "hostIPC"} {
		if v, _ := spec[f].(bool); v {
			out[f] = true
		}
	}
	for _, v := range objects(spec["volumes"]) {
		if _, ok := v["hostPath"]; ok {
			out["hostPath"] = true // 경로는 싣지 않는다
		}
	}
	podCtx, _ := spec["securityContext"].(map[string]interface{})
	list := []interface{}{}
	omitted := int64(0)
	for _, group := range []string{"containers", "initContainers"} {
		for _, c := range objects(spec[group]) {
			if len(list) == maxPodContainers {
				omitted++
				continue
			}
			list = append(list, containerSecurity(c, podCtx, group == "initContainers", out["hostNetwork"] == true))
		}
	}
	out["containers"] = list
	if omitted > 0 {
		out["containersOmitted"] = omitted
	}
	return out
}

func containerSecurity(c, podCtx map[string]interface{}, init, hostNetwork bool) map[string]interface{} {
	ctx, _ := c["securityContext"].(map[string]interface{})
	e := pick(c, "name")
	if init {
		e["init"] = true
	}
	if v, _ := ctx["privileged"].(bool); v {
		e["privileged"] = true
	}
	if v, ok := ctx["allowPrivilegeEscalation"].(bool); ok && !v {
		e["noPrivilegeEscalation"] = true
	}
	for _, f := range []string{"runAsNonRoot", "runAsUser"} {
		if v, ok := ctx[f]; ok && v != nil {
			e[f] = v
		} else if v, ok := podCtx[f]; ok && v != nil {
			e[f] = v
		}
	}
	if v, ok, _ := unstructured.NestedString(ctx, "seccompProfile", "type"); ok {
		e["seccomp"] = v
	} else if v, ok, _ := unstructured.NestedString(podCtx, "seccompProfile", "type"); ok {
		e["seccomp"] = v
	}
	for from, to := range map[string]string{"add": "capAdd", "drop": "capDrop"} {
		if v, ok, _ := unstructured.NestedStringSlice(ctx, "capabilities", from); ok && len(v) > 0 {
			sort.Strings(v)
			e[to] = v
		}
	}
	if !hostNetwork { // hostNetwork 면 모든 포트에 hostPort 가 자동으로 붙는다
		for _, p := range objects(c["ports"]) {
			if n, ok := getInt64Field(p, "hostPort"); ok && n > 0 {
				e["hostPort"] = true
			}
		}
	}
	return e
}
