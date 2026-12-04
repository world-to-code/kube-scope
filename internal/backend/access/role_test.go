package access

import (
	"errors"
	"testing"
	"time"
)

// 역할: 데모 개발자 (네임스페이스는 할당할 때). lead 는 shop 의 pods 이력을 나눠 줄 수 있다.
func devRole() RoleDef {
	return RoleDef{ID: "r-dev", Unit: "team", Name: "개발자", Statements: []RoleStatement{{
		Actions:   []Permission{ResourceHistory, ResourceView},
		Resources: []Scope{{Namespace: AssignNamespace, Resource: "pods", Name: Any}},
	}}}
}

func withRoles(st *State, assignments ...Assignment) *State {
	return st.WithRoles([]RoleDef{devRole(), {ID: "r-top", Unit: "top", Name: "전체 보기", Statements: []RoleStatement{{
		Actions: []Permission{ResourceView}, Resources: []Scope{pods("shop", Any)},
	}}}}, assignments)
}

func TestRoleExpand(t *testing.T) {
	r := devRole()
	got, err := r.Expand(Assignment{ID: "a1", User: "dev", Namespaces: []string{"shop", "web"}})
	if err != nil || len(got) != 4 {
		t.Fatalf("풀기: %v %d", err, len(got))
	}
	for _, g := range got {
		if g.Assignment != "a1" || g.User != "dev" || g.Scope.Namespace == AssignNamespace {
			t.Errorf("푼 권한이 틀렸다: %+v", g)
		}
	}
	for name, a := range map[string]Assignment{
		"자리가 있는데 네임스페이스 없음": {User: "dev"},
		"네임스페이스에 자리 글자":     {User: "dev", Namespaces: []string{AssignNamespace}},
	} {
		if _, err := r.Expand(a); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	fixed := RoleDef{Statements: []RoleStatement{{Actions: []Permission{ResourceView}, Resources: []Scope{pods("shop", Any)}}}}
	if _, err := fixed.Expand(Assignment{User: "dev", Namespaces: []string{"x"}}); !errors.Is(err, ErrInvalid) {
		t.Errorf("자리가 없는 역할에 네임스페이스: %v", err)
	}
	part := RoleDef{Statements: []RoleStatement{{Actions: []Permission{ResourceView}, Resources: []Scope{{Namespace: "team-" + AssignNamespace, Resource: "pods", Name: Any}}}}}
	if _, err := part.Expand(Assignment{User: "dev", Namespaces: []string{"a"}}); !errors.Is(err, ErrInvalid) {
		t.Errorf("자리는 칸 전체여야 한다: %v", err)
	}
}

func TestRoleDefine(t *testing.T) {
	st := withRoles(state(nil))
	// lead 는 shop 의 pods 이력(나눠 줄 수 있음)이 있다. 보기는 이력에 포함된다.
	ok := RoleDef{Unit: "team", Name: "x", Statements: []RoleStatement{{Actions: []Permission{ResourceHistory}, Resources: []Scope{pods("shop", Any)}}}}
	want(t, "역할 관리 권한 없음 (영역은 보임)", st.CreateRole("lead", ok), ErrDenied)
	want(t, "영역이 보이지 않음", st.CreateRole("far", ok), ErrNotFound)
	lead := withRoles(state(nil, Grant{ID: "lead-roles", User: "lead", Permission: RoleDefManage, Scope: Scope{Unit: "team"}}))
	want(t, "가진 권한으로 만들기", lead.CreateRole("lead", ok), nil)
	want(t, "할당할 때 네임스페이스: 한 곳에서라도 줄 수 있으면", lead.CreateRole("lead", RoleDef{Unit: "team", Name: "x", Statements: devRole().Statements}), nil)
	svc := RoleDef{Unit: "team", Name: "x", Statements: []RoleStatement{{Actions: []Permission{ResourceView}, Resources: []Scope{{Namespace: AssignNamespace, Resource: "services", Name: Any}}}}}
	want(t, "어느 네임스페이스에서도 못 주는 종류", lead.CreateRole("lead", svc), ErrDenied)
	exec := ok
	exec.Statements = []RoleStatement{{Actions: []Permission{PodExec}, Resources: []Scope{pods("shop", Any)}}}
	want(t, "없는 exec 을 담기", lead.CreateRole("lead", exec), ErrDenied)
	want(t, "root 는 무엇이든", st.CreateRole("root", RoleDef{Unit: "top", Name: "y", Statements: exec.Statements}), nil)
	want(t, "이름 없음", st.CreateRole("root", RoleDef{Unit: "top", Statements: exec.Statements}), ErrInvalid)
}

func TestRoleVisibleAndAssign(t *testing.T) {
	st := withRoles(state(nil))
	// sub 는 part 에서 권한을 줄 수 있으므로 위 영역(top, team)의 역할이 보인다. far(권한 없음)에게는 보이지 않는다.
	if !st.RoleVisible("sub", st.roles["r-top"]) || st.RoleVisible("far", st.roles["r-top"]) {
		t.Error("역할이 보이는 범위가 틀렸다")
	}
	if n := len(st.Roles("lead")); n != 2 {
		t.Errorf("lead 에게 보이는 역할 %d", n)
	}
	// lead 는 dev(part)에게 shop 개발자 역할을 줄 수 있다. web 은 근거가 없다.
	got, err := st.Assign("lead", Assignment{Role: "r-dev", User: "dev", Namespaces: []string{"shop"}})
	if err != nil || len(got) != 2 || got[0].Parent != "lead-pods" {
		t.Fatalf("할당: %v %+v", err, got)
	}
	_, err = st.Assign("lead", Assignment{Role: "r-dev", User: "dev", Namespaces: []string{"shop", "web"}})
	var ge *GrantError
	if !errors.As(err, &ge) || !errors.Is(err, ErrDenied) {
		t.Errorf("근거 없는 네임스페이스: %v", err)
	}
	_, err = st.Assign("far", Assignment{Role: "r-dev", User: "dev", Namespaces: []string{"shop"}})
	want(t, "보이지 않는 역할", err, ErrNotFound)
	_, err = st.Assign("lead", Assignment{Role: "r-dev", User: "far", Namespaces: []string{"shop"}})
	want(t, "관리하지 않는 사람", err, ErrNotFound)
}

func TestRoleUpdateAndUnassign(t *testing.T) {
	a := Assignment{ID: "a1", Role: "r-dev", User: "dev", Namespaces: []string{"shop"}}
	grants := []Grant{
		{ID: "g-hist", User: "dev", Permission: ResourceHistory, Scope: pods("shop", Any), Parent: "lead-pods", Assignment: "a1"},
		{ID: "g-view", User: "dev", Permission: ResourceView, Scope: pods("shop", Any), Parent: "lead-pods", Assignment: "a1"},
	}
	roleMgr := Grant{ID: "lead-roles", User: "lead", Permission: RoleDefManage, Scope: Scope{Unit: "team"}}
	st := withRoles(state(nil, append(grants, roleMgr)...), a)

	// 보기 항목을 빼고 이벤트를 더한다: 이벤트는 lead 가 줄 수 없다 → 아무것도 바꾸지 않는다
	next := devRole()
	next.Statements[0].Actions = []Permission{ResourceHistory, ResourceEvents}
	_, err := st.UpdateRole("lead", next)
	want(t, "줄 수 없는 항목 더하기", err, ErrDenied)

	// 보기만 뺀다
	next.Statements[0].Actions = []Permission{ResourceHistory}
	sync, err := st.UpdateRole("lead", next)
	if err != nil || len(sync.Add) != 0 || len(sync.Remove) != 1 || sync.Remove[0] != "g-view" {
		t.Fatalf("빼기: %v %+v", err, sync)
	}
	// root 가 이벤트를 더하면 할당에 새 권한이 생긴다
	next.Statements[0].Actions = []Permission{ResourceHistory, ResourceView, ResourceEvents}
	sync, err = st.UpdateRole("root", next)
	if err != nil || len(sync.Add) != 1 || sync.Add[0].Assignment != "a1" || sync.Add[0].Permission != ResourceEvents || len(sync.Remove) != 0 {
		t.Fatalf("더하기: %v %+v", err, sync)
	}
	// 끝난 할당은 그대로 둔다
	ended := a
	ended.Expires = now.Add(-time.Hour)
	if sync, err := withRoles(state(nil, append(grants, roleMgr)...), ended).UpdateRole("root", next); err != nil || len(sync.Add) != 0 {
		t.Errorf("끝난 할당: %v %+v", err, sync)
	}

	want(t, "할당이 있는 역할 지우기", st.DeleteRole("root", "r-dev"), ErrDenied)
	want(t, "할당이 없는 역할 지우기", st.DeleteRole("root", "r-top"), nil)
	want(t, "역할이 있는 영역 지우기", st.DeleteUnit("root", "team"), ErrDenied)

	_, err = st.Unassign("lead", "a1")
	want(t, "lead 가 준 할당 거두기", err, nil)
	_, err = st.Unassign("peer", "a1") // 같은 영역의 다른 관리자: 보이지만 그 사람이 준 권한이 아니다
	want(t, "남이 준 할당", err, ErrDenied)
	_, err = st.Unassign("far", "a1")
	want(t, "보이지 않는 할당", err, ErrNotFound)
	if n := len(st.Assignments("lead")); n != 1 {
		t.Errorf("lead 에게 보이는 할당 %d", n)
	}
}
