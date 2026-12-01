package access

import (
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

var existing = append([]string{"shop", "shop-a", "bank"}, Protected...)

func TestClusterScope(t *testing.T) {
	s := state(nil)
	for _, p := range []Permission{ClusterConfigMaps, ClusterLogs, ClusterYAML} {
		want(t, string(p), s.Validate(p, ClusterScope("demo")), nil)
	}
	for _, ns := range append([]string{"", "**", "a**", "Team-*", "a/*", "*\n", "*a*b*c*", "Demo", "-demo", "demo-", "a/b", "demo\n"}, Protected...) {
		want(t, "네임스페이스 "+ns, s.Validate(ClusterLogs, ClusterScope(ns)), ErrInvalid)
	}
	for _, sc := range []Scope{
		{Namespace: "demo", Resource: "pods", Name: Any},
		{Namespace: "demo", Group: Any, Resource: Any, Name: "web-1"},
		{Namespace: "demo", Group: Any, Resource: Any, Name: Any, Key: "k"},
		{Namespace: "demo", Group: Any, Resource: Any, Owner: "apps/deployments/web"},
		{Unit: "top"},
	} {
		want(t, "범위", s.Validate(ClusterLogs, sc), ErrInvalid)
	}
	for _, ns := range []string{Any, "team-*", "*-prod", "kube-*"} {
		want(t, "패턴 "+ns, s.Validate(ClusterLogs, ClusterScope(ns)), nil)
	}
	// 다른 권한을 포함하지 않고, 다른 권한도 이것을 포함하지 않는다.
	for p, info := range Catalog {
		for q, other := range Catalog {
			if p != q && (info.Role != "" || other.Role != "") && Implies(p, q) {
				t.Errorf("%s 가 %s 를 포함한다", p, q)
			}
		}
	}
	s = state(nil, Grant{ID: "c", User: "dev", Permission: ClusterYAML, Scope: ClusterScope("demo")})
	if s.Can("dev", ResourceView, pods("demo", "x")) || s.Can("dev", ResourceYAML, pods("demo", "x")) || !s.Can("dev", ClusterYAML, ClusterScope("demo")) {
		t.Error("쿠버네티스 권한이 KubeScope 권한까지 준다")
	}
}

func TestClusterDelegation(t *testing.T) {
	give := func(p Permission, ns string) Grant {
		return Grant{User: "dev", Permission: p, Scope: ClusterScope(ns)}
	}
	s := state(nil,
		Grant{ID: "lead-logs", User: "lead", Permission: ClusterLogs, Scope: ClusterScope("shop"), Delegable: true},
		Grant{ID: "lead-yaml", User: "lead", Permission: ClusterYAML, Scope: ClusterScope("shop")})
	g, err := s.Issue("lead", give(ClusterLogs, "shop"))
	want(t, "받은 것을 그대로", err, nil)
	if g.Parent != "lead-logs" {
		t.Errorf("근거 %q", g.Parent)
	}
	_, err = s.Issue("lead", give(ClusterLogs, "bank"))
	want(t, "다른 네임스페이스", err, ErrDenied)
	_, err = s.Issue("lead", give(ClusterConfigMaps, "shop"))
	want(t, "받지 않은 역할", err, ErrDenied)
	_, err = s.Issue("lead", give(ClusterYAML, "shop"))
	want(t, "나눠 줄 수 없게 받은 역할", err, ErrDenied)
	self := give(ClusterLogs, "shop")
	self.User = "lead"
	_, err = s.Issue("lead", self)
	want(t, "자기 자신", err, ErrNotFound)
}

// given 은 최고 관리자에게 자동으로 연결하는 것을 뺀 바인딩이다.
func given(s *State) []Binding {
	return slices.DeleteFunc(s.Bindings(existing), func(b Binding) bool { return b.User == "root" })
}

func TestBindings(t *testing.T) {
	role := func(p Permission) string { return Catalog[p].Role }
	members := []Member{{"devs", "dev"}, {"devs", "lead"}}
	grants := func(expires time.Time) []Grant {
		return []Grant{
			{ID: "a", User: "lead", Permission: ClusterLogs, Scope: ClusterScope("shop"), Delegable: true, Expires: expires},
			{ID: "b", User: "dev", Permission: ClusterLogs, Scope: ClusterScope("shop"), Parent: "a"},
			{ID: "c", Group: "devs", Permission: ClusterYAML, Scope: ClusterScope("shop")},
			{ID: "d", User: "dev", Permission: ClusterYAML, Scope: ClusterScope("shop")},
			{ID: "bad", User: "dev", Permission: ClusterLogs, Scope: ClusterScope("kube-system")}, // 저장된 값이 잘못됐다
			{ID: "other", User: "dev", Permission: PodLogs, Scope: pods("shop", Any)},
		}
	}
	yaml := []Binding{{"dev", "shop", role(ClusterYAML)}, {"lead", "shop", role(ClusterYAML)}}
	all := []Binding{{"dev", "shop", role(ClusterLogs)}, yaml[0], {"lead", "shop", role(ClusterLogs)}, yaml[1]}

	s := state(members, grants(time.Time{})...)
	if got := given(s); !slices.Equal(got, all) {
		t.Errorf("모두: %v", got)
	}
	if got := s.GrantBindings(s.grants["c"], existing); !slices.Equal(got, yaml) {
		t.Errorf("그룹의 권한: %v", got)
	}
	for _, id := range []string{"bad", "other"} {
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
	if got := given(s); !slices.Equal(got, yaml[1:]) {
		t.Errorf("사용 중지: %v", got)
	}
	if got := s.GrantBindings(s.grants["c"], existing); !slices.Equal(got, yaml[1:]) {
		t.Errorf("사용 중지한 그룹원: %v", got)
	}
	// 최고 관리자는 받지 않아도 모든 곳에 있고, 보호하는 네임스페이스에서는 보는 역할만 있다. 사용 중지하면 없다.
	root := func(disabled bool) []Binding {
		return NewState(now, []Unit{{ID: "top"}}, []User{{ID: "r", Unit: "top", Root: true, Disabled: disabled}}, nil, nil, nil).Bindings(existing)
	}
	got := root(false)
	for _, info := range Catalog {
		if info.Role == "" {
			continue
		}
		for _, ns := range existing {
			expect := info.Ready && (!info.Change || !slices.Contains(Protected, ns))
			if slices.Contains(got, Binding{"r", ns, info.Role}) != expect {
				t.Errorf("최고 관리자의 %s %s: 있어야 하나 %v", ns, info.Role, expect)
			}
		}
	}
	if got := root(true); len(got) != 0 {
		t.Errorf("사용 중지한 최고 관리자: %v", got)
	}
}

func TestBindingPatterns(t *testing.T) {
	role := Catalog[ClusterLogs].Role
	for pattern, want := range map[string][]string{
		Any: {"bank", "shop", "shop-a"}, "shop*": {"shop", "shop-a"}, "shop-*": {"shop-a"}, "kube*": nil, "none-*": nil,
		"later": {"later"}, // 이름 하나면 아직 없어도 넣는다
	} {
		s := state(nil, Grant{ID: "g", User: "dev", Permission: ClusterLogs, Scope: ClusterScope(pattern)})
		var expect []Binding
		for _, ns := range want {
			expect = append(expect, Binding{"dev", ns, role})
		}
		if got := given(s); !slices.Equal(got, expect) {
			t.Errorf("%s: %v", pattern, got)
		}
		if got := s.GrantBindings(s.grants["g"], existing); !slices.Equal(got, expect) {
			t.Errorf("%s 의 권한: %v", pattern, got)
		}
	}
	// 받은 패턴 안에서만 나눠 줄 수 있고, 보호하는 네임스페이스는 최고 관리자도 줄 수 없다.
	s := state(nil, Grant{ID: "g", User: "lead", Permission: ClusterLogs, Scope: ClusterScope("shop*"), Delegable: true})
	for ns, expect := range map[string]error{"shop-a": nil, "shop-*": nil, Any: ErrDenied, "bank": ErrDenied} {
		_, err := s.Issue("lead", Grant{User: "dev", Permission: ClusterLogs, Scope: ClusterScope(ns)})
		want(t, ns, err, expect)
	}
	for _, ns := range Protected {
		_, err := s.Issue("root", Grant{User: "dev", Permission: ClusterLogs, Scope: ClusterScope(ns)})
		want(t, ns, err, ErrInvalid)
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
