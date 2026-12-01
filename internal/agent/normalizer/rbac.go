package normalizer

import (
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

var (
	roleGVR               = schema.GroupVersionResource{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "roles"}
	clusterRoleGVR        = schema.GroupVersionResource{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterroles"}
	roleBindingGVR        = schema.GroupVersionResource{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "rolebindings"}
	clusterRoleBindingGVR = schema.GroupVersionResource{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterrolebindings"}
)

// plainNames 는 이름(resourceNames)을 실어도 되는 리소스다. 나머지의 이름은 Secret 의 이름과 같거나 비슷할 때가 많아,
// 이름으로 좁혔다는 것과 개수만 남긴다. 규칙에 다른 리소스가 하나라도 섞여 있으면 싣지 않는다.
var plainNames = map[string]bool{"clusterroles": true, "roles": true, "serviceaccounts": true, "users": true, "groups": true,
	"namespaces": true, "leases": true}

// extractRole 은 Role 과 ClusterRole 의 규칙이다.
func extractRole(obj *unstructured.Unstructured) map[string]interface{} {
	rules := []map[string]interface{}{}
	for _, r := range objects(obj.Object["rules"]) {
		out := pick(r, "apiGroups", "resources", "verbs", "nonResourceURLs")
		if names, _ := r["resourceNames"].([]interface{}); len(names) > 0 {
			out["nameCount"] = int64(len(names))
			resources, _ := r["resources"].([]interface{})
			plain := len(resources) > 0
			for _, v := range resources {
				name, _ := v.(string)
				plain = plain && plainNames[name]
			}
			if plain {
				out["resourceNames"] = names
			}
		}
		rules = append(rules, out)
	}
	_, aggregated := obj.Object["aggregationRule"]
	return map[string]interface{}{"spec": map[string]interface{}{"rules": rules, "aggregated": aggregated}}
}

// extractBinding 은 RoleBinding 과 ClusterRoleBinding 이 누구에게 무엇을 주는지다.
func extractBinding(obj *unstructured.Unstructured) map[string]interface{} {
	subjects := []map[string]interface{}{}
	for _, s := range objects(obj.Object["subjects"]) {
		subjects = append(subjects, pick(s, "kind", "name", "namespace"))
	}
	return map[string]interface{}{"spec": map[string]interface{}{
		"roleRef": pick(asMap(obj.Object["roleRef"]), "kind", "name"), "subjects": subjects}}
}
