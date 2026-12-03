package access

import (
	"cmp"
	"slices"
)

// Directory 는 한 사람이 관리할 수 있는 것의 목록이다. 보이지 않는 것을 가리키는 값은 모두 뺀다.
type Directory struct {
	Units   []Unit
	Users   []User
	Groups  []Group
	Members []Member
	Grants  []Grant
}

// Named 는 사용자, 그룹, 영역의 종류와 이름이다.
type Named struct {
	Kind string `json:"kind"` // user | group | unit
	Name string `json:"name"`
}

// Names 는 ids 가운데 아는 것의 이름을 준다. 볼 수 있는지는 확인하지 않으므로 감사 기록에만 쓴다.
func (s *State) Names(ids ...string) map[string]Named {
	out := map[string]Named{}
	for _, id := range ids {
		if v, ok := s.users[id]; ok {
			out[id] = Named{"user", v.Name}
		} else if v, ok := s.groups[id]; ok {
			out[id] = Named{"group", v.Name}
		} else if v, ok := s.units[id]; ok {
			out[id] = Named{"unit", v.Name}
		}
	}
	return out
}

// Derived 는 id 의 권한에서 (몇 단계를 거쳐서든) 나온 권한의 수다. 감사 기록에만 쓴다.
func (s *State) Derived(id string) int {
	n := 0
	for _, g := range s.grants {
		for range len(s.grants) {
			if g.Parent == "" {
				break
			}
			if g.Parent == id {
				n++
				break
			}
			g = s.grants[g.Parent]
		}
	}
	return n
}

// Root 는 사용 중인 최고 관리자인지 알려 준다.
func (s *State) Root(user string) bool { return s.root(user) }

// HasUser 는 그런 사용자가 있는지다.
func (s *State) HasUser(user string) bool {
	_, ok := s.users[user]
	return ok
}

// Directory 는 actor 에게 보이는 것만 모은다. 하나하나 다른 판정과 같은 함수로 확인한다.
func (s *State) Directory(actor string) Directory {
	d := Directory{Units: []Unit{}, Users: []User{}, Groups: []Group{}, Members: []Member{}, Grants: []Grant{}}
	seen := map[string]bool{}
	for id := range s.units {
		if u, err := s.Unit(actor, id, UnitView); err == nil {
			d.Units, seen[id] = append(d.Units, u), true
		}
	}
	for i := range d.Units {
		if !seen[d.Units[i].Parent] {
			d.Units[i].Parent = ""
		}
	}
	for id := range s.users {
		if u, err := s.User(actor, id, UserView); err == nil {
			d.Users, seen[id] = append(d.Users, u), true
		}
	}
	for id := range s.groups {
		if g, err := s.Group(actor, id, GroupView); err == nil {
			d.Groups = append(d.Groups, g)
			for _, u := range s.people[id] {
				if seen[u] {
					d.Members = append(d.Members, Member{Group: id, User: u})
				}
			}
		}
	}
	for id := range s.grants {
		if g, err := s.Grant(actor, id, GrantView); err == nil {
			d.Grants, seen[id] = append(d.Grants, g), true
		}
	}
	for i := range d.Grants {
		if !seen[d.Grants[i].Parent] {
			d.Grants[i].Parent = "" // 자기나 상위의 권한이다
		}
	}
	slices.SortFunc(d.Units, func(a, b Unit) int { return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID)) })
	slices.SortFunc(d.Users, func(a, b User) int { return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID)) })
	slices.SortFunc(d.Groups, func(a, b Group) int { return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID)) })
	slices.SortFunc(d.Members, func(a, b Member) int {
		return cmp.Or(cmp.Compare(a.Group, b.Group), cmp.Compare(a.User, b.User))
	})
	slices.SortFunc(d.Grants, func(a, b Grant) int {
		return cmp.Or(cmp.Compare(a.Permission, b.Permission), cmp.Compare(a.ID, b.ID))
	})
	return d
}
