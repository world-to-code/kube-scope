package access

import (
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

var existing = append([]string{"shop", "shop-a", "bank"}, Protected...)

// 예전의 쿠버네티스 권한(cluster.*)은 더 줄 수 없고, 남아 있어도 아무것도 연결하지 않는다.
func TestOldClusterGrants(t *testing.T) {
	for p, info := range Catalog {
		if info.Role == "" {
			continue
		}
		if info.Ready || len(info.Roles) > 0 {
			t.Errorf("%s 를 아직 줄 수 있다", p)
		}
		s := state(nil, Grant{ID: "old", User: "dev", Permission: p, Scope: ClusterScope("shop")})
		_, err := s.Issue("root", Grant{User: "dev", Permission: p, Scope: ClusterScope("shop")})
		want(t, string(p), err, ErrInvalid)
		if got := s.GrantBindings(s.grants["old"], existing); got != nil {
			t.Errorf("%s 가 남아 연결한다: %v", p, got)
		}
	}
}

// RolesFor 는 권한과 종류에 맞는 역할만 고르고, 포함하는 권한의 역할도 넣는다.
func TestRolesFor(t *testing.T) {
	for _, c := range []struct {
		p               Permission
		group, resource string
		want            []string
	}{
		{ResourceView, Any, Any, []string{RoleView}},
		{ResourceView, "", "secrets", nil}, // 보는 역할에 Secret 은 없다
		{ResourceView, "", "nodes", nil},
		{ResourceEvents, "", "pods", []string{RoleView}},
		{PodLogs, "", "pods", []string{"kubescope-user-pod-logs", RoleView}},
		{ResourceYAML, "", "configmaps", []string{RoleView}}, // YAML 읽기 역할에 ConfigMap 은 없다
		{ResourcePatch, "apps", "deployments", []string{"kubescope-user-view", "kubescope-user-workload-edit", "kubescope-user-yaml-read"}},
		{ResourceDelete, "", "pods", []string{"kubescope-user-pod-delete", RoleView}},
		{ResourceDelete, "apps", "deployments", []string{"kubescope-user-resource-delete", RoleView}},
		{ResourceDelete, Any, Any, []string{"kubescope-user-pod-delete", "kubescope-user-resource-delete", RoleView}},
		{ConfigEdit, "", "configmaps", []string{"kubescope-user-configmap-edit", "kubescope-user-configmap-read", RoleView}},
		{WorkloadScale, "apps", "statefulsets", []string{RoleView, "kubescope-user-workload-scale"}},
		{ResourceCreate, "", "services", []string{"kubescope-user-resource-create"}},
		{UserCreate, "", "", nil},
		{SecretView, "", "secrets", []string{RoleSecretList}},
		{SecretValues, "", "secrets", []string{RoleSecretList, RoleSecretRead}},
		{ResourceView, Any, Any, []string{RoleView}}, // 모든 종류를 보는 권한도 Secret 은 주지 않는다
	} {
		if got := RolesFor(c.p, c.group, c.resource); !slices.Equal(got, c.want) {
			t.Errorf("%s %s/%s: %v, 기대 %v", c.p, c.group, c.resource, got, c.want)
		}
	}
	for p, info := range Catalog {
		for _, role := range info.Roles {
			if _, ok := RoleResources[role]; !ok {
				t.Errorf("%s 의 역할 %s 가 목록에 없다", p, role)
			}
		}
	}
}

// given 은 기본 시험 권한과 최고 관리자의 것을 뺀, 이 시험에서 준 권한의 바인딩이다.
func given(s *State) []Binding {
	before := state(nil).Bindings(existing)
	return slices.DeleteFunc(s.Bindings(existing), func(b Binding) bool { return b.User == "root" || slices.Contains(before, b) })
}

func bound(user, ns string, roles ...string) []Binding {
	var out []Binding
	for _, r := range roles {
		out = append(out, Binding{user, ns, r})
	}
	return out
}

func TestBindings(t *testing.T) {
	const logs, view, yamlRead = "kubescope-user-pod-logs", RoleView, "kubescope-user-yaml-read"
	everything := Scope{Namespace: "shop", Group: Any, Resource: Any, Name: Any}
	members := []Member{{"devs", "dev"}, {"devs", "lead"}}
	grants := func(expires time.Time) []Grant {
		return []Grant{
			{ID: "a", User: "lead", Permission: PodLogs, Scope: pods("shop", Any), Delegable: true, Expires: expires},
			{ID: "b", User: "dev", Permission: PodLogs, Scope: pods("shop", "web-*"), Parent: "a"}, // 이름은 RBAC 으로 좁힐 수 없다
			{ID: "c", Group: "devs", Permission: ResourceYAML, Scope: everything},
			{ID: "d", User: "dev", Permission: ResourceYAML, Scope: everything},
			{ID: "kube", User: "dev", Permission: PodLogs, Scope: pods("kube-system", Any)}, // 보호하는 네임스페이스: 기록은 보지만 연결하지 않는다
			{ID: "node", User: "dev", Permission: ResourceView, Scope: Scope{Group: "", Resource: "nodes", Name: Any}}, // 클러스터 범위
			{ID: "user", User: "dev", Permission: UserView, Scope: Scope{Unit: "top"}},
		}
	}
	// 기본 시험 권한으로 lead 는 shop 의 보는 역할을 이미 받았으므로 given 에서 빠진다.
	yaml := slices.Concat(bound("dev", "shop", view, yamlRead), bound("lead", "shop", yamlRead))
	all := slices.Concat(bound("dev", "shop", logs, view, yamlRead), bound("lead", "shop", logs, yamlRead))
	whole := slices.Concat(bound("dev", "shop", view, yamlRead), bound("lead", "shop", view, yamlRead)) // 이 권한 하나로 있어야 하는 것

	s := state(members, grants(time.Time{})...)
	if got := given(s); !slices.Equal(got, all) {
		t.Errorf("모두: %v", got)
	}
	if got := s.GrantBindings(s.grants["c"], existing); !slices.Equal(got, whole) {
		t.Errorf("그룹의 권한: %v", got)
	}
	for _, id := range []string{"kube", "node", "user"} {
		if got := s.GrantBindings(s.grants[id], existing); got != nil {
			t.Errorf("%s: %v", id, got)
		}
	}
	// 근거가 만료되면 거기서 나온 것도 없어진다.
	s = state(members, grants(now.Add(-time.Second))...)
	if got := given(s); !slices.Equal(got, yaml) {
		t.Errorf("만료: %v", got)
	}
	if got := s.GrantBindings(s.grants["b"], existing); got != nil {
		t.Errorf("만료된 근거: %v", got)
	}
	// 사용 중지하면 직접 받은 것도 그룹으로 받은 것도 없어진다.
	off := s.users["dev"]
	off.Disabled = true
	s.users["dev"] = off
	if got := given(s); !slices.Equal(got, yaml[2:]) {
		t.Errorf("사용 중지: %v", got)
	}
	if got := s.GrantBindings(s.grants["c"], existing); !slices.Equal(got, whole[2:]) {
		t.Errorf("사용 중지한 그룹원: %v", got)
	}
	// 최고 관리자는 받지 않아도 보호하는 네임스페이스까지 모든 곳에 모든 역할이 있다 (Secret 역할은 빼고). 표시 역할은 보호하는 곳에만 있다. 사용 중지하면 없다.
	root := func(disabled bool) []Binding {
		return NewState(now, []Unit{{ID: "top"}}, []User{{ID: "r", Unit: "top", Root: true, Disabled: disabled}}, nil, nil, nil).Bindings(existing)
	}
	got := root(false)
	for role := range RoleResources {
		for _, ns := range existing {
			expect := (role != RoleRoot || slices.Contains(Protected, ns)) && role != RoleSecretList && role != RoleSecretRead && !ClusterWide(role) && ns != Breakglass && ns != Workspace
			if slices.Contains(got, Binding{"r", ns, role}) != expect {
				t.Errorf("최고 관리자의 %s %s: 있어야 하나 %v", ns, role, expect)
			}
		}
		// 노드 역할은 네임스페이스마다가 아니라 클러스터 전체에 하나다.
		if slices.Contains(got, Binding{"r", "", role}) != ClusterWide(role) {
			t.Errorf("최고 관리자의 클러스터 전체 %s", role)
		}
	}
	if ProtectedRole(RoleView) || !ProtectedRole(RoleSecretRead) || ChangeRole(RoleSecretRead) || ChangeRole("kubescope-user-pod-logs") || !ChangeRole("kubescope-user-pod-exec") {
		t.Error("바꾸는 역할의 구분이 틀렸다")
	}
	if got := root(true); len(got) != 0 {
		t.Errorf("사용 중지한 최고 관리자: %v", got)
	}
}

// 노드 권한은 클러스터 전체에 노드 역할 하나만 연결한다. 네임스페이스 없이 준 다른 권한은 연결하지 않고,
// 네임스페이스로 준 권한에 노드 역할이 끼지 않는다.
func TestClusterWideBindings(t *testing.T) {
	node := Scope{Group: "", Resource: "nodes", Name: "n1"}
	s := state(nil,
		Grant{ID: "n", User: "dev", Permission: NodeCordon, Scope: node, Expires: now.Add(time.Hour)},
		Grant{ID: "v", User: "dev", Permission: ResourceView, Scope: node},
		Grant{ID: "p", User: "dev", Permission: ResourcePatch, Scope: Scope{Group: Any, Resource: Any, Name: Any}, Expires: now.Add(time.Hour)})
	if got := s.GrantBindings(s.grants["n"], existing); !slices.Equal(got, []Binding{{User: "dev", Role: RoleNodeCordon}}) {
		t.Errorf("노드 권한: %v", got)
	}
	for _, id := range []string{"v", "p"} {
		if got := s.GrantBindings(s.grants[id], existing); len(got) != 0 {
			t.Errorf("%s: 클러스터 전체로 연결했다 %v", id, got)
		}
	}
	if !ChangeRole(RoleNodeCordon) || ClusterWide(RoleView) {
		t.Error("노드 역할의 구분이 틀렸다")
	}
}

func TestBindingPatterns(t *testing.T) {
	roles := []string{"kubescope-user-pod-logs", RoleView}
	for pattern, want := range map[string][]string{
		Any: {"bank", "shop", "shop-a"}, "shop*": {"shop", "shop-a"}, "shop-*": {"shop-a"}, "kube*": nil, "none-*": nil,
		"later": {"later"}, // 이름 하나면 아직 없어도 넣는다
	} {
		s := state(nil, Grant{ID: "g", User: "dev", Permission: PodLogs, Scope: pods(pattern, Any)})
		var expect []Binding
		for _, ns := range want {
			expect = append(expect, bound("dev", ns, roles...)...)
		}
		if got := s.GrantBindings(s.grants["g"], existing); !slices.Equal(got, expect) {
			t.Errorf("%s 의 권한: %v", pattern, got)
		}
		for _, b := range expect {
			if !slices.Contains(s.Bindings(existing), b) {
				t.Errorf("%s: %v 가 없다", pattern, b)
			}
		}
	}
}

// 서버, 정책, 화면이 막는 네임스페이스가 같아야 한다.
func TestProtectedLists(t *testing.T) {
	for path, list := range map[string]string{
		"../../../deploy/kubescope-access/policy.yaml": "['" + strings.Join(Protected, "', '") + "']",
		"../../../web/src/lib/policy.ts":               `["` + strings.Join(Protected, `", "`) + `"]`,
	} {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(raw), list) {
			t.Errorf("%s 에 %s 가 없다", path, list)
		}
	}
}

// Secret 은 따로 받아야 보이고, 키를 정해 받으면 그 키만 본다. MaySee 는 이름과 키를 따지지 않는다.
func TestSecretGrants(t *testing.T) {
	sec := func(ns, name, key string) Scope { return Scope{Namespace: ns, Resource: "secrets", Name: name, Key: key} }
	s := state(nil,
		Grant{ID: "all", User: "dev", Permission: ResourceView, Scope: Scope{Namespace: Any, Group: Any, Resource: Any, Name: Any}},
		Grant{ID: "list", User: "dev", Permission: SecretView, Scope: sec("shop", "app-*", "")},
		Grant{ID: "key", User: "dev", Permission: SecretValues, Scope: sec("shop", "app-db", "user")})
	for _, c := range []struct {
		p     Permission
		scope Scope
		want  bool
	}{
		{SecretView, sec("shop", "app-db", ""), true},
		{SecretView, sec("shop", "other", ""), false},
		{SecretView, sec("bank", "app-db", ""), false},
		{SecretValues, sec("shop", "app-db", "user"), true},
		{SecretValues, sec("shop", "app-db", "password"), false},
		{SecretValues, sec("shop", "app-x", "user"), false},
	} {
		if got := s.Can("dev", c.p, c.scope); got != c.want {
			t.Errorf("%s %+v: %v", c.p, c.scope, got)
		}
	}
	if s.Can("lead", SecretView, sec("shop", "app-db", "")) {
		t.Error("모든 종류를 보는 권한으로 Secret 이 보인다")
	}
	if !s.MaySee("dev", SecretView, "shop", "", "secrets") || s.MaySee("dev", SecretView, "bank", "", "secrets") || s.MaySee("lead", SecretView, "shop", "", "secrets") {
		t.Error("MaySee 가 틀렸다")
	}
	// 최고 관리자도 Secret 은 받아야 본다. 받으면 그 범위만 보고, 바인딩은 다른 사용자처럼 보호하는 네임스페이스 밖에만.
	if s.MaySee("root", SecretView, "shop", "", "secrets") || s.Can("root", SecretValues, sec("shop", "app-db", "user")) || s.MaySee("root", SecretView, "kube-system", "", "secrets") {
		t.Error("받지 않은 최고 관리자가 Secret 을 본다")
	}
	if !s.Can("root", ResourceView, Scope{Namespace: "kube-system", Resource: "pods", Name: "x"}) {
		t.Error("최고 관리자는 Secret 말고는 받지 않아도 된다")
	}
	self, err := s.Issue("root", Grant{ID: "self", User: "root", Permission: SecretValues, Scope: sec(Any, Any, Any)})
	want(t, "최고 관리자가 자기에게 Secret 권한", err, nil)
	given := state(nil, self)
	if !given.Can("root", SecretValues, sec("shop", "app-db", "user")) || !given.MaySee("root", SecretView, "shop", "", "secrets") {
		t.Error("받은 최고 관리자가 Secret 을 못 본다")
	}
	if b := given.Bindings(existing); slices.Contains(b, Binding{"root", "kube-system", RoleSecretRead}) || !slices.Contains(b, Binding{"root", "shop", RoleSecretRead}) {
		t.Errorf("받은 최고 관리자의 Secret 바인딩: %v", b)
	}
	_, err = s.Issue("root", Grant{User: "dev", Permission: SecretValues, Scope: sec("shop", "x", "")})
	want(t, "키 없이 값 권한", err, ErrInvalid)
	if got := s.GrantBindings(s.grants["key"], existing); !slices.Equal(got, bound("dev", "shop", RoleSecretList, RoleSecretRead)) {
		t.Errorf("바인딩: %v", got)
	}
}
