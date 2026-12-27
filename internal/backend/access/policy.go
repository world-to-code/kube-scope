package access

import (
	"errors"
	"slices"
	"strings"
	"time"
)

// Any 는 그 칸의 모든 값이다.
const Any = "*"

var (
	// ErrNotFound 는 없거나 보이지 않는 대상이다. 둘을 구별하지 않는다.
	ErrNotFound = errors.New("대상을 찾을 수 없다")
	// ErrDenied 는 보이지만 할 수 없는 일이다.
	ErrDenied = errors.New("권한이 없다")
	// ErrInvalid 는 요청 자체가 틀린 것이다.
	ErrInvalid = errors.New("올바르지 않은 권한이다")
)

// Scope 는 권한이 닿는 범위다. 관리 권한은 Unit 만, 리소스 권한은 나머지만 쓴다.
// 채널 권한은 Unit 이나 Channel 하나를 쓰고, Channel 이면 Namespace·Severity·Source 로 알림을 좁힐 수 있다 (빈 값은 모두).
type Scope struct {
	Unit string `json:"unit,omitempty"`

	Channel  string `json:"channel,omitempty"`
	Severity string `json:"severity,omitempty"`
	Source   string `json:"source,omitempty"`

	// Namespace 의 빈 값은 클러스터 범위 리소스, Any 는 네임스페이스가 있는 리소스 전부다. 둘은 서로를 포함하지 않는다.
	Namespace string `json:"namespace"`
	Group     string `json:"group"`
	Resource  string `json:"resource"`
	// Name 과 Owner 는 하나만 쓴다. Namespace, Name, Key 의 * 는 어디에 있든 아무 글자나 (없어도) 뜻한다.
	Name string `json:"name"`
	// Owner("그룹/리소스/이름")는 이 워크로드가 만든 것이다. 만든 것이 다시 만든 것도 들어가고, 워크로드 자신은 들어가지 않는다.
	// 이때 Name 은 비운다: Owner 를 모르는 예전 버전이 읽어도 아무것도 허용하지 않는다.
	Owner string `json:"owner,omitempty"`
	Key   string `json:"key,omitempty"` // Keyed 권한만
}

// Unit 은 관리 영역이다. Parent 가 비면 맨 위다.
type Unit struct{ ID, Parent, Name string }

// User 는 사용자다.
type User struct {
	ID, Unit, Name string
	Root, Disabled bool
}

// Group 은 사용자 묶음이다.
type Group struct{ ID, Unit, Name string }

// Grant 는 준 권한 하나다. User 와 Group 중 하나만 채운다.
type Grant struct {
	ID, User, Group string
	Permission      Permission
	Scope           Scope
	Delegable       bool   // 다른 사람에게 나눠 줄 수 있다
	Parent          string // 근거가 된 권한. 비면 root 가 줬다.
	Expires         time.Time
	Assignment      string // 역할의 할당으로 생겼으면 그 할당. 따로 거둘 수 없고 할당을 거둔다
}

// State 는 판정에 필요한 전부다. 만든 뒤에는 바꾸지 않는다.
type State struct {
	units  map[string]Unit
	users  map[string]User
	groups map[string]Group
	member map[string][]string // 사용자 → 그룹
	people map[string][]string // 그룹 → 사용자
	grants map[string]Grant
	now    time.Time

	channels    map[string]string // 채널 → 관리 영역
	roles       map[string]RoleDef
	assignments map[string]Assignment
}

// Member 는 그룹에 든 사용자다.
type Member struct{ Group, User string }

// NewState 는 저장된 값으로 State 를 만든다.
func NewState(now time.Time, units []Unit, users []User, groups []Group, members []Member, grants []Grant) *State {
	s := &State{units: map[string]Unit{}, users: map[string]User{}, groups: map[string]Group{},
		member: map[string][]string{}, people: map[string][]string{}, grants: map[string]Grant{}, now: now}
	for _, v := range units {
		s.units[v.ID] = v
	}
	for _, v := range users {
		s.users[v.ID] = v
	}
	for _, v := range groups {
		s.groups[v.ID] = v
	}
	for _, v := range members {
		s.member[v.User] = append(s.member[v.User], v.Group)
		s.people[v.Group] = append(s.people[v.Group], v.User)
	}
	for _, v := range grants {
		s.grants[v.ID] = v
	}
	return s
}

// Validate 는 권한과 범위의 모양이 맞는지 본다. 저장하는 권한은 모두 이것을 통과해야 한다.
func (s *State) Validate(p Permission, sc Scope) error {
	info, ok := Catalog[p]
	if !ok || !info.Ready {
		return ErrInvalid
	}
	if info.Management {
		if sc.Channel != "" {
			return s.validateChannel(info, sc)
		}
		if u, ok := s.units[sc.Unit]; !ok || sc != (Scope{Unit: sc.Unit}) || info.Top && u.Parent != "" {
			return ErrInvalid
		}
		return nil
	}
	if info.Role != "" {
		if !clusterNamespace(sc.Namespace) || sc != ClusterScope(sc.Namespace) {
			return ErrInvalid
		}
		return nil
	}
	for _, v := range []string{sc.Namespace, sc.Group, sc.Resource, sc.Name, sc.Owner, sc.Key} {
		if len(v) > 400 || v != sc.Owner && len(v) > 253 || strings.Contains(v, "**") || strings.Count(v, Any) > maxStars || strings.ContainsFunc(v, func(r rune) bool { return r <= ' ' || r > '~' }) {
			return ErrInvalid
		}
	}
	if sc.Unit != "" || sc.Channel != "" || sc.Severity != "" || sc.Source != "" || sc.Resource == "" || (sc.Name == "") == (sc.Owner == "") || info.Keyed != (sc.Key != "") {
		return ErrInvalid
	}
	for _, v := range []string{sc.Group, sc.Resource} { // 종류는 하나이거나 전부다
		if v != Any && strings.Contains(v, Any) {
			return ErrInvalid
		}
	}
	if sc.Owner != "" {
		if _, _, _, ok := SplitOwner(sc.Owner); !ok || sc.Namespace == "" || info.Keyed {
			return ErrInvalid
		}
	}
	if !Fits(p, sc.Group+"/"+sc.Resource) {
		return ErrInvalid
	}
	return nil
}

// active 는 이 권한과 근거가 된 권한이 모두 살아 있는지 본다.
func (s *State) active(g Grant) bool {
	for range len(s.grants) + 1 {
		if !g.Expires.IsZero() && !g.Expires.After(s.now) {
			return false
		}
		if g.Parent == "" {
			return true
		}
		parent, ok := s.grants[g.Parent]
		if !ok {
			return false
		}
		g = parent
	}
	return false // 근거가 돌고 돈다. 저장 과정에서는 생기지 않지만 생겨도 허용하지 않는다.
}

// held 는 사용자가 직접 또는 그룹으로 가진, 살아 있는 권한이다. 사용 중지된 사용자는 아무것도 없다.
func (s *State) held(user string) []Grant {
	u, ok := s.users[user]
	if !ok || u.Disabled {
		return nil
	}
	return s.assigned(user)
}

// assigned 는 held 와 같지만 사용 중지 여부를 보지 않는다. 중지된 관리자도 다시 켜면 상위 관리자이므로,
// 보이는 범위를 정하거나 다시 켤 때는 이것으로 판단한다.
func (s *State) assigned(user string) []Grant {
	var out []Grant
	for _, g := range s.grants {
		if (g.User == user || g.Group != "" && slices.Contains(s.member[user], g.Group)) && s.active(g) {
			out = append(out, g)
		}
	}
	return out
}

// Effective 는 사용자에게 실제로 적용되는 권한이다. 준 사람을 짐작할 수 있는 값(근거, 그룹, ID)은 뺀다.
func (s *State) Effective(user string) []Grant {
	out := s.held(user)
	for i := range out {
		out[i] = Grant{Permission: out[i].Permission, Scope: out[i].Scope, Delegable: out[i].Delegable, Expires: out[i].Expires}
	}
	return out
}

// within 은 unit 이 top 이거나 그 아래인지 본다.
func (s *State) within(unit, top string) bool {
	for range len(s.units) + 1 {
		if unit == "" {
			return false
		}
		if unit == top {
			_, ok := s.units[unit]
			return ok
		}
		unit = s.units[unit].Parent
	}
	return false
}

func (s *State) below(unit, top string) bool { return unit != top && s.within(unit, top) }

// maxStars 는 한 칸에 쓸 수 있는 * 의 수다. 많으면 DB 에서 비교하는 비용이 커진다.
const maxStars = 3

// Match 는 종류를 정하는 칸(그룹, 리소스)이 값과 맞는지 본다. 하나이거나 전부다.
func Match(have, want string) bool { return have == want || have == Any }

// MatchName 은 * 가 들어갈 수 있는 칸이 값과 맞는지 본다. want 도 * 가 든 범위일 수 있다: want 의 * 는
// have 의 * 로만 덮이므로, 참이면 want 에 맞는 모든 값이 have 에도 맞는다. 나눠 줄 때 범위를 벗어나지 않는지도 이것으로 본다.
func MatchName(have, want string) bool {
	parts := strings.Split(have, Any)
	last := len(parts) - 1
	if last == 0 {
		return have == want
	}
	rest, ok := strings.CutPrefix(want, parts[0])
	if !ok {
		return false
	}
	for _, p := range parts[1:last] {
		_, after, found := strings.Cut(rest, p)
		if !found {
			return false
		}
		rest = after
	}
	return strings.HasSuffix(rest, parts[last])
}

// MatchNamespace 는 네임스페이스 칸을 본다. 클러스터 범위(빈 값)는 빈 값하고만 맞는다.
func MatchNamespace(have, want string) bool {
	return have == want || want != "" && MatchName(have, want)
}

// SplitOwner 는 "그룹/리소스/이름" 을 나눈다. 워크로드는 정확히 하나여야 한다.
func SplitOwner(v string) (group, resource, name string, ok bool) {
	parts := strings.Split(v, "/")
	if len(parts) != 3 || parts[1] == "" || parts[2] == "" || len(parts[2]) > 253 || strings.Contains(v, Any) {
		return "", "", "", false
	}
	return parts[0], parts[1], parts[2], true
}

// target 은 이름이나 워크로드로 정한 대상을 비교한다. 이름의 일부(web-*)로는 워크로드를 덮을 수 없다:
// 워크로드가 만드는 것의 이름은 정해져 있지 않다.
func target(have, want Scope) bool {
	if want.Owner != "" {
		return have.Owner == want.Owner || have.Owner == "" && have.Name == Any
	}
	return have.Owner == "" && MatchName(have.Name, want.Name)
}

// covers 는 g 가 (p, sc) 를 전부 포함하는지 본다.
func (s *State) covers(g Grant, p Permission, sc Scope) bool {
	if !Implies(g.Permission, p) {
		return false
	}
	if Catalog[p].Management {
		if sc.Channel != "" {
			return s.coversChannel(g.Scope, sc)
		}
		return s.within(sc.Unit, g.Scope.Unit)
	}
	return MatchNamespace(g.Scope.Namespace, sc.Namespace) && Match(g.Scope.Group, sc.Group) &&
		Match(g.Scope.Resource, sc.Resource) && target(g.Scope, sc) &&
		(!Catalog[p].Keyed || MatchName(g.Scope.Key, sc.Key))
}

func (s *State) root(user string) bool {
	u, ok := s.users[user]
	return ok && u.Root && !u.Disabled
}

// Can 은 사용자가 이 범위에서 이 동작을 할 수 있는지 판정한다.
func (s *State) Can(user string, p Permission, sc Scope) bool {
	if _, ok := Catalog[p]; !ok {
		return false
	}
	if s.root(user) && RootHas(p) {
		return true
	}
	return slices.ContainsFunc(s.held(user), func(g Grant) bool { return s.covers(g, p, sc) })
}

// Explain 은 user 가 (p, sc) 를 할 수 있게 해 주는 권한들이다 (직접 받았거나 그룹으로). 최고 관리자는 권한 없이도 된다 (Secret 은 빼고).
func (s *State) Explain(user string, p Permission, sc Scope) []Grant {
	var out []Grant
	for _, g := range s.held(user) {
		if s.covers(g, p, sc) {
			out = append(out, g)
		}
	}
	return out
}

// CanAll 은 이 네임스페이스의 이 종류 전부(모든 이름, 키가 있으면 모든 키)에 p 를 할 수 있는지다. 목록과 watch 에 쓴다.
// namespace 가 Any 면 모든 네임스페이스, 빈 값이면 클러스터 범위 리소스다. 범위의 * 는 받은 권한의 * 로만 덮인다 (MatchName).
func (s *State) CanAll(user string, p Permission, namespace, group, resource string) bool {
	key := ""
	if Catalog[p].Keyed {
		key = Any
	}
	return s.Can(user, p, Scope{Namespace: namespace, Group: group, Resource: resource, Name: Any, Key: key})
}

// MaySee 는 이 네임스페이스의 이 종류에서 p 로 볼 수 있는 것이 하나라도 있을 수 있는지다 (이름과 키는 따지지 않는다).
// 목록을 API 서버에서 읽기 전에, 아무것도 볼 수 없는 사람의 요청을 거르는 데 쓴다. 읽은 뒤에는 하나씩 Can 으로 거른다.
func (s *State) MaySee(user string, p Permission, namespace, group, resource string) bool {
	if _, ok := Catalog[p]; !ok {
		return false
	}
	if s.root(user) && RootHas(p) {
		return true
	}
	return slices.ContainsFunc(s.held(user), func(g Grant) bool {
		return Implies(g.Permission, p) && g.Scope.Owner == "" && MatchNamespace(g.Scope.Namespace, namespace) &&
			Match(g.Scope.Group, group) && Match(g.Scope.Resource, resource)
	})
}

// manages 는 actor 가 unit 의 대상에 p 를 할 수 있고, 대상이 actor 보다 확실히 아래인지 본다.
// targets 는 대상이 가진 권한이다. 대상의 관리 영역이 모두 actor 의 영역보다 아래여야 한다.
func (s *State) manages(actor string, p Permission, unit string, targets []Grant) bool {
	if s.root(actor) {
		return true
	}
	return slices.ContainsFunc(s.held(actor), func(g Grant) bool {
		return s.covers(g, p, Scope{Unit: unit}) && !slices.ContainsFunc(targets, func(t Grant) bool {
			return Catalog[t.Permission].Management && !Catalog[t.Permission].Use && !s.below(t.Scope.Unit, g.Scope.Unit)
		})
	})
}

func (s *State) groupGrants(group string) []Grant {
	var out []Grant
	for _, g := range s.grants {
		if g.Group == group && s.active(g) {
			out = append(out, g)
		}
	}
	return out
}

// User 는 actor 가 target 에 p 를 할 수 있으면 target 을 준다. 보이지 않으면 ErrNotFound, 보이지만 못 하면 ErrDenied.
func (s *State) User(actor, target string, p Permission) (User, error) {
	u, ok := s.users[target]
	if !ok {
		return User{}, ErrNotFound
	}
	if !s.root(actor) && (u.Root || actor == target) {
		return User{}, ErrNotFound
	}
	has := s.assigned(target)
	if !s.manages(actor, UserView, u.Unit, has) {
		return User{}, ErrNotFound
	}
	if !s.manages(actor, p, u.Unit, has) {
		return User{}, ErrDenied
	}
	return u, nil
}

// Group 은 User 와 같은 규칙으로 그룹을 준다.
func (s *State) Group(actor, target string, p Permission) (Group, error) {
	g, ok := s.groups[target]
	if !ok {
		return Group{}, ErrNotFound
	}
	has := s.groupGrants(target)
	if !s.manages(actor, GroupView, g.Unit, has) {
		return Group{}, ErrNotFound
	}
	if !s.manages(actor, p, g.Unit, has) {
		return Group{}, ErrDenied
	}
	return g, nil
}

// UnitCan 은 actor 가 이 영역에서 할 수 있는 관리 동작이다. 비어 있으면 그 영역은 보이지 않는다.
func (s *State) UnitCan(actor, unit string) []Permission {
	out := []Permission{}
	if _, ok := s.units[unit]; !ok {
		return out
	}
	for p, info := range Catalog {
		if info.Management && info.Ready && s.Can(actor, p, Scope{Unit: unit}) {
			out = append(out, p)
		}
	}
	slices.Sort(out)
	return out
}

// Unit 은 actor 가 영역에 p 를 할 수 있으면 그 영역을 준다. 관리 권한이 하나라도 있는 영역은 보인다:
// 어느 영역인지 모르면 그 권한을 쓸 수 없다.
func (s *State) Unit(actor, target string, p Permission) (Unit, error) {
	u, ok := s.units[target]
	can := s.UnitCan(actor, target)
	if !ok || len(can) == 0 {
		return Unit{}, ErrNotFound
	}
	if p == UnitView {
		return u, nil
	}
	if !s.Can(actor, p, Scope{Unit: target}) {
		return Unit{}, ErrDenied
	}
	return u, nil
}

// CreateIn 은 actor 가 unit 안에 p(만들기)를 할 수 있는지 본다. 관리하지 않는 영역은 없는 영역과 같다.
func (s *State) CreateIn(actor string, p Permission, unit string) error {
	_, err := s.Unit(actor, unit, p)
	return err
}

// subject 는 권한을 받은(받을) 대상에 actor 가 p 를 할 수 있는지 본다.
func (s *State) subject(actor string, g Grant, p Permission) error {
	if (g.User == "") == (g.Group == "") {
		return ErrInvalid
	}
	if g.User != "" {
		_, err := s.User(actor, g.User, p)
		return err
	}
	_, err := s.Group(actor, g.Group, p)
	return err
}

// source 는 actor 가 g 를 줄 때 근거가 되는 권한이다. 하나가 전부 포함해야 한다.
func (s *State) source(actor string, g Grant) (string, bool) {
	if s.root(actor) {
		return "", true
	}
	var found []string
	for _, h := range s.held(actor) {
		switch {
		case !h.Delegable || !s.covers(h, g.Permission, g.Scope):
		case Catalog[g.Permission].Management && !Catalog[g.Permission].Use && !s.below(g.Scope.Unit, h.Scope.Unit): // 같은 급의 관리자는 만들 수 없다
		case !h.Expires.IsZero() && (g.Expires.IsZero() || g.Expires.After(h.Expires)):
		default:
			found = append(found, h.ID)
		}
	}
	if len(found) == 0 {
		return "", false
	}
	return slices.Min(found), true // 항상 같은 것을 고른다
}

// MaxChange 는 바꾸는 권한을 한 번에 줄 수 있는 가장 긴 시간이다.
const MaxChange = 30 * 24 * time.Hour

// Issue 는 actor 가 이 권한을 줄 수 있는지 확인하고, 근거를 채워 돌려준다. g.Parent 로 받은 값은 쓰지 않는다.
// 요청으로만 받는 권한(RequestOnly)은 거절한다.
func (s *State) Issue(actor string, g Grant) (Grant, error) {
	if Catalog[g.Permission].RequestOnly {
		return Grant{}, ErrInvalid
	}
	return s.issue(actor, g)
}

// IssueRequested 는 다른 사람의 요청을 승인할 때 쓴다. 요청으로만 받는 권한도 되고, 그 한도(MaxMinutes)를 지킨다.
func (s *State) IssueRequested(actor string, g Grant) (Grant, error) {
	// 승인하는 쪽은 상태를 읽은 뒤의 시각으로 만료를 정하므로 1분을 더 봐준다.
	if m := Catalog[g.Permission].MaxMinutes; m > 0 && (g.Expires.IsZero() || g.Expires.After(s.now.Add(time.Duration(m+1)*time.Minute))) {
		return Grant{}, ErrInvalid
	}
	return s.issue(actor, g)
}

func (s *State) issue(actor string, g Grant) (Grant, error) {
	if err := s.subject(actor, g, GrantCreate); err != nil {
		return Grant{}, err
	}
	// 근거가 없으면 범위가 틀렸는지도 알려 주지 않는다. 알려 주면 보이지 않는 영역이 있는지 알아낼 수 있다.
	parent, ok := s.source(actor, g)
	if !ok {
		return Grant{}, ErrDenied
	}
	if err := s.Validate(g.Permission, g.Scope); err != nil {
		return Grant{}, err
	}
	if !g.Expires.IsZero() && !g.Expires.After(s.now) {
		return Grant{}, ErrInvalid
	}
	if Catalog[g.Permission].Change && (g.Expires.IsZero() || g.Expires.After(s.now.Add(MaxChange))) {
		return Grant{}, ErrInvalid
	}
	g.Parent = parent
	return g, nil
}

// GrantError 는 여러 권한 가운데 몇 번째(0부터)가 왜 안 되는지다.
type GrantError struct {
	Index int
	Err   error
}

func (e *GrantError) Error() string { return e.Err.Error() }
func (e *GrantError) Unwrap() error { return e.Err }

// maxGrants 는 한 번에 줄 수 있는 권한의 수다.
const maxGrants = 300

// IssueAll 은 모두 줄 수 있을 때만 근거를 채워 돌려준다.
func (s *State) IssueAll(actor string, grants []Grant) ([]Grant, error) {
	if len(grants) == 0 || len(grants) > maxGrants {
		return nil, ErrInvalid
	}
	out := make([]Grant, 0, len(grants))
	for i, g := range grants {
		issued, err := s.Issue(actor, g)
		if err != nil {
			return nil, &GrantError{Index: i, Err: err}
		}
		out = append(out, issued)
	}
	return out, nil
}

// derived 는 g 가 actor 의 권한에서 (몇 단계를 거쳐서든) 나왔는지 본다.
func (s *State) derived(actor string, g Grant) bool {
	if s.root(actor) {
		return true
	}
	mine := map[string]bool{}
	for _, h := range s.held(actor) {
		mine[h.ID] = true
	}
	for range len(s.grants) {
		if g.Parent == "" {
			return false
		}
		if mine[g.Parent] {
			return true
		}
		g = s.grants[g.Parent]
	}
	return false
}

// Grant 는 actor 가 이 권한에 p(보기나 거두기)를 할 수 있으면 그 권한을 준다.
func (s *State) Grant(actor, id string, p Permission) (Grant, error) {
	g, ok := s.grants[id]
	if !ok || !s.derived(actor, g) || s.subject(actor, g, GrantView) != nil {
		return Grant{}, ErrNotFound
	}
	if err := s.subject(actor, g, p); err != nil {
		return Grant{}, err
	}
	return g, nil
}

// AddMember 는 actor 가 user 를 group 에 넣을 수 있는지 본다. 그룹의 모든 권한을 줄 수 있어야 한다.
func (s *State) AddMember(actor, group, user string) error {
	if _, err := s.Group(actor, group, MemberAdd); err != nil {
		return err
	}
	if _, err := s.User(actor, user, MemberAdd); err != nil {
		return err
	}
	return s.canIssueAll(actor, func(g Grant) bool { return g.Group == group })
}

// RemoveMember 는 actor 가 user 를 group 에서 뺄 수 있는지 본다. 빼는 것은 그룹의 권한을 거두는 일이므로,
// 넣을 때와 같이 그룹의 모든 권한을 줄 수 있어야 한다.
func (s *State) RemoveMember(actor, group, user string) error {
	if _, err := s.Group(actor, group, MemberRemove); err != nil {
		return err
	}
	if _, err := s.User(actor, user, MemberRemove); err != nil {
		return err
	}
	if !slices.Contains(s.people[group], user) {
		return ErrNotFound
	}
	return s.canIssueAll(actor, func(g Grant) bool { return g.Group == group })
}

// MoveMember 는 user 를 from 에서 to 로 옮길 수 있는지 본다. 빼기와 넣기를 모두 할 수 있어야 한다.
func (s *State) MoveMember(actor, from, to, user string) error {
	if err := s.RemoveMember(actor, from, user); err != nil {
		return err
	}
	if err := s.AddMember(actor, to, user); err != nil {
		return err
	}
	if from == to {
		return ErrInvalid
	}
	return nil
}

// canIssueAll 은 고른 권한을 모두 actor 가 줄 수 있는지 본다. 지금 효력이 없는 권한도 확인한다.
func (s *State) canIssueAll(actor string, pick func(Grant) bool) error {
	for _, g := range s.grants {
		if !pick(g) {
			continue
		}
		if _, ok := s.source(actor, g); !ok {
			return ErrDenied
		}
	}
	return nil
}

// EnableUser 는 사용 중지된 사용자를 다시 켤 수 있는지 본다. 켜면 가진 권한이 모두 살아나므로, 모두 줄 수 있어야 한다.
func (s *State) EnableUser(actor, user string) error {
	if _, err := s.User(actor, user, UserDisable); err != nil {
		return err
	}
	return s.canIssueAll(actor, s.reaches(user))
}

// reaches 는 사용자가 직접 또는 그룹으로 가진 권한을 고른다 (지금 효력이 없는 것도).
func (s *State) reaches(user string) func(Grant) bool {
	return func(g Grant) bool { return g.User == user || g.Group != "" && slices.Contains(s.member[user], g.Group) }
}

// InviteUser 는 초대 링크를 만들거나, 그 링크로 로그인 계정을 연결할 수 있는지 본다. 링크를 쥔 사람은 그 사용자가 되므로,
// 그 사용자의 모든 권한을 줄 수 있어야 한다. 링크를 쓸 때도 만든 사람(actor)으로 다시 확인한다:
// 그 사이에 더 강한 권한이 생겼거나 actor 의 권한이 없어졌으면 연결하지 않는다.
func (s *State) InviteUser(actor, user string) error {
	u, err := s.User(actor, user, UserInvite)
	if err != nil {
		return err
	}
	if u.Disabled {
		return ErrDenied
	}
	return s.canIssueAll(actor, s.reaches(user))
}

// UnlinkUser 는 로그인 계정의 연결을 끊을 수 있는지 본다. root 는 다시 초대할 사람이 없을 수 있어 끊지 않는다.
func (s *State) UnlinkUser(actor, user string) error {
	u, err := s.User(actor, user, UserInvite)
	if err == nil && u.Root {
		return ErrDenied
	}
	return err
}

// DisableUser 는 사용자를 중지할 수 있는지 본다. 쓸 수 있는 마지막 root 는 중지할 수 없다.
func (s *State) DisableUser(actor, user string) error {
	if _, err := s.User(actor, user, UserDisable); err != nil {
		return err
	}
	return s.keepRoot(user)
}

// RevokeSessions 는 사용자의 세션을 끝낼(강제 로그아웃) 수 있는지 본다. 사용 중지와 같은 권한이다.
// 자기 자신은 된다: 다른 곳에 남겨 둔 세션을 끝내는 것이다.
func (s *State) RevokeSessions(actor, user string) error {
	if actor == user {
		return nil
	}
	_, err := s.User(actor, user, UserDisable)
	return err
}

// DeleteUser 는 사용자를 지울 수 있는지 본다. 지우면 그 사람의 권한에서 나온 권한도 함께 사라지므로, 모두 actor 에게서 나온 것이어야 한다.
func (s *State) DeleteUser(actor, user string) error {
	if _, err := s.User(actor, user, UserDelete); err != nil {
		return err
	}
	if err := s.keepRoot(user); err != nil {
		return err
	}
	for _, g := range s.grants {
		if g.User == user && !s.derived(actor, g) {
			return ErrDenied
		}
	}
	return s.canIssueAll(actor, func(g Grant) bool { return g.Group != "" && slices.Contains(s.member[user], g.Group) })
}

func (s *State) keepRoot(user string) error {
	if !s.root(user) {
		return nil
	}
	for id := range s.users {
		if id != user && s.root(id) {
			return nil
		}
	}
	return ErrDenied
}

// DeleteGroup 은 그룹을 지울 수 있는지 본다. 보이지 않는 구성원이나 권한이 있으면 지울 수 없다.
func (s *State) DeleteGroup(actor, group string) error {
	if _, err := s.Group(actor, group, GroupDelete); err != nil {
		return err
	}
	for _, u := range s.people[group] {
		if _, err := s.User(actor, u, UserView); err != nil {
			return ErrDenied
		}
	}
	for _, g := range s.grants {
		if g.Group == group && !s.derived(actor, g) {
			return ErrDenied
		}
	}
	return nil
}

// DeleteUnit 은 빈 영역만 지울 수 있게 한다. 맨 위 영역과 관리 권한의 범위로 쓰이는 영역은 지울 수 없다.
func (s *State) DeleteUnit(actor, unit string) error {
	u, err := s.Unit(actor, unit, UnitDelete)
	if err != nil {
		return err
	}
	if u.Parent == "" {
		return ErrDenied
	}
	for _, v := range s.units {
		if v.Parent == unit {
			return ErrDenied
		}
	}
	for _, v := range s.users {
		if v.Unit == unit {
			return ErrDenied
		}
	}
	for _, v := range s.groups {
		if v.Unit == unit {
			return ErrDenied
		}
	}
	for _, g := range s.grants {
		if g.Scope.Unit == unit {
			return ErrDenied
		}
	}
	for _, r := range s.roles {
		if r.Unit == unit {
			return ErrDenied
		}
	}
	return nil
}
