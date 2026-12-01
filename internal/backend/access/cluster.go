package access

import (
	"cmp"
	"regexp"
	"slices"
)

// 쿠버네티스 권한. 사용자의 쿠버네티스 신원에 정해 둔 ClusterRole 을 네임스페이스 하나에서 연결한다 (internal/backend/binder).
// KubeScope 권한을 하나도 포함하지 않는다: 실시간 조회는 둘 다 있어야 한다. 최고 관리자도 직접 받아야 연결한다.
const (
	ClusterConfigMaps Permission = "cluster.configmaps.get"
	ClusterLogs       Permission = "cluster.pods.logs"
	ClusterYAML       Permission = "cluster.yaml.get"
)

var namespaceName = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$`)

// ClusterScope 는 쿠버네티스 권한의 범위다. 네임스페이스 하나 전체이고 더 좁히거나 넓힐 수 없다:
// 넓은 바인딩을 만들고 좁은 척하지 않으려는 것이다.
func ClusterScope(namespace string) Scope {
	return Scope{Namespace: namespace, Group: Any, Resource: Any, Name: Any}
}

// Binding 은 사용자 한 명에게 네임스페이스 하나에서 연결할 ClusterRole 이다.
type Binding struct{ User, Namespace, Role string }

func compareBinding(a, b Binding) int {
	return cmp.Or(cmp.Compare(a.User, b.User), cmp.Compare(a.Namespace, b.Namespace), cmp.Compare(a.Role, b.Role))
}

// Bindings 는 지금 있어야 하는 모든 바인딩이다. 사용 중지, 만료, 그룹, 근거가 끊긴 권한은 다른 권한과 똑같이 따진다.
func (s *State) Bindings() []Binding {
	var out []Binding
	for id := range s.users {
		for _, g := range s.held(id) {
			out = append(out, s.grantBindings(g, []string{id})...)
		}
	}
	slices.SortFunc(out, compareBinding)
	return slices.Compact(out)
}

// GrantBindings 는 이 권한 때문에 있어야 하는 바인딩이다. 쿠버네티스 권한이 아니면 없다.
func (s *State) GrantBindings(g Grant) []Binding {
	if !s.active(g) {
		return nil
	}
	users := []string{g.User}
	if g.Group != "" {
		users = s.people[g.Group]
	}
	out := s.grantBindings(g, users)
	slices.SortFunc(out, compareBinding)
	return out
}

func (s *State) grantBindings(g Grant, users []string) []Binding {
	role := Catalog[g.Permission].Role
	if role == "" || s.Validate(g.Permission, g.Scope) != nil { // 저장된 값이 잘못됐으면 연결하지 않는다
		return nil
	}
	var out []Binding
	for _, id := range users {
		if u, ok := s.users[id]; ok && !u.Disabled {
			out = append(out, Binding{User: id, Namespace: g.Scope.Namespace, Role: role})
		}
	}
	return out
}
