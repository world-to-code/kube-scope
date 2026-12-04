package access

import (
	"slices"
	"strings"
	"time"
)

// 역할(RoleDef)은 미리 만들어 둔 권한 묶음이고, 할당(Assignment)은 역할을 사용자나 그룹에 준 것이다.
//
// 할당하면 역할의 항목마다 권한(Grant)이 실제로 생기고 그 할당에 묶인다. 그래서 판정, 나눠 주기의 근거, 만료,
// 쿠버네티스 권한 연결은 직접 준 권한과 똑같다. 역할을 고치면 할당마다 늘어난 항목은 고친 사람의 권한으로 주고
// 줄어든 항목은 거둔다. 고친 사람이 받는 사람 모두에게 줄 수 없으면 고치지 않는다 (쿠버네티스 RBAC 의 escalate·bind 와 같은 생각).

// AssignNamespace 는 역할 항목의 네임스페이스 자리다. 할당할 때 고른 네임스페이스로 바뀐다.
// 쿠버네티스 이름에 쓸 수 없는 글자라서 바뀌지 않고 남아도 아무것도 허용하지 않는다.
const AssignNamespace = "{namespace}"

// RoleStatement 는 역할의 항목 묶음이다. 동작과 대상의 짝마다 권한 하나가 된다. 만료는 할당이 정한다.
type RoleStatement struct {
	Actions   []Permission `json:"actions"`
	Resources []Scope      `json:"resources"`
	Delegable bool         `json:"delegable"`
}

// RoleDef 는 역할이다. 관리 영역 하나에 속한다.
type RoleDef struct {
	ID, Unit, Name, Description string
	Statements                  []RoleStatement
}

// Assignment 는 역할을 사용자나 그룹에 준 것이다. User 와 Group 중 하나만 채운다.
type Assignment struct {
	ID, Role, User, Group string
	// Namespaces 는 역할의 {namespace} 자리에 들어갈 네임스페이스다. 자리가 없는 역할이면 비운다.
	Namespaces []string
	Expires    time.Time
}

// maxAssignNamespaces 는 할당 하나에 고를 수 있는 네임스페이스의 수다.
const maxAssignNamespaces = 20

// WithRoles 는 역할과 할당을 더한 State 를 준다. NewState 와 함께 저장된 값으로 한 번만 부른다.
func (s *State) WithRoles(roles []RoleDef, assignments []Assignment) *State {
	s.roles, s.assignments = map[string]RoleDef{}, map[string]Assignment{}
	for _, r := range roles {
		s.roles[r.ID] = r
	}
	for _, a := range assignments {
		s.assignments[a.ID] = a
	}
	return s
}

// Placeholder 는 역할에 {namespace} 자리가 있는지다.
func (r RoleDef) Placeholder() bool {
	for _, st := range r.Statements {
		for _, sc := range st.Resources {
			if strings.Contains(sc.Namespace, AssignNamespace) {
				return true
			}
		}
	}
	return false
}

// Expand 는 역할을 할당의 대상과 네임스페이스로 풀어 권한으로 만든다. 같은 권한은 한 번만 나온다.
// 자리가 있는 역할에 네임스페이스가 없거나, 자리가 없는 역할에 네임스페이스가 있으면 ErrInvalid.
func (r RoleDef) Expand(a Assignment) ([]Grant, error) {
	if r.Placeholder() != (len(a.Namespaces) > 0) || len(a.Namespaces) > maxAssignNamespaces {
		return nil, ErrInvalid
	}
	namespaces := a.Namespaces
	if len(namespaces) == 0 {
		namespaces = []string{""}
	}
	var out []Grant
	seen := map[Grant]bool{}
	for _, st := range r.Statements {
		if len(st.Actions) == 0 || len(st.Resources) == 0 {
			return nil, ErrInvalid
		}
		for _, sc := range st.Resources {
			for _, ns := range namespaces {
				if strings.Contains(ns, AssignNamespace) {
					return nil, ErrInvalid
				}
				one := sc
				if strings.Contains(sc.Namespace, AssignNamespace) {
					if sc.Unit != "" || sc.Namespace != AssignNamespace { // 자리는 네임스페이스 칸 전체여야 한다
						return nil, ErrInvalid
					}
					one.Namespace = ns
				} else if ns != namespaces[0] {
					continue // 자리가 없는 대상은 한 번만
				}
				for _, p := range st.Actions {
					g := Grant{User: a.User, Group: a.Group, Permission: p, Scope: one, Delegable: st.Delegable, Expires: a.Expires, Assignment: a.ID}
					if seen[g] {
						continue
					}
					if len(out) == maxGrants {
						return nil, ErrInvalid
					}
					seen[g] = true
					out = append(out, g)
				}
			}
		}
	}
	if len(out) == 0 {
		return nil, ErrInvalid
	}
	return out, nil
}

// sampleNamespace 는 역할의 모양을 확인할 때 자리에 넣는 값이다. 쿠버네티스 이름에 쓸 수 없어 실제 네임스페이스와 겹치지 않는다.
const sampleNamespace = "~sample~"

// RoleProblem 은 역할 항목 하나를 actor 가 쓸 수 있는지다. Index 는 sample 로 푼 권한의 순서다.
type RoleProblem struct {
	Grant  Grant
	Result string // ok | forbidden | invalid
}

// CheckRole 은 역할의 모양을 확인하고, 항목마다 actor 가 가진 권한으로 나눠 줄 수 있는지 알려 준다.
// 쿠버네티스 RBAC 처럼 자기에게 없는 권한을 담은 역할은 만들 수 없다: 다른 관리자가 모르고 할당하면 권한이 커진다.
func (s *State) CheckRole(actor string, r RoleDef) ([]RoleProblem, error) {
	name := strings.TrimSpace(r.Name)
	if name == "" || len(name) > 100 || len(r.Description) > 500 || len(r.Statements) == 0 {
		return nil, ErrInvalid
	}
	a := Assignment{Expires: s.now.Add(time.Hour)}
	if r.Placeholder() {
		a.Namespaces = []string{sampleNamespace}
	}
	grants, err := r.Expand(a)
	if err != nil {
		return nil, err
	}
	out := make([]RoleProblem, 0, len(grants))
	for _, g := range grants {
		g.Expires = time.Time{}
		res := "ok"
		switch {
		case s.Validate(g.Permission, g.Scope) != nil:
			res = "invalid"
		case !s.canDefine(actor, g, g.Scope.Namespace == sampleNamespace):
			res = "forbidden"
		}
		out = append(out, RoleProblem{Grant: g, Result: res})
	}
	return out, nil
}

// canDefine 은 actor 가 g 를 (만료를 정하면) 누군가에게 나눠 줄 수 있는지다. 받는 사람은 따지지 않는다.
// 네임스페이스를 할당할 때 정하는 항목(anyNamespace)은 actor 가 나눠 줄 수 있는 네임스페이스 하나에서라도 되면 된다:
// 할당할 때 할당하는 사람의 권한으로 그 네임스페이스를 다시 확인한다.
func (s *State) canDefine(actor string, g Grant, anyNamespace bool) bool {
	g.Expires = s.now.Add(time.Minute) // 만료가 있는 권한으로도 짧게는 줄 수 있다
	if _, ok := s.source(actor, g); ok || !anyNamespace {
		return ok
	}
	for _, h := range s.held(actor) {
		if h.Delegable && h.Scope.Namespace != "" && h.Scope.Unit == "" {
			try := g
			try.Scope.Namespace = h.Scope.Namespace
			if _, ok := s.source(actor, try); ok {
				return true
			}
		}
	}
	return false
}

// RoleVisible 은 actor 가 역할을 볼 수 있는지다. 그 영역에서 역할을 보거나, 그 영역이나 아래에서 권한을 줄 수 있으면 보인다:
// 위 영역의 관리자가 만든 역할을 아래 영역의 관리자가 쓴다.
func (s *State) RoleVisible(actor string, r RoleDef) bool {
	if _, ok := s.units[r.Unit]; !ok {
		return false
	}
	if s.root(actor) || s.Can(actor, RoleDefView, Scope{Unit: r.Unit}) {
		return true
	}
	return slices.ContainsFunc(s.held(actor), func(g Grant) bool {
		return Implies(g.Permission, GrantCreate) && s.within(g.Scope.Unit, r.Unit)
	})
}

// Role 은 actor 가 역할에 p(보기, 고치기)를 할 수 있으면 그 역할을 준다. 보이지 않으면 ErrNotFound.
func (s *State) Role(actor, id string, p Permission) (RoleDef, error) {
	r, ok := s.roles[id]
	if !ok || !s.RoleVisible(actor, r) {
		return RoleDef{}, ErrNotFound
	}
	if p != RoleDefView && !s.Can(actor, p, Scope{Unit: r.Unit}) {
		return RoleDef{}, ErrDenied
	}
	return r, nil
}

// Roles 는 actor 에게 보이는 역할이다.
func (s *State) Roles(actor string) []RoleDef {
	out := []RoleDef{}
	for _, r := range s.roles {
		if s.RoleVisible(actor, r) {
			out = append(out, r)
		}
	}
	slices.SortFunc(out, func(a, b RoleDef) int { return strings.Compare(a.Name+"\x00"+a.ID, b.Name+"\x00"+b.ID) })
	return out
}

// CreateRole 은 actor 가 unit 에 역할 r 을 만들 수 있는지 본다. 모든 항목을 나눠 줄 수 있어야 한다.
func (s *State) CreateRole(actor string, r RoleDef) error {
	if err := s.CreateIn(actor, RoleDefManage, r.Unit); err != nil {
		return err
	}
	return s.allDefinable(actor, r)
}

func (s *State) allDefinable(actor string, r RoleDef) error {
	problems, err := s.CheckRole(actor, r)
	if err != nil {
		return err
	}
	for _, p := range problems {
		switch p.Result {
		case "invalid":
			return ErrInvalid
		case "forbidden":
			return ErrDenied
		}
	}
	return nil
}

// RoleSync 는 역할을 고친 뒤 할당마다 더하고 거둘 권한이다.
type RoleSync struct {
	Add    []Grant  // 근거를 채운 새 권한 (Assignment 가 채워져 있다)
	Remove []string // 거둘 권한의 ID
}

// UpdateRole 은 actor 가 역할을 next 로 고칠 수 있는지 보고, 할당마다 바뀔 권한을 준다.
// 늘어난 항목은 actor 가 받는 사람 모두에게 줄 수 있어야 한다 (모두 아니면 아무것도 바꾸지 않는다).
// 끝난 할당은 그대로 둔다: 효력이 없고, 끝난 만료로는 새 권한을 줄 수 없다.
func (s *State) UpdateRole(actor string, next RoleDef) (RoleSync, error) {
	old, err := s.Role(actor, next.ID, RoleDefManage)
	if err != nil {
		return RoleSync{}, err
	}
	next.Unit = old.Unit
	if err := s.allDefinable(actor, next); err != nil {
		return RoleSync{}, err
	}
	var out RoleSync
	for _, a := range s.assignmentsOf(next.ID) {
		if !a.Expires.IsZero() && !a.Expires.After(s.now) {
			continue
		}
		want, err := next.Expand(a)
		if err != nil {
			return RoleSync{}, err
		}
		have := s.assignmentGrants(a.ID)
		for _, g := range want {
			if slices.ContainsFunc(have, func(h Grant) bool { return sameEntry(h, g) }) {
				continue
			}
			issued, err := s.Issue(actor, g)
			if err != nil {
				return RoleSync{}, err
			}
			out.Add = append(out.Add, issued)
		}
		for _, h := range have {
			if !slices.ContainsFunc(want, func(g Grant) bool { return sameEntry(h, g) }) {
				out.Remove = append(out.Remove, h.ID)
			}
		}
	}
	slices.Sort(out.Remove)
	return out, nil
}

// sameEntry 는 두 권한이 역할의 같은 항목에서 나왔는지다 (근거와 ID 는 보지 않는다).
func sameEntry(a, b Grant) bool {
	return a.Permission == b.Permission && a.Scope == b.Scope && a.Delegable == b.Delegable
}

// DeleteRole 은 역할을 지울 수 있는지 본다. 할당이 남아 있으면 지우지 않는다: 먼저 거둔다.
func (s *State) DeleteRole(actor, id string) error {
	if _, err := s.Role(actor, id, RoleDefManage); err != nil {
		return err
	}
	if len(s.assignmentsOf(id)) > 0 {
		return ErrDenied
	}
	return nil
}

func (s *State) assignmentsOf(role string) []Assignment {
	var out []Assignment
	for _, a := range s.assignments {
		if a.Role == role {
			out = append(out, a)
		}
	}
	slices.SortFunc(out, func(a, b Assignment) int { return strings.Compare(a.ID, b.ID) })
	return out
}

func (s *State) assignmentGrants(id string) []Grant {
	var out []Grant
	for _, g := range s.grants {
		if g.Assignment == id {
			out = append(out, g)
		}
	}
	slices.SortFunc(out, func(a, b Grant) int { return strings.Compare(a.ID, b.ID) })
	return out
}

// Assign 은 actor 가 역할을 a 의 대상에게 할당할 수 있으면 근거를 채운 권한을 준다. 항목 모두를 줄 수 있어야 한다.
// 돌려주는 권한의 Assignment 는 비어 있다: 저장할 때 새 할당의 ID 를 채운다.
func (s *State) Assign(actor string, a Assignment) ([]Grant, error) {
	r, err := s.Role(actor, a.Role, RoleDefView)
	if err != nil {
		return nil, err
	}
	if err := s.subject(actor, Grant{User: a.User, Group: a.Group}, GrantCreate); err != nil {
		return nil, err
	}
	a.ID = ""
	grants, err := r.Expand(a)
	if err != nil {
		return nil, err
	}
	return s.IssueAll(actor, grants)
}

// AssignmentOf 는 actor 에게 보이는 할당이다. 받은 사람을 볼 수 있으면 보인다.
func (s *State) AssignmentOf(actor, id string) (Assignment, error) {
	a, ok := s.assignments[id]
	if !ok || s.subject(actor, Grant{User: a.User, Group: a.Group}, GrantView) != nil {
		return Assignment{}, ErrNotFound
	}
	return a, nil
}

// Assignments 는 actor 에게 보이는 할당이다.
func (s *State) Assignments(actor string) []Assignment {
	out := []Assignment{}
	for id := range s.assignments {
		if a, err := s.AssignmentOf(actor, id); err == nil {
			out = append(out, a)
		}
	}
	slices.SortFunc(out, func(a, b Assignment) int { return strings.Compare(a.ID, b.ID) })
	return out
}

// Unassign 은 할당을 거둘 수 있는지 본다. 할당으로 생긴 권한을 모두 거둘 수 있어야 한다 (직접 준 권한을 거둘 때와 같은 규칙).
func (s *State) Unassign(actor, id string) (Assignment, error) {
	a, err := s.AssignmentOf(actor, id)
	if err != nil {
		return Assignment{}, err
	}
	if err := s.subject(actor, Grant{User: a.User, Group: a.Group}, GrantRevoke); err != nil {
		return Assignment{}, err
	}
	for _, g := range s.assignmentGrants(id) {
		if _, err := s.Grant(actor, g.ID, GrantRevoke); err != nil {
			return Assignment{}, ErrDenied
		}
	}
	return a, nil
}
