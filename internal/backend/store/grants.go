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
	View: access.ResourceView, History: access.ResourceHistory, Events: access.ResourceEvents, Metrics: access.PodMetrics,
	Logs: access.PodLogs,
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
	sc, err := newScope(f, []any{f.rules, f.keys, st.Root(user)})
	if err == nil && !st.Root(user) {
		sc.filters = append(sc.filters, hideRBAC{})
		sc.local = true // 다른 클러스터는 최고 관리자만 (권한에 클러스터가 없다)
	}
	return sc, err
}

// normalize 는 순서와 중복이 달라도 같은 범위가 같은 키를 갖게 한다.
func normalize(v []access.Scope) []access.Scope {
	slices.SortFunc(v, func(a, b access.Scope) int { return slices.Compare(fields(a), fields(b)) })
	return slices.Compact(v)
}

func fields(s access.Scope) []string {
	return []string{s.Namespace, s.Group, s.Resource, s.Name, s.Owner, s.Key}
}

// unknownKind 는 자세히 수집하지 않는 모든 종류를 뜻한다. Event 에는 API 그룹이 없어, 모든 종류를 볼 수 있을 때만 쓴다.
const unknownKind = "*"

func covers(r access.Scope, k KindResource) bool {
	return access.Match(r.Group, k.Group) && access.Match(r.Resource, k.Name)
}

// table 은 규칙을 SQL 의 행으로 펼친 것이다. 배열은 빈 배열로 시작한다: nil 은 SQL 에서 null 이 된다.
type table struct {
	kinds, groups, resources, namespaces, names []string
	owners                                      []int32 // ownerKinds 의 몇 번째인지(1부터). 0 이면 이름으로 정한 규칙
	ownerGroups, ownerKinds, ownerNames         []string
	seen                                        map[string]int32
}

func newTable() *table {
	return &table{kinds: []string{}, groups: []string{}, resources: []string{}, namespaces: []string{}, names: []string{},
		owners: []int32{}, seen: map[string]int32{}}
}

// add 는 규칙 하나를 넣는다. 모르는 종류의 워크로드는 넣지 않는다: 아무것도 허용하지 않는다.
func (t *table) add(kind string, r access.Scope) {
	var owner int32
	if r.Owner != "" {
		if owner = t.owner(r.Owner); owner == 0 {
			return
		}
	}
	t.kinds, t.groups, t.resources = append(t.kinds, kind), append(t.groups, r.Group), append(t.resources, r.Resource)
	t.namespaces, t.names = append(t.namespaces, likeName(r.Namespace)), append(t.names, likeName(r.Name))
	t.owners = append(t.owners, owner)
}

func (t *table) owner(v string) int32 {
	if i, ok := t.seen[v]; ok {
		return i
	}
	group, resource, name, ok := access.SplitOwner(v)
	kind := kindOf(group, resource)
	if !ok || kind == "" {
		return 0
	}
	t.ownerGroups, t.ownerKinds, t.ownerNames = append(t.ownerGroups, group), append(t.ownerKinds, kind), append(t.ownerNames, name)
	t.seen[v] = int32(len(t.ownerKinds)) //nolint:gosec // 권한의 수를 넘지 않는다
	return t.seen[v]
}

func kindOf(group, resource string) string {
	for kind, k := range KindResources {
		if k.Group == group && k.Name == resource && !k.Cluster {
			return kind
		}
	}
	return ""
}

// likeName 은 access.MatchName 과 같은 뜻의 LIKE 문자열이다.
func likeName(v string) string { return strings.ReplaceAll(escapeLike(v), access.Any, "%") }

// sql 은 행에 맞는 규칙이 있는지 보는 조건이다. match 는 종류를, name 은 이름이 든 칸을 정한다. access 의 판정과 같아야 한다.
func (t *table) sql(match, name string, args *[]any) string {
	n := len(*args)
	*args = append(*args, t.kinds, t.groups, t.resources, t.namespaces, t.names, t.owners)
	target := "r.ow = 0 and " + name + " like r.nm"
	if len(t.ownerKinds) > 0 {
		target = "(" + target + " or r.ow > 0 and (cluster_id, uid, r.ow) in (" + descendants(t.ownerGroups, t.ownerKinds, t.ownerNames, args) + "))"
	}
	return fmt.Sprintf(`exists (select 1 from unnest($%d::text[], $%d::text[], $%d::text[], $%d::text[], $%d::text[], $%d::int[]) r(k, g, res, ns, nm, ow)
  where %s and namespace like r.ns and (namespace <> '' or r.ns = '') and %s)`, n+1, n+2, n+3, n+4, n+5, n+6, match, target)
}

// descendants 는 워크로드들이 (몇 단계를 거쳐서든) 만든 것의 (cluster_id, uid, 몇 번째 워크로드인지)다.
// 바깥 행을 쓰지 않으므로 조회마다 한 번만 계산한다. 워크로드는 이름으로 찾아, 지웠다 다시 만들어도 이어진다.
func descendants(groups, kinds, names []string, args *[]any) string {
	n := len(*args)
	*args = append(*args, groups, kinds, names)
	return fmt.Sprintf(`with recursive made as (
    select o.cluster_id as c, o.uid as u, w.i::int as i
      from unnest($%d::text[], $%d::text[], $%d::text[]) with ordinality w(g, k, n, i)
      join resource_owner o on o.owner_kind = w.k and o.owner_group = w.g and o.owner_name = w.n
    union
    select o.cluster_id, o.uid, made.i from made join resource_owner o on o.cluster_id = made.c and o.owner_uid = made.u)
  select c, u, i from made`, n+1, n+2, n+3)
}

// expand 는 규칙을 종류마다 하나씩 푼다. 관측과 Event 에는 API 그룹 없이 종류만 저장돼 있다.
func (f grantFilter) expand(a Action) *table {
	t := newTable()
	for _, r := range f.rules[a] {
		for _, k := range f.known {
			if covers(r, KindResources[k]) {
				t.add(k, r)
			}
		}
		if r.Group == access.Any && r.Resource == access.Any {
			t.add(unknownKind, r)
		}
	}
	return t
}

func (f grantFilter) kinds(a Action, args *[]any) string {
	return f.expand(a).sql("r.k = kind", "name", args)
}

func (f grantFilter) events(args *[]any) string {
	*args = append(*args, f.known)
	match := fmt.Sprintf("(r.k = object_kind or r.k = '*' and object_kind <> all($%d))", len(*args))
	return f.expand(Events).sql(match, "object_name", args)
}

func (f grantFilter) catalog(args *[]any) string {
	t := newTable()
	for _, r := range f.rules[View] {
		t.add("", r)
	}
	return t.sql("(r.g = api_group or r.g = '*') and (r.res = resource or r.res = '*')", "name", args)
}

// sees 는 DB 를 거치지 않으므로 무엇이 만들었는지 모른다. 워크로드로 정한 규칙은 쓰지 않는다.
func (f grantFilter) sees(a Action, kind, namespace, name string) bool {
	k, ok := KindResources[kind]
	return ok && slices.ContainsFunc(f.rules[a], func(r access.Scope) bool {
		return covers(r, k) && access.MatchNamespace(r.Namespace, namespace) && r.Owner == "" && access.MatchName(r.Name, name)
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
		return access.MatchNamespace(r.Namespace, namespace) && access.MatchName(r.Name, name) && access.MatchName(r.Key, key)
	})
}
