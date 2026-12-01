package access

import (
	"slices"
	"testing"
	"time"
)

func TestClusterScope(t *testing.T) {
	s := state(nil)
	for _, p := range []Permission{ClusterConfigMaps, ClusterLogs, ClusterYAML} {
		want(t, string(p), s.Validate(p, ClusterScope("demo")), nil)
	}
	for _, ns := range []string{"", Any, "demo-*", "Demo", "-demo", "demo-", "a/b", "demo\n"} {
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

func TestBindings(t *testing.T) {
	role := func(p Permission) string { return Catalog[p].Role }
	members := []Member{{"devs", "dev"}, {"devs", "lead"}}
	grants := func(expires time.Time) []Grant {
		return []Grant{
			{ID: "a", User: "lead", Permission: ClusterLogs, Scope: ClusterScope("shop"), Delegable: true, Expires: expires},
			{ID: "b", User: "dev", Permission: ClusterLogs, Scope: ClusterScope("shop"), Parent: "a"},
			{ID: "c", Group: "devs", Permission: ClusterYAML, Scope: ClusterScope("shop")},
			{ID: "d", User: "dev", Permission: ClusterYAML, Scope: ClusterScope("shop")},
			{ID: "bad", User: "dev", Permission: ClusterLogs, Scope: ClusterScope(Any)}, // 저장된 값이 잘못됐다
			{ID: "other", User: "dev", Permission: PodLogs, Scope: pods("shop", Any)},
		}
	}
	yaml := []Binding{{"dev", "shop", role(ClusterYAML)}, {"lead", "shop", role(ClusterYAML)}}
	all := []Binding{{"dev", "shop", role(ClusterLogs)}, yaml[0], {"lead", "shop", role(ClusterLogs)}, yaml[1]}

	s := state(members, grants(time.Time{})...)
	if got := s.Bindings(); !slices.Equal(got, all) {
		t.Errorf("모두: %v", got)
	}
	if got := s.GrantBindings(s.grants["c"]); !slices.Equal(got, yaml) {
		t.Errorf("그룹의 권한: %v", got)
	}
	for _, id := range []string{"bad", "other"} {
		if got := s.GrantBindings(s.grants[id]); got != nil {
			t.Errorf("%s: %v", id, got)
		}
	}
	// 근거가 만료되면 거기서 나온 것도 없어진다.
	s = state(members, grants(now.Add(-time.Second))...)
	if got := s.Bindings(); !slices.Equal(got, yaml) {
		t.Errorf("만료: %v", got)
	}
	if got := s.GrantBindings(s.grants["b"]); got != nil {
		t.Errorf("만료된 근거: %v", got)
	}
	// 사용 중지하면 직접 받은 것도 그룹으로 받은 것도 없어진다.
	off := s.users["dev"]
	off.Disabled = true
	s.users["dev"] = off
	if got := s.Bindings(); !slices.Equal(got, yaml[1:]) {
		t.Errorf("사용 중지: %v", got)
	}
	if got := s.GrantBindings(s.grants["c"]); !slices.Equal(got, yaml[1:]) {
		t.Errorf("사용 중지한 그룹원: %v", got)
	}
	// 최고 관리자도 직접 받지 않으면 없다.
	r := NewState(now, []Unit{{ID: "top"}}, []User{{ID: "r", Unit: "top", Root: true}}, nil, nil, nil)
	if got := r.Bindings(); len(got) != 0 {
		t.Errorf("최고 관리자: %v", got)
	}
	_, err := r.Issue("r", Grant{User: "r", Permission: ClusterLogs, Scope: ClusterScope("shop")})
	want(t, "최고 관리자가 자신에게", err, nil)
}
