package catalog

import (
	"slices"
	"strings"

	rbacv1 "k8s.io/api/rbac/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// Role 은 종류 목록이 읽는 모든 종류의 list 권한이다 (kubescope-agent rbac 가 출력한다).
// RBAC 은 "Secret 만 빼고 모두" 를 적을 수 없으므로, 지금 클러스터에 있는 종류를 하나씩 적는다.
// 나중에 설치한 CRD 는 들어 있지 않다: 다시 만들어 적용하거나, 그 종류는 "권한 없음" 으로 남는다.
func Role(lists []*metav1.APIResourceList, ex Excluder, name string) *rbacv1.ClusterRole {
	byGroup := map[string][]string{}
	for _, k := range kindsOf(lists, ex) {
		if k.Access != AccessExcluded {
			byGroup[k.Group] = append(byGroup[k.Group], k.Resource)
		}
	}
	role := &rbacv1.ClusterRole{
		TypeMeta: metav1.TypeMeta{APIVersion: "rbac.authorization.k8s.io/v1", Kind: "ClusterRole"},
		ObjectMeta: metav1.ObjectMeta{Name: name, Labels: map[string]string{"app.kubernetes.io/part-of": "kubescope"},
			Annotations: map[string]string{"kubescope.io/generated-by": "kubescope-agent rbac"}},
		Rules: []rbacv1.PolicyRule{},
	}
	groups := make([]string, 0, len(byGroup))
	for g := range byGroup {
		groups = append(groups, g)
	}
	slices.Sort(groups)
	for _, g := range groups {
		res := slices.Compact(slices.Sorted(slices.Values(byGroup[g])))
		role.Rules = append(role.Rules, rbacv1.PolicyRule{APIGroups: []string{g}, Resources: res, Verbs: []string{"list"}})
	}
	return role
}

// Grants 는 규칙이 group/resource 의 list 를 주는지다 (시험과 점검용).
func Grants(role *rbacv1.ClusterRole, group, resource string) bool {
	for _, r := range role.Rules {
		if slices.Contains(r.Verbs, "list") && slices.Contains(r.APIGroups, group) && slices.ContainsFunc(r.Resources, func(v string) bool {
			return v == resource || v == "*" || strings.HasPrefix(v, resource+"/")
		}) {
			return true
		}
	}
	return false
}
