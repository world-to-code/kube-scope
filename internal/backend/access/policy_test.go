package access

import (
	"errors"
	"testing"
	"time"
)

var now = time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)

// 전체(top) → 팀(team) → 파트(part), 전체 → 다른 팀(other)
var units = []Unit{{ID: "top"}, {ID: "team", Parent: "top"}, {ID: "part", Parent: "team"}, {ID: "other", Parent: "top"}}

var users = []User{
	{ID: "root", Unit: "top", Root: true},
	{ID: "lead", Unit: "team"}, {ID: "peer", Unit: "team"}, {ID: "boss", Unit: "team"},
	{ID: "sub", Unit: "team"}, {ID: "dev", Unit: "part"}, {ID: "far", Unit: "other"},
}

var groups = []Group{{ID: "devs", Unit: "part"}, {ID: "leads", Unit: "team"}, {ID: "strong", Unit: "part"}}

func pods(ns, name string) Scope { return Scope{Namespace: ns, Resource: "pods", Name: name} }

func config(key string) Scope {
	return Scope{Namespace: "shop", Resource: "configmaps", Name: "app", Key: key}
}

// admin 은 unit 에 대한 관리 권한 여러 개를 만든다.
func admin(user, unit string, parent map[Permission]string) []Grant {
	var out []Grant
	for _, p := range []Permission{UnitDelete, UserUpdate, UserDisable, UserDelete, GroupDelete, MemberAdd, MemberRemove, GrantCreate, GrantRevoke} {
		out = append(out, Grant{ID: user + "/" + string(p), User: user, Permission: p, Scope: Scope{Unit: unit}, Delegable: true, Parent: parent[p]})
	}
	return out
}

func base() []Grant {
	g := admin("lead", "team", nil)
	g = append(g, admin("peer", "team", nil)...)
	g = append(g, admin("boss", "top", nil)...)
	g = append(g, admin("sub", "part", map[Permission]string{GrantCreate: "lead/grant.create"})...)
	return append(g,
		Grant{ID: "lead-pods", User: "lead", Permission: ResourceHistory, Scope: pods("shop", Any), Delegable: true},
		Grant{ID: "lead-keys", User: "lead", Permission: ConfigKeys, Scope: config("a"), Delegable: true},
		Grant{ID: "lead-private", User: "lead", Permission: ResourceView, Scope: pods("private", Any)},
		Grant{ID: "strong-all", Group: "strong", Permission: ResourceView, Scope: pods(Any, Any)},
		Grant{ID: "dev-upper", User: "dev", Permission: ResourceView, Scope: pods("upper", Any)},
	)
}

func state(members []Member, extra ...Grant) *State {
	return NewState(now, units, users, groups, members, append(base(), extra...))
}

func want(t *testing.T, name string, got, want error) {
	t.Helper()
	if !errors.Is(got, want) || want == nil && got != nil {
		t.Errorf("%s: %v, 기대 %v", name, got, want)
	}
}

func TestCanScopes(t *testing.T) {
	grant := func(p Permission, sc Scope) Grant { return Grant{ID: "x", User: "far", Permission: p, Scope: sc} }
	for _, c := range []struct {
		name string
		have Grant
		p    Permission
		sc   Scope
		ok   bool
	}{
		{"같은 리소스", grant(ResourceView, pods("shop", "a")), ResourceView, pods("shop", "a"), true},
		{"다른 이름", grant(ResourceView, pods("shop", "a")), ResourceView, pods("shop", "b"), false},
		{"이름 하나로 전체를 묻는다", grant(ResourceView, pods("shop", "a")), ResourceView, pods("shop", Any), false},
		{"다른 네임스페이스", grant(ResourceView, pods("shop", Any)), ResourceView, pods("pay", "a"), false},
		{"보기는 이력을 포함하지 않는다", grant(ResourceView, pods("shop", Any)), ResourceHistory, pods("shop", "a"), false},
		{"이력은 보기를 포함한다", grant(ResourceHistory, pods("shop", Any)), ResourceView, pods("shop", "a"), true},
		{"삭제와 수정은 따로다", grant(ResourceDelete, pods("shop", Any)), ResourcePatch, pods("shop", "a"), false},
		{"모든 네임스페이스에 클러스터 범위는 없다", grant(ResourceView, Scope{Namespace: Any, Resource: Any, Group: Any, Name: Any}), ResourceView, Scope{Resource: "nodes", Name: "n"}, false},
		{"클러스터 범위에 네임스페이스는 없다", grant(ResourceView, Scope{Group: Any, Resource: Any, Name: Any}), ResourceView, pods("shop", "a"), false},
		{"같은 이름의 다른 API 그룹", grant(ResourceView, Scope{Namespace: Any, Group: "a.io", Resource: "pods", Name: Any}), ResourceView, pods("shop", "a"), false},
		{"키 하나의 수정은 그 키의 값 보기를 포함한다", grant(ConfigEdit, config("a")), ConfigValues, config("a"), true},
		{"키 하나의 수정은 다른 키의 이름도 안 보인다", grant(ConfigEdit, config("a")), ConfigKeys, config("b"), false},
		{"키 이름 보기는 값을 포함하지 않는다", grant(ConfigKeys, config(Any)), ConfigValues, config("a"), false},
		{"리소스 보기는 키 이름을 포함하지 않는다", grant(ResourceView, Scope{Namespace: Any, Group: Any, Resource: Any, Name: Any}), ConfigKeys, config("a"), false},
		{"관리 권한은 아래 영역까지", grant(UserCreate, Scope{Unit: "team"}), UserView, Scope{Unit: "part"}, true},
		{"관리 권한은 위로 가지 않는다", grant(UserCreate, Scope{Unit: "part"}), UserView, Scope{Unit: "team"}, false},
		{"옆 영역", grant(UserCreate, Scope{Unit: "team"}), UserView, Scope{Unit: "other"}, false},
		{"없는 영역", grant(UserCreate, Scope{Unit: "team"}), UserView, Scope{Unit: "none"}, false},
		{"없는 권한", grant("nope", pods("shop", Any)), "nope", pods("shop", "a"), false},
	} {
		if got := NewState(now, units, users, groups, nil, []Grant{c.have}).Can("far", c.p, c.sc); got != c.ok {
			t.Errorf("%s: %v, 기대 %v", c.name, got, c.ok)
		}
	}
	s := NewState(now, units, users, groups, nil, nil)
	if s.Can("far", ResourceView, pods("shop", "a")) || s.Can("none", ResourceView, pods("shop", "a")) || s.Can("", UserView, Scope{Unit: "top"}) {
		t.Error("준 적이 없는데 허용했다")
	}
	if !s.Can("root", ResourceView, pods("shop", "a")) {
		t.Error("root 가 거부됐다")
	}
}

func TestExpiryAndChain(t *testing.T) {
	past, future := now, now.Add(time.Hour)
	g := func(id, user, parent string, exp time.Time) Grant {
		return Grant{ID: id, User: user, Permission: ResourceView, Scope: pods("x", Any), Parent: parent, Expires: exp}
	}
	for _, c := range []struct {
		name   string
		grants []Grant
		ok     bool
	}{
		{"아직 남음", []Grant{g("a", "dev", "", future)}, true},
		{"만료 시각이 되면 끝", []Grant{g("a", "dev", "", past)}, false},
		{"근거가 만료", []Grant{g("a", "lead", "", past), g("b", "dev", "a", future)}, false},
		{"두 단계 위가 만료", []Grant{g("a", "boss", "", past), g("b", "lead", "a", time.Time{}), g("c", "dev", "b", time.Time{})}, false},
		{"근거가 없음", []Grant{g("b", "dev", "gone", time.Time{})}, false},
		{"근거가 돌고 돈다", []Grant{g("a", "dev", "b", time.Time{}), g("b", "dev", "a", time.Time{})}, false},
	} {
		if got := NewState(now, units, users, groups, nil, c.grants).Can("dev", ResourceView, pods("x", "p")); got != c.ok {
			t.Errorf("%s: %v, 기대 %v", c.name, got, c.ok)
		}
	}
}

func TestIssue(t *testing.T) {
	s := state([]Member{{Group: "leads", User: "far"}},
		Grant{ID: "leads-admin", Group: "leads", Permission: GroupView, Scope: Scope{Unit: "team"}},
		Grant{ID: "short", User: "lead", Permission: ResourceEvents, Scope: pods("tmp", Any), Delegable: true, Expires: now.Add(time.Hour)})
	to := func(user string, p Permission, sc Scope) Grant { return Grant{User: user, Permission: p, Scope: sc} }
	with := func(g Grant, f func(*Grant)) Grant { f(&g); return g }
	for _, c := range []struct {
		name, actor string
		g           Grant
		err         error
		parent      string
	}{
		{"가진 만큼", "lead", to("dev", ResourceHistory, pods("shop", Any)), nil, "lead-pods"},
		{"더 좁게, 포함된 동작", "lead", to("dev", ResourceView, pods("shop", "a")), nil, "lead-pods"},
		{"그룹에", "lead", Grant{Group: "devs", Permission: ResourceView, Scope: pods("shop", Any)}, nil, "lead-pods"},
		{"받은 근거 값은 무시", "lead", with(to("dev", ResourceView, pods("shop", "a")), func(g *Grant) { g.Parent = "strong-all" }), nil, "lead-pods"},
		{"더 넓은 이름", "lead", to("dev", ConfigKeys, config(Any)), ErrDenied, ""},
		{"다른 네임스페이스", "lead", to("dev", ResourceView, pods(Any, Any)), ErrDenied, ""},
		{"없는 동작", "lead", to("dev", ResourceEvents, pods("shop", "a")), ErrDenied, ""},
		{"나눠 줄 수 없는 권한", "lead", to("dev", ResourceView, pods("private", "a")), ErrDenied, ""},
		{"근거보다 오래", "lead", to("dev", ResourceEvents, pods("tmp", "a")), ErrDenied, ""},
		{"근거 안의 기간", "lead", with(to("dev", ResourceEvents, pods("tmp", "a")), func(g *Grant) { g.Expires = now.Add(time.Minute) }), nil, "short"},
		{"이미 지난 만료", "lead", with(to("dev", ResourceView, pods("shop", "a")), func(g *Grant) { g.Expires = now }), ErrInvalid, ""},
		{"아래 영역의 관리자", "lead", to("dev", UserUpdate, Scope{Unit: "part"}), nil, "lead/user.update"},
		{"같은 급의 관리자", "lead", to("dev", UserUpdate, Scope{Unit: "team"}), ErrDenied, ""},
		{"더 높은 관리자", "lead", to("dev", UserUpdate, Scope{Unit: "top"}), ErrDenied, ""},
		{"없는 영역도 같은 답", "lead", to("dev", UserUpdate, Scope{Unit: "none"}), ErrDenied, ""},
		{"자기에게", "lead", to("lead", ResourceView, pods("shop", "a")), ErrNotFound, ""},
		{"같은 급에게", "lead", to("peer", ResourceView, pods("shop", "a")), ErrNotFound, ""},
		{"상위에게", "lead", to("boss", ResourceView, pods("shop", "a")), ErrNotFound, ""},
		{"root 에게", "boss", to("root", ResourceView, pods("shop", "a")), ErrNotFound, ""},
		{"옆 영역에게", "lead", to("far", ResourceView, pods("shop", "a")), ErrNotFound, ""},
		{"없는 사용자에게", "lead", to("none", ResourceView, pods("shop", "a")), ErrNotFound, ""},
		{"같은 급 관리 권한이 있는 그룹에", "lead", Grant{Group: "leads", Permission: ResourceView, Scope: pods("shop", "a")}, ErrNotFound, ""},
		{"대상이 없음", "lead", Grant{Permission: ResourceView, Scope: pods("shop", "a")}, ErrInvalid, ""},
		{"대상이 둘", "lead", Grant{User: "dev", Group: "devs", Permission: ResourceView, Scope: pods("shop", "a")}, ErrInvalid, ""},
		{"관리 권한이 없는 사람", "far", to("dev", ResourceView, pods("shop", "a")), ErrNotFound, ""},
		{"root", "root", to("boss", ResourceView, pods(Any, Any)), nil, ""},
		{"예전 권한은 root 도 못 준다", "root", to("dev", ClusterLogs, ClusterScope("shop")), ErrInvalid, ""},
		{"맨 위에만 주는 권한을 아래 영역에", "root", to("dev", SIEMAlertView, Scope{Unit: "part"}), ErrInvalid, ""},
		{"쓸 수 없는 리소스", "root", to("dev", ConfigKeys, Scope{Namespace: "a", Resource: "pods", Name: "x", Key: "k"}), ErrInvalid, ""},
		{"키가 빠짐", "root", to("dev", ConfigKeys, config("")), ErrInvalid, ""},
		{"키를 쓰지 않는 권한에 키", "root", to("dev", ResourceView, config("a")), ErrInvalid, ""},
		{"리소스 권한에 영역", "root", to("dev", ResourceView, Scope{Unit: "top", Namespace: "a", Resource: "pods", Name: "x"}), ErrInvalid, ""},
	} {
		g, err := s.Issue(c.actor, c.g)
		want(t, c.name, err, c.err)
		if err == nil && g.Parent != c.parent {
			t.Errorf("%s: 근거 %q, 기대 %q", c.name, g.Parent, c.parent)
		}
	}
}

func TestVisibility(t *testing.T) {
	s := state([]Member{{Group: "leads", User: "dev"}},
		Grant{ID: "leads-admin", Group: "leads", Permission: GroupView, Scope: Scope{Unit: "team"}},
		Grant{ID: "given", User: "sub", Permission: ResourceView, Scope: pods("shop", Any), Parent: "lead-pods", Delegable: true},
		Grant{ID: "given2", Group: "devs", Permission: ResourceView, Scope: pods("shop", "a"), Parent: "given"})
	for _, c := range []struct {
		actor, target string
		err           error
	}{
		{"root", "boss", nil}, {"boss", "lead", nil}, {"lead", "sub", nil},
		{"lead", "boss", ErrNotFound}, {"lead", "peer", ErrNotFound}, {"lead", "lead", ErrNotFound},
		{"sub", "lead", ErrNotFound}, {"boss", "root", ErrNotFound},
		// 그룹으로 받은 관리 권한도 본다: dev 는 part 에 있지만 team 을 관리하는 그룹에 들어 있다.
		{"lead", "dev", ErrNotFound}, {"boss", "dev", nil},
	} {
		_, err := s.User(c.actor, c.target, UserView)
		want(t, c.actor+" → "+c.target, err, c.err)
	}
	for _, c := range []struct {
		actor, grant string
		err          error
	}{
		{"lead", "given", nil}, {"lead", "given2", nil}, {"root", "given", nil},
		{"lead", "dev-upper", ErrNotFound}, {"lead", "strong-all", ErrNotFound}, {"lead", "lead-pods", ErrNotFound},
		{"sub", "given", ErrNotFound}, {"sub", "given2", nil}, {"peer", "given", ErrNotFound}, {"boss", "given", ErrNotFound},
	} {
		for _, p := range []Permission{GrantView, GrantRevoke} {
			_, err := s.Grant(c.actor, c.grant, p)
			want(t, c.actor+" "+string(p)+" "+c.grant, err, c.err)
		}
	}
	for _, g := range s.Effective("sub") {
		if g.ID != "" || g.Parent != "" || g.User != "" || g.Group != "" {
			t.Errorf("내 권한에 출처가 나왔다: %+v", g)
		}
	}
}

// 사용 중지된 상위 관리자도 숨긴다. 보이면 다시 켜서 쓸 수 있다.
func TestDisabled(t *testing.T) {
	us := append([]User{}, users...)
	for i := range us {
		us[i].Disabled = us[i].ID == "peer" || us[i].ID == "dev" || us[i].ID == "sub"
	}
	s := NewState(now, units, us, groups, nil, base())
	if s.Can("peer", UserView, Scope{Unit: "part"}) {
		t.Error("사용 중지된 사용자가 허용됐다")
	}
	want(t, "중지된 같은 급을 켠다", s.EnableUser("lead", "peer"), ErrNotFound)
	want(t, "줄 수 없는 권한이 있는 사용자를 켠다", s.EnableUser("lead", "dev"), ErrDenied)
	want(t, "모두 줄 수 있는 사용자를 켠다", s.EnableUser("lead", "sub"), nil)
	want(t, "root 는 모두 켤 수 있다", s.EnableUser("root", "peer"), nil)
	want(t, "마지막 root 중지", s.DisableUser("root", "root"), ErrDenied)
	want(t, "마지막 root 삭제", s.DeleteUser("root", "root"), ErrDenied)
}

func TestInvite(t *testing.T) {
	members := []Member{{Group: "strong", User: "sub"}}
	plain := state(nil)
	want(t, "모두 줄 수 있는 사용자", plain.InviteUser("boss", "far"), ErrDenied) // boss 에게는 초대 권한이 없다
	invite := Grant{ID: "invite", User: "lead", Permission: UserInvite, Scope: Scope{Unit: "team"}}
	s := state(nil, invite)
	want(t, "모두 줄 수 있는 사용자", s.InviteUser("lead", "sub"), nil)
	want(t, "상위가 준 권한이 있는 사용자", s.InviteUser("lead", "dev"), ErrDenied)
	want(t, "같은 급", s.InviteUser("lead", "peer"), ErrNotFound)
	want(t, "자기", s.InviteUser("lead", "lead"), ErrNotFound)
	want(t, "더 강한 그룹에 든 사용자", state(members, invite).InviteUser("lead", "sub"), ErrDenied)
	late := Grant{ID: "late", User: "sub", Permission: ResourceView, Scope: pods("secret", Any)}
	want(t, "그 사이에 더 강한 권한이 생겼다", state(nil, invite, late).InviteUser("lead", "sub"), ErrDenied)
	want(t, "그 사이에 초대 권한이 없어졌다", plain.InviteUser("lead", "sub"), ErrDenied)
	us := append([]User{}, users...)
	for i := range us {
		us[i].Disabled = us[i].ID == "sub"
	}
	want(t, "사용 중지된 사용자", NewState(now, units, us, groups, nil, append(base(), invite)).InviteUser("lead", "sub"), ErrDenied)
	want(t, "연결 끊기", s.UnlinkUser("lead", "dev"), nil)
	want(t, "root 의 연결 끊기", s.UnlinkUser("root", "root"), ErrDenied)
	want(t, "상위의 연결 끊기", s.UnlinkUser("lead", "boss"), ErrNotFound)
}

func TestMembersAndDelete(t *testing.T) {
	s := state([]Member{{Group: "strong", User: "dev"}, {Group: "devs", User: "peer"}},
		Grant{ID: "ok", Group: "devs", Permission: ResourceView, Scope: pods("shop", Any), Parent: "lead-pods"},
		Grant{ID: "dead", Group: "leads", Permission: ResourceView, Scope: pods("x", Any), Expires: now})
	want(t, "줄 수 있는 그룹에 넣기", s.AddMember("lead", "devs", "sub"), nil)
	want(t, "더 강한 그룹에 넣기", s.AddMember("lead", "strong", "sub"), ErrDenied)
	want(t, "만료된 권한도 줄 수 있어야 한다", s.AddMember("lead", "leads", "sub"), ErrDenied)
	want(t, "자기를 넣기", s.AddMember("lead", "devs", "lead"), ErrNotFound)
	want(t, "더 강한 그룹에서 빼기", s.RemoveMember("lead", "strong", "dev"), ErrDenied)
	want(t, "들어 있지 않은 사람 빼기", s.RemoveMember("lead", "devs", "sub"), ErrNotFound)
	want(t, "상위가 준 권한이 있는 사용자 삭제", s.DeleteUser("lead", "dev"), ErrDenied)
	want(t, "숨은 구성원이 있는 그룹 삭제", s.DeleteGroup("lead", "devs"), ErrDenied)
	want(t, "상위가 준 권한이 있는 그룹 삭제", s.DeleteGroup("lead", "strong"), ErrDenied)
	want(t, "root 의 그룹 삭제", s.DeleteGroup("root", "devs"), nil)
	want(t, "쓰는 영역 삭제", s.DeleteUnit("lead", "part"), ErrDenied)
	want(t, "상위 영역은 없는 것과 같다", s.DeleteUnit("lead", "top"), ErrNotFound)
	want(t, "맨 위 영역 삭제", s.DeleteUnit("root", "top"), ErrDenied)
}

func TestCatalog(t *testing.T) {
	for p, info := range Catalog {
		if info.Label == "" || info.Keyed && info.Management {
			t.Errorf("%s: 설명이나 범위가 틀렸다", p)
		}
		for _, q := range info.Implies {
			other, ok := Catalog[q]
			if !ok || other.Management != info.Management || info.Ready && !other.Ready || Implies(q, p) {
				t.Errorf("%s 가 포함하는 %s 가 틀렸다", p, q)
			}
		}
	}
}

func TestMatchName(t *testing.T) {
	for _, c := range []struct {
		have, want string
		ok         bool
	}{
		{"web-*", "web-1", true}, {"web-*", "web-", true}, {"web-*", "web", false}, {"web-*", "my-web-1", false},
		{"*", "", true}, {"*", "a*b", true}, {"web-*", "*", false}, {"web-*", "web-a-*", true}, {"web-a-*", "web-*", false},
		{"web-*", "web*", false}, {"a*b", "a*", false}, {"a*b", "ab", true}, {"ab*ba", "aba", false}, {"a*b*c", "a-b-b-c", true},
		{"*a*", "b*a*", true}, {"*a*", "b*", false}, {"a.b", "axb", false},
	} {
		if got := MatchName(c.have, c.want); got != c.ok {
			t.Errorf("MatchName(%q, %q) = %v", c.have, c.want, got)
		}
	}
	// 덮는다고 답했으면 want 에 맞는 값은 모두 have 에도 맞아야 한다. 나눠 준 권한이 근거보다 넓어지면 안 된다.
	var all func(chars string, n int) []string
	all = func(chars string, n int) []string {
		out := []string{""}
		if n > 0 {
			for _, v := range all(chars, n-1) {
				for _, c := range chars {
					out = append(out, v+string(c))
				}
			}
		}
		return out
	}
	values, covered := all("ab", 5), 0
	for _, have := range all("ab*", 4) {
		for _, want := range all("ab*", 4) {
			if !MatchName(have, want) {
				continue
			}
			covered++
			for _, v := range values {
				if MatchName(want, v) && !MatchName(have, v) {
					t.Fatalf("%q 는 %q 를 덮는다고 했지만 %q 는 벗어난다", have, want, v)
				}
			}
		}
	}
	if covered < 1000 {
		t.Errorf("비교한 쌍이 %d개뿐이다", covered)
	}
}

func TestDelegateNarrower(t *testing.T) {
	owner := func(v string) Scope { return Scope{Namespace: "shop", Resource: "pods", Owner: v} }
	const web, admin = "apps/deployments/web", "apps/deployments/web-admin"
	for _, c := range []struct {
		name string
		have Scope
		give Scope
		err  error
	}{
		{"앞부분을 더 좁게", pods("shop", "web-*"), pods("shop", "web-a-*"), nil},
		{"앞부분을 더 넓게", pods("shop", "web-*"), pods("shop", "*"), ErrDenied},
		{"네임스페이스를 더 넓게", pods("team-a-*", "*"), pods("team-*", "*"), ErrDenied},
		{"모든 이름에서 워크로드로", pods("shop", Any), owner(web), nil},
		{"앞부분으로는 워크로드를 줄 수 없다", pods("shop", "web-*"), owner(web), ErrDenied},
		{"워크로드로는 이름을 줄 수 없다", owner(web), pods("shop", "web-1"), ErrDenied},
		{"같은 워크로드", owner(web), owner(web), nil},
		{"이름이 비슷한 워크로드", owner(web), owner(admin), ErrDenied},
		{"근거가 있어도 이름과 워크로드를 함께 쓸 수 없다", pods("shop", Any), Scope{Namespace: "shop", Resource: "pods", Name: "a", Owner: web}, ErrInvalid},
		{"클러스터 범위에는 워크로드가 없다", Scope{Resource: "pods", Name: Any}, Scope{Resource: "pods", Owner: web}, ErrInvalid},
		{"워크로드에는 * 를 쓸 수 없다", pods("shop", Any), owner("apps/deployments/*"), ErrInvalid},
		{"별이 너무 많다", pods("shop", Any), pods("shop", "a*b*c*d*e"), ErrInvalid},
		{"별을 잇달아 쓸 수 없다", pods("shop", Any), pods("shop", "a**"), ErrInvalid},
	} {
		s := state(nil, Grant{ID: "src", User: "lead", Permission: ResourceEvents, Scope: c.have, Delegable: true})
		_, err := s.Issue("lead", Grant{User: "dev", Permission: ResourceEvents, Scope: c.give})
		want(t, c.name, err, c.err)
	}
	s := state(nil)
	want(t, "종류의 일부에 *", s.Validate(ResourceView, Scope{Namespace: "a", Resource: "pod*", Name: "a"}), ErrInvalid)
	_, err := s.IssueAll("root", []Grant{{User: "dev", Permission: ResourceView, Scope: pods("a", "b")}, {User: "dev", Permission: ResourceDelete, Scope: pods("a", "b")}})
	var ge *GrantError
	if !errors.As(err, &ge) || ge.Index != 1 || !errors.Is(err, ErrInvalid) {
		t.Errorf("몇 번째가 틀렸는지: %v", err)
	}
}

func TestMoveMember(t *testing.T) {
	members := []Member{{Group: "devs", User: "dev"}}
	s := state(members)
	want(t, "옮기기", s.MoveMember("root", "devs", "strong", "dev"), nil)
	want(t, "들어 있지 않은 그룹에서", s.MoveMember("root", "strong", "devs", "dev"), ErrNotFound)
	want(t, "같은 그룹으로", s.MoveMember("root", "devs", "devs", "dev"), ErrInvalid)
	want(t, "줄 수 없는 권한이 있는 그룹으로", s.MoveMember("lead", "devs", "strong", "dev"), ErrDenied)
	want(t, "보이지 않는 그룹으로", s.MoveMember("sub", "devs", "leads", "dev"), ErrNotFound)
}

// 요청으로만 받는 권한은 바로 줄 수 없고, 승인할 때도 한도를 넘지 못한다.
func TestRequestOnly(t *testing.T) {
	now := time.Now()
	st := NewState(now, units, users, nil, nil, nil)
	node := Scope{Resource: "nodes", Name: "n1"}
	g := Grant{User: "dev", Permission: NodeShell, Scope: node, Expires: now.Add(30 * time.Minute)}
	if _, err := st.Issue("root", g); !errors.Is(err, ErrInvalid) {
		t.Errorf("바로 줬다: %v", err)
	}
	if _, err := st.IssueRequested("root", g); err != nil {
		t.Errorf("승인하지 못했다: %v", err)
	}
	g.Expires = now.Add(32 * time.Minute)
	if _, err := st.IssueRequested("root", g); !errors.Is(err, ErrInvalid) {
		t.Errorf("30분(여유 1분)을 넘겼다: %v", err)
	}
	if !st.Can("root", NodeShell, node) {
		t.Error("최고 관리자는 요청 없이 연다")
	}
}
