package store

import (
	"errors"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

func TestRoleAssignSyncAndUnassign(t *testing.T) {
	w, must := newAccessWorld(t)
	pods := access.Scope{Namespace: access.AssignNamespace, Resource: "pods", Name: "*"}
	role := access.RoleDef{Unit: w.top, Name: "개발자", Description: "파드 보기", Statements: []access.RoleStatement{{
		Actions: []access.Permission{access.ResourceView}, Resources: []access.Scope{pods},
	}}}
	id := must(w.CreateRole(w.ctx, w.root, role))
	dev := must(w.CreateUser(w.ctx, w.root, w.part, "dev"))

	// 두 네임스페이스에 할당하면 권한 2개가 할당에 묶여 생긴다
	a := must(w.AssignRole(w.ctx, w.root, access.Assignment{Role: id, User: dev, Namespaces: []string{"shop", "web"}}))
	if n := w.count(t, `select count(*) from access_grant where assignment_id = $1 and user_id = $2`, a, dev); n != 2 {
		t.Fatalf("할당 권한 %d", n)
	}
	can := func(p access.Permission, ns string) bool {
		st, err := w.LoadAccess(w.ctx)
		must("", err)
		return st.Can(dev, p, access.Scope{Namespace: ns, Resource: "pods", Name: "a"})
	}
	if !can(access.ResourceView, "web") || can(access.ResourceView, "other") {
		t.Fatal("할당한 범위가 틀렸다")
	}

	// 하나만 거둘 수 없다
	var one string
	if err := w.pool.QueryRow(w.ctx, `select id::text from access_grant where assignment_id = $1 limit 1`, a).Scan(&one); err != nil {
		t.Fatal(err)
	}
	if err := w.RevokeGrant(w.ctx, w.root, one); !errors.Is(err, access.ErrInvalid) {
		t.Errorf("역할 권한 하나 거두기: %v", err)
	}

	// 역할에 이벤트를 더하면 받은 사람에게도 생긴다
	role.ID = id
	role.Statements[0].Actions = []access.Permission{access.ResourceView, access.ResourceEvents}
	must("", w.UpdateRole(w.ctx, w.root, role))
	if !can(access.ResourceEvents, "shop") {
		t.Error("고친 역할이 받은 사람에게 반영되지 않았다")
	}
	// 보기를 빼면 (이벤트가 보기를 포함하므로) 보기 권한 행만 사라진다
	role.Statements[0].Actions = []access.Permission{access.ResourceEvents}
	must("", w.UpdateRole(w.ctx, w.root, role))
	if n := w.count(t, `select count(*) from access_grant where assignment_id = $1`, a); n != 2 {
		t.Errorf("고친 뒤 권한 %d", n)
	}

	if err := w.DeleteRole(w.ctx, w.root, id); !errors.Is(err, access.ErrDenied) {
		t.Errorf("할당이 있는 역할 지우기: %v", err)
	}
	must("", w.Unassign(w.ctx, w.root, a))
	if n := w.count(t, `select count(*) from access_grant where user_id = $1`, dev); n != 0 || can(access.ResourceEvents, "shop") {
		t.Errorf("할당을 거둔 뒤 권한 %d", n)
	}
	must("", w.DeleteRole(w.ctx, w.root, id))

	// 감사 기록
	for _, action := range []string{"role.create", "role.update", "role.assign", "role.unassign", "role.delete"} {
		if n := w.count(t, `select count(*) from audit_log where action = $1 and outcome = 'allowed'`, action); n == 0 {
			t.Errorf("%s 기록 없음", action)
		}
	}
	var name string
	if err := w.pool.QueryRow(w.ctx, `select detail->>'roleName' from audit_log where action = 'role.assign'`).Scan(&name); err != nil || name != "개발자" {
		t.Errorf("할당 기록의 역할 이름: %q %v", name, err)
	}
}

func TestRoleLeadLimits(t *testing.T) {
	w, must := newAccessWorld(t)
	shop := access.Scope{Namespace: "shop", Resource: "pods", Name: "*"}
	must(w.CreateGrant(w.ctx, w.root, access.Grant{User: w.lead.ID, Permission: access.ResourceView, Scope: shop, Delegable: true}))
	must(w.CreateGrant(w.ctx, w.root, access.Grant{User: w.lead.ID, Permission: access.RoleDefManage, Scope: access.Scope{Unit: w.team}}))
	dev := must(w.CreateUser(w.ctx, w.lead, w.part, "dev"))

	exec := access.RoleDef{Unit: w.team, Name: "터미널", Statements: []access.RoleStatement{{Actions: []access.Permission{access.PodExec}, Resources: []access.Scope{shop}}}}
	if _, err := w.CreateRole(w.ctx, w.lead, exec); !errors.Is(err, access.ErrDenied) {
		t.Errorf("가지지 않은 exec 역할: %v", err)
	}
	// root 가 만든 위 영역의 exec 역할은 lead 에게 보이지만, lead 는 exec 을 나눠 줄 수 없어 할당하지 못한다
	exec.Unit = w.top
	rootRole := must(w.CreateRole(w.ctx, w.root, exec))
	if _, err := w.AssignRole(w.ctx, w.lead, access.Assignment{Role: rootRole, User: dev, Expires: time.Now().Add(time.Hour)}); !errors.Is(err, access.ErrDenied) {
		t.Errorf("lead 가 exec 역할 할당: %v", err)
	}
	view := access.RoleDef{Unit: w.team, Name: "보기", Statements: []access.RoleStatement{{Actions: []access.Permission{access.ResourceView}, Resources: []access.Scope{shop}}}}
	mine := must(w.CreateRole(w.ctx, w.lead, view))
	a := must(w.AssignRole(w.ctx, w.lead, access.Assignment{Role: mine, User: dev}))
	// lead 가 자기 역할에 exec 을 더하려 하면 (받은 사람이 있으므로) 고치지 않는다
	view.ID = mine
	view.Statements[0].Actions = []access.Permission{access.ResourceView, access.PodExec}
	if err := w.UpdateRole(w.ctx, w.lead, view); !errors.Is(err, access.ErrDenied) {
		t.Errorf("exec 더하기: %v", err)
	}
	if n := w.count(t, `select count(*) from access_grant where assignment_id = $1`, a); n != 1 {
		t.Errorf("거부된 고치기 뒤 권한 %d", n)
	}
	// lead 의 근거가 사라지면 역할로 준 권한도 사라진다 (직접 준 권한과 같다)
	var src string
	if err := w.pool.QueryRow(w.ctx, `select id::text from access_grant where user_id = $1 and permission = 'resource.view'`, w.lead.ID).Scan(&src); err != nil {
		t.Fatal(err)
	}
	must("", w.RevokeGrant(w.ctx, w.root, src))
	if n := w.count(t, `select count(*) from access_grant where assignment_id = $1`, a); n != 0 {
		t.Errorf("근거를 거둔 뒤 역할 권한 %d", n)
	}
}
