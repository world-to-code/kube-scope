package manage

import (
	"errors"
	"net/http"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 역할(미리 만든 권한 묶음)과 할당. 판정은 access/role.go 에 있다.

type roleIn struct {
	Unit        string                 `json:"unit"`
	Name        string                 `json:"name"`
	Description string                 `json:"description"`
	Statements  []access.RoleStatement `json:"statements"`
}

func (in roleIn) def(id string) access.RoleDef {
	return access.RoleDef{ID: id, Unit: in.Unit, Name: in.Name, Description: in.Description, Statements: in.Statements}
}

func (s *Server) createRole(r *http.Request, who store.Actor) (any, error) {
	var in roleIn
	if err := decode(r, &in); err != nil {
		return nil, err
	}
	return created(s.store.CreateRole(r.Context(), who, in.def("")))
}

func (s *Server) updateRole(r *http.Request, who store.Actor) (any, error) {
	var in roleIn
	if err := decode(r, &in); err != nil {
		return nil, err
	}
	return nil, s.store.UpdateRole(r.Context(), who, in.def(r.PathValue("id")))
}

// checkRole 은 역할을 저장하기 전에 항목마다 담을 수 있는지 알려 준다. 아무것도 바꾸지 않는다.
// 고치는 역할(id)이면 받은 사람들에게 더하고 거둘 권한의 수도 알려 준다.
func (s *Server) checkRole(r *http.Request, who store.Actor) (any, error) {
	var in struct {
		roleIn
		ID string `json:"id"`
	}
	if err := decode(r, &in); err != nil {
		return nil, err
	}
	st, err := s.store.LoadAccess(r.Context())
	if err != nil {
		return nil, err
	}
	def := in.def(in.ID)
	if in.ID != "" {
		old, err := st.Role(who.ID, in.ID, access.RoleDefManage)
		if err != nil {
			return nil, err
		}
		def.Unit = old.Unit
	} else if err := st.CreateIn(who.ID, access.RoleDefManage, in.Unit); err != nil {
		return nil, err
	}
	problems, err := st.CheckRole(who.ID, def)
	if err != nil {
		return nil, err
	}
	items := make([]policyItem, 0, len(problems))
	for _, p := range problems {
		items = append(items, policyItem{grantDetail: grantDetail{Permission: p.Grant.Permission, Scope: p.Grant.Scope, Delegable: p.Grant.Delegable}, Result: p.Result})
	}
	out := map[string]any{"items": items}
	if in.ID != "" {
		sync, err := st.UpdateRole(who.ID, def)
		switch {
		case err == nil:
			out["sync"] = map[string]int{"add": len(sync.Add), "remove": len(sync.Remove)}
		case errors.Is(err, access.ErrDenied):
			out["sync"] = map[string]any{"denied": true} // 받은 사람 가운데 늘어난 항목을 줄 수 없는 대상이 있다
		case !errors.Is(err, access.ErrInvalid):
			return nil, err
		}
	}
	return out, nil
}

// assign 은 역할을 할당한다. dryRun 이면 풀린 권한마다 줄 수 있는지만 알려 준다.
func (s *Server) assign(r *http.Request, who store.Actor) (any, error) {
	var in struct {
		Role, User, Group string
		Namespaces        []string
		Expires           *time.Time
		DryRun            bool
	}
	if err := decode(r, &in); err != nil {
		return nil, err
	}
	a := access.Assignment{Role: in.Role, User: in.User, Group: in.Group, Namespaces: in.Namespaces}
	if in.Expires != nil {
		if in.Expires.IsZero() {
			return nil, access.ErrInvalid
		}
		a.Expires = in.Expires.UTC()
	}
	if !in.DryRun {
		return created(s.store.AssignRole(r.Context(), who, a))
	}
	st, err := s.store.LoadAccess(r.Context())
	if err != nil {
		return nil, err
	}
	role, err := st.Role(who.ID, a.Role, access.RoleDefView)
	if err != nil {
		return nil, err
	}
	if _, err := st.User(who.ID, a.User, access.GrantCreate); a.User != "" && err != nil {
		return nil, err
	}
	if _, err := st.Group(who.ID, a.Group, access.GrantCreate); a.Group != "" && err != nil {
		return nil, err
	}
	grants, err := role.Expand(a)
	if err != nil {
		return nil, err
	}
	items := make([]policyItem, 0, len(grants))
	for _, g := range grants {
		item := policyItem{grantDetail: grantDetail{Permission: g.Permission, Scope: g.Scope, Delegable: g.Delegable, Expires: in.Expires}, Result: "ok"}
		switch _, err := st.Issue(who.ID, g); {
		case errors.Is(err, access.ErrDenied):
			item.Result = "forbidden"
		case err != nil:
			item.Result = "invalid"
		}
		items = append(items, item)
	}
	return map[string]any{"items": items}, nil
}

func rolesJSON(st *access.State, actor string) []any {
	var out []any
	used := map[string]int{}
	for _, a := range st.Assignments(actor) {
		used[a.Role]++
	}
	for _, r := range st.Roles(actor) {
		out = append(out, map[string]any{
			"id": r.ID, "unit": r.Unit, "name": r.Name, "description": r.Description, "statements": r.Statements,
			"placeholder": r.Placeholder(), "assigned": used[r.ID],
			"canManage": st.Can(actor, access.RoleDefManage, access.Scope{Unit: r.Unit}),
		})
	}
	return append([]any{}, out...)
}

func assignmentsJSON(st *access.State, actor string) []any {
	out := []any{}
	for _, a := range st.Assignments(actor) {
		v := map[string]any{"id": a.ID, "role": a.Role, "namespaces": a.Namespaces}
		if a.User != "" {
			v["user"] = a.User
		} else {
			v["group"] = a.Group
		}
		if !a.Expires.IsZero() {
			v["expires"] = a.Expires.UTC()
		}
		out = append(out, v)
	}
	return out
}
