package store

import (
	"fmt"
	"slices"
	"strings"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// grantFilter 는 KubeScope 권한이다.
type grantFilter struct {
	known []string // 자세히 수집하는 종류
	rules map[Action][]access.Scope
	keys  []access.Scope // ConfigMap 키 이름
}

var actionPermission = map[Action]access.Permission{
	View: access.ResourceView, History: access.ResourceHistory, Events: access.ResourceEvents,
}

// everything 은 최고 관리자의 범위다. 따로 예외를 두지 않고 모든 것을 허용하는 권한으로 같은 길을 지나게 한다.
func everything() []access.Grant {
	var out []access.Grant
	for _, ns := range []string{access.Any, ""} {
		for _, p := range actionPermission {
			out = append(out, access.Grant{Permission: p, Scope: access.Scope{Namespace: ns, Group: access.Any, Resource: access.Any, Name: access.Any}})
		}
	}
	return append(out, access.Grant{Permission: access.ConfigKeys,
		Scope: access.Scope{Namespace: access.Any, Resource: "configmaps", Name: access.Any, Key: access.Any}})
}

// NewAccessScope 는 사용자에게 적용되는 KubeScope 권한으로 범위를 만든다. 권한이 없으면 아무것도 보이지 않는다.
func NewAccessScope(st *access.State, user string) (*Scope, error) {
	grants := st.Effective(user)
	if st.Root(user) {
		grants = everything()
	}
	f := grantFilter{rules: map[Action][]access.Scope{}, keys: []access.Scope{}}
	for k := range KindResources {
		f.known = append(f.known, k)
	}
	slices.Sort(f.known)
	for _, g := range grants {
		if access.Implies(g.Permission, access.ConfigKeys) {
			f.keys = append(f.keys, g.Scope)
		}
		sc := g.Scope
		sc.Key = "" // 키 하나의 권한으로도 그 ConfigMap 은 보인다
		for a, p := range actionPermission {
			if access.Implies(g.Permission, p) {
				f.rules[a] = append(f.rules[a], sc)
			}
		}
	}
	for a := range f.rules {
		f.rules[a] = normalize(f.rules[a])
	}
	f.keys = normalize(f.keys)
	return newScope(f, []any{f.rules, f.keys})
}

// normalize 는 순서와 중복이 달라도 같은 범위가 같은 키를 갖게 한다.
func normalize(v []access.Scope) []access.Scope {
	slices.SortFunc(v, func(a, b access.Scope) int { return slices.Compare(fields(a), fields(b)) })
	return slices.Compact(v)
}

func fields(s access.Scope) []string {
	return []string{s.Namespace, s.Group, s.Resource, s.Name, s.Key}
}

// unknownKind 는 자세히 수집하지 않는 모든 종류를 뜻한다. Event 에는 API 그룹이 없어, 모든 종류를 볼 수 있을 때만 쓴다.
const unknownKind = "*"

// expand 는 규칙을 (종류, 네임스페이스, 이름) 으로 푼다. 관측과 Event 에는 API 그룹 없이 종류만 저장돼 있다.
func (f grantFilter) expand(a Action) (kinds, namespaces, names []string) {
	kinds, namespaces, names = []string{}, []string{}, []string{} // nil 은 SQL 에서 null 이 된다
	for _, r := range f.rules[a] {
		add := func(kind string) {
			kinds, namespaces, names = append(kinds, kind), append(namespaces, r.Namespace), append(names, r.Name)
		}
		for _, k := range f.known {
			if covers(r, KindResources[k]) {
				add(k)
			}
		}
		if r.Group == access.Any && r.Resource == access.Any {
			add(unknownKind)
		}
	}
	return kinds, namespaces, names
}

func covers(r access.Scope, k KindResource) bool {
	return access.Match(r.Group, k.Group) && access.Match(r.Resource, k.Name)
}

// place 는 규칙 r 의 네임스페이스와 이름이 행과 맞는지 보는 SQL 이다. access 의 판정과 같아야 한다.
func place(name string) string {
	return "(r.ns = namespace or r.ns = '*' and namespace <> '') and (r.nm = " + name + " or r.nm = '*')"
}

func (f grantFilter) kinds(a Action, args *[]any) string {
	k, ns, nm := f.expand(a)
	n := len(*args)
	*args = append(*args, k, ns, nm)
	return fmt.Sprintf(`exists (select 1 from unnest($%d::text[], $%d::text[], $%d::text[]) r(k, ns, nm) where r.k = kind and `, n+1, n+2, n+3) + place("name") + ")"
}

func (f grantFilter) events(args *[]any) string {
	k, ns, nm := f.expand(Events)
	n := len(*args)
	*args = append(*args, k, ns, nm, f.known)
	return fmt.Sprintf(`exists (select 1 from unnest($%d::text[], $%d::text[], $%d::text[]) r(k, ns, nm)
  where (r.k = object_kind or r.k = '*' and object_kind <> all($%d)) and `, n+1, n+2, n+3, n+4) + place("object_name") + ")"
}

func (f grantFilter) catalog(args *[]any) string {
	ns, g, res, nm := []string{}, []string{}, []string{}, []string{}
	for _, r := range f.rules[View] {
		ns, g, res, nm = append(ns, r.Namespace), append(g, r.Group), append(res, r.Resource), append(nm, r.Name)
	}
	n := len(*args)
	*args = append(*args, ns, g, res, nm)
	return fmt.Sprintf(`exists (select 1 from unnest($%d::text[], $%d::text[], $%d::text[], $%d::text[]) r(ns, g, res, nm)
  where (r.g = api_group or r.g = '*') and (r.res = resource or r.res = '*') and `, n+1, n+2, n+3, n+4) + place("name") + ")"
}

func (f grantFilter) sees(a Action, kind, namespace, name string) bool {
	k, ok := KindResources[kind]
	return ok && slices.ContainsFunc(f.rules[a], func(r access.Scope) bool {
		return covers(r, k) && access.MatchNamespace(r.Namespace, namespace) && access.Match(r.Name, name)
	})
}

func (f grantFilter) seesAll(a Action, kind string) bool {
	k, ok := KindResources[kind]
	where := access.Any
	if k.Cluster {
		where = ""
	}
	return ok && slices.ContainsFunc(f.rules[a], func(r access.Scope) bool {
		return covers(r, k) && r.Namespace == where && r.Name == access.Any
	})
}

func (f grantFilter) partial(resource string) bool {
	group, name, _ := strings.Cut(resource, "/")
	return slices.ContainsFunc(f.rules[View], func(r access.Scope) bool { return covers(r, KindResource{Group: group, Name: name}) })
}

func (f grantFilter) configKey(namespace, name, key string) bool {
	return slices.ContainsFunc(f.keys, func(r access.Scope) bool {
		return access.MatchNamespace(r.Namespace, namespace) && access.Match(r.Name, name) && access.Match(r.Key, key)
	})
}
