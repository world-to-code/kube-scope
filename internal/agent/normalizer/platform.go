package normalizer

import (
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// HPA, Gateway API, Namespace, ServiceAccount 추출기 (KUBESCOPE_EXTRA_RESOURCES 로 켠다). 일부러 버리는 것:
//   - HPA 의 현재 측정값: 수십 초마다 바뀌어 이력만 늘린다. 선택자도 싣지 않는다.
//   - HTTPRoute 의 헤더·쿼리 값과 필터 내용: 토큰이 들어갈 수 있어 이름과 종류만 남긴다.
//   - Gateway 의 인증서 참조와 ServiceAccount 의 secrets·imagePullSecrets: Secret 이름이다.

var (
	hpaGVR            = schema.GroupVersionResource{Group: "autoscaling", Version: "v2", Resource: "horizontalpodautoscalers"}
	gatewayGVR        = schema.GroupVersionResource{Group: "gateway.networking.k8s.io", Version: "v1", Resource: "gateways"}
	httpRouteGVR      = schema.GroupVersionResource{Group: "gateway.networking.k8s.io", Version: "v1", Resource: "httproutes"}
	namespaceGVR      = schema.GroupVersionResource{Group: "", Version: "v1", Resource: "namespaces"}
	serviceAccountGVR = schema.GroupVersionResource{Group: "", Version: "v1", Resource: "serviceaccounts"}
)

func asMap(v interface{}) map[string]interface{} {
	m, _ := v.(map[string]interface{})
	return m
}

func withConditions(out, from map[string]interface{}) map[string]interface{} {
	conds, _ := from["conditions"].([]interface{})
	if s := extractConditionSummary(conds); len(s) > 0 {
		out["conditions"] = s
	}
	return out
}

func extractHPA(obj *unstructured.Unstructured) map[string]interface{} {
	spec, status := asMap(obj.Object["spec"]), asMap(obj.Object["status"])
	out := pick(spec, "minReplicas", "maxReplicas")
	out["scaleTargetRef"] = pick(asMap(spec["scaleTargetRef"]), "apiVersion", "kind", "name")
	metrics := []map[string]interface{}{}
	for _, m := range objects(spec["metrics"]) {
		kind, _ := m["type"].(string)
		if kind == "" {
			continue
		}
		// 종류 이름의 첫 글자를 소문자로 바꾼 것이 내용이 든 필드다 (Resource → resource).
		src := asMap(m[strings.ToLower(kind[:1])+kind[1:]])
		e := map[string]interface{}{"type": kind, "target": pick(asMap(src["target"]), "type", "averageUtilization", "averageValue", "value")}
		for _, named := range []map[string]interface{}{src, asMap(src["metric"])} {
			if name, _ := named["name"].(string); name != "" {
				e["name"] = name
			}
		}
		metrics = append(metrics, e)
	}
	out["metrics"] = metrics
	return map[string]interface{}{"spec": out, "status": withConditions(pick(status, "currentReplicas", "desiredReplicas"), status)}
}

func extractGateway(obj *unstructured.Unstructured) map[string]interface{} {
	spec, status := asMap(obj.Object["spec"]), asMap(obj.Object["status"])
	listeners := []map[string]interface{}{}
	for _, l := range objects(spec["listeners"]) {
		e := pick(l, "name", "protocol", "port", "hostname")
		if from, _ := asMap(asMap(l["allowedRoutes"])["namespaces"])["from"].(string); from != "" {
			e["allowedFrom"] = from
		}
		if mode, _ := asMap(l["tls"])["mode"].(string); mode != "" {
			e["tlsMode"] = mode
		}
		listeners = append(listeners, e)
	}
	outSpec := pick(spec, "gatewayClassName")
	outSpec["listeners"] = listeners

	addresses := []map[string]interface{}{}
	for _, a := range objects(status["addresses"]) {
		addresses = append(addresses, pick(a, "type", "value"))
	}
	state := []map[string]interface{}{}
	for _, l := range objects(status["listeners"]) {
		state = append(state, withConditions(pick(l, "name", "attachedRoutes"), l))
	}
	return map[string]interface{}{"spec": outSpec,
		"status": withConditions(map[string]interface{}{"addresses": addresses, "listeners": state}, status)}
}

// refFields 는 다른 리소스를 가리키는 참조에서 남기는 필드다.
var refFields = []string{"group", "kind", "namespace", "name", "sectionName", "port"}

func extractHTTPRoute(obj *unstructured.Unstructured) map[string]interface{} {
	spec, status := asMap(obj.Object["spec"]), asMap(obj.Object["status"])
	parents := []map[string]interface{}{}
	for _, p := range objects(spec["parentRefs"]) {
		parents = append(parents, pick(p, refFields...))
	}
	rules := []map[string]interface{}{}
	for _, r := range objects(spec["rules"]) {
		matches := []map[string]interface{}{}
		for _, m := range objects(r["matches"]) {
			e := pick(m, "method")
			if path := pick(asMap(m["path"]), "type", "value"); len(path) > 0 {
				e["path"] = path
			}
			for _, f := range []string{"headers", "queryParams"} {
				if names := fieldOf(m[f], "name"); len(names) > 0 {
					e[f] = names
				}
			}
			matches = append(matches, e)
		}
		backends := []map[string]interface{}{}
		for _, b := range objects(r["backendRefs"]) {
			backends = append(backends, pick(b, "group", "kind", "namespace", "name", "port", "weight"))
		}
		e := map[string]interface{}{"matches": matches, "backendRefs": backends}
		if filters := fieldOf(r["filters"], "type"); len(filters) > 0 {
			e["filters"] = filters
		}
		rules = append(rules, e)
	}
	outSpec := pick(spec, "hostnames")
	outSpec["parentRefs"], outSpec["rules"] = parents, rules

	state := []map[string]interface{}{}
	for _, p := range objects(status["parents"]) {
		state = append(state, withConditions(map[string]interface{}{"parentRef": pick(asMap(p["parentRef"]), refFields...)}, p))
	}
	return map[string]interface{}{"spec": outSpec, "status": map[string]interface{}{"parents": state}}
}

// fieldOf 는 목록의 각 항목에서 한 필드의 문자열만 모은다.
func fieldOf(v interface{}, field string) []string {
	out := []string{}
	for _, m := range objects(v) {
		if s, _ := m[field].(string); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func extractNamespace(obj *unstructured.Unstructured) map[string]interface{} {
	return map[string]interface{}{"status": pick(asMap(obj.Object["status"]), "phase")}
}

func extractServiceAccount(obj *unstructured.Unstructured) map[string]interface{} {
	return map[string]interface{}{"spec": pick(obj.Object, "automountServiceAccountToken")}
}

// ────────────────────────────── 상태 판정 ──────────────────────────────

func findCondition(v interface{}, kind string) (status, reason string) {
	for _, c := range objects(v) {
		if t, _ := c["type"].(string); t == kind {
			status, _ = c["status"].(string)
			reason, _ = c["reason"].(string)
			return status, reason
		}
	}
	return "", ""
}

func hpaDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	conds := asMap(obj.Object["status"])["conditions"]
	if s, r := findCondition(conds, "AbleToScale"); s == "False" {
		return DerivedStatusDegraded, r
	}
	switch s, r := findCondition(conds, "ScalingActive"); {
	case s == "False" && r == "ScalingDisabled":
		return DerivedStatusUnknown, r // 대상을 일부러 0개로 줄여 둔 것
	case s == "False":
		return DerivedStatusDegraded, r
	case s == "True":
		return DerivedStatusHealthy, "" // 최대 개수에 닿은 것(ScalingLimited)은 고장이 아니다
	}
	return DerivedStatusUnknown, ""
}

func gatewayDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	status := asMap(obj.Object["status"])
	for _, kind := range []string{"Accepted", "Programmed"} {
		switch s, r := findCondition(status["conditions"], kind); {
		case s == "False" && r != "Pending":
			return DerivedStatusError, r
		case s != "True":
			return DerivedStatusPending, "Not" + kind
		}
	}
	for _, l := range objects(status["listeners"]) {
		for _, kind := range []string{"Accepted", "Programmed", "ResolvedRefs"} {
			if s, r := findCondition(l["conditions"], kind); s == "False" {
				return DerivedStatusDegraded, r
			}
		}
	}
	return DerivedStatusHealthy, ""
}

// httpRouteDerivedStatus 는 붙으려는 Gateway 마다의 결과 중 가장 나쁜 것을 고른다.
func httpRouteDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	parents := objects(asMap(obj.Object["status"])["parents"])
	if len(parents) == 0 {
		return DerivedStatusPending, "NotAccepted" // 아직 어느 Gateway 도 받지 않았다
	}
	out, reason := DerivedStatusHealthy, ""
	for _, p := range parents {
		accepted, why := findCondition(p["conditions"], "Accepted")
		resolved, broken := findCondition(p["conditions"], "ResolvedRefs")
		switch {
		case accepted == "False" && why != "Pending":
			return DerivedStatusError, why
		case resolved == "False":
			out, reason = DerivedStatusDegraded, broken // 없는 Service 를 가리키는 등
		case accepted != "True" && out == DerivedStatusHealthy:
			out, reason = DerivedStatusPending, "NotAccepted"
		}
	}
	return out, reason
}

func namespaceDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	switch phase, _ := asMap(obj.Object["status"])["phase"].(string); phase {
	case "Active":
		return DerivedStatusHealthy, ""
	case "Terminating":
		return DerivedStatusTerminating, phase
	}
	return DerivedStatusUnknown, ""
}
