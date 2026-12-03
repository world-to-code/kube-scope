package store

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"
)

// Grant 는 한 종류를 어디에서 list 할 수 있는지다.
type Grant struct {
	Group, Resource string
	Kind            string   // 자세히 수집하는 종류만. 나머지는 빈 문자열
	All             bool     // 클러스터 전체
	Namespaces      []string // All 이 아닐 때 볼 수 있는 네임스페이스
}

// Action 은 저장된 정보를 읽는 동작이다.
type Action int

const (
	View    Action = iota // 지금 상태
	History               // 과거 상태와 변화
	Events
	Metrics // Pod 의 사용량
	Logs    // Pod 의 로그와 그 파드에서 잡힌 보안 이벤트 (실행한 명령줄)
)

// StateAction 은 at 시각의 상태를 보는 데 필요한 동작이다. 과거의 상태를 하나씩 보면 이력을 보는 것과 같다.
func StateAction(at time.Time) Action {
	if time.Since(at) > time.Minute {
		return History
	}
	return View
}

// filter 는 볼 수 있는지 정하는 조건 하나다. SQL 은 "and" 없이 조건만 돌려주고 인자를 args 뒤에 붙인다.
type filter interface {
	kinds(a Action, args *[]any) string
	catalog(args *[]any) string
	events(args *[]any) string
	sees(a Action, kind, namespace, name string) bool
	seesAll(a Action, kind string) bool
	partial(resource string) bool // "그룹/리소스" 를 일부라도 볼 수 있다
	configKey(namespace, name, key string) bool
}

// Scope 는 요청한 사용자가 볼 수 있는 범위다. 모든 조건을 통과해야 보이고, 조건이 하나도 없으면 아무것도 보이지 않는다.
// nil 이면 제한이 없다 (로그인을 쓰지 않을 때).
type Scope struct {
	key     string
	filters []filter
	// local 이면 자기 클러스터만 본다. 권한에 클러스터가 없으므로 최고 관리자가 아니면 local 이다.
	local bool
}

// AllClusters 는 다른 클러스터도 볼 수 있는지 알려 준다. nil(로그인을 쓰지 않음)이면 볼 수 있다.
func (s *Scope) AllClusters() bool {
	return s == nil || !s.local
}

func newScope(f filter, source any) (*Scope, error) {
	raw, err := json.Marshal(source)
	if err != nil {
		return nil, fmt.Errorf("권한 범위 변환: %w", err)
	}
	return &Scope{key: fmt.Sprintf("%T:%x", f, sha256.Sum256(raw)), filters: []filter{f}}, nil
}

// Intersect 는 둘 다 허용하는 범위다. 하나라도 nil 이면 nil 이다 (부르는 쪽은 범위를 정하지 못한 것으로 다룬다).
func Intersect(a, b *Scope) *Scope {
	if a == nil || b == nil {
		return nil
	}
	return &Scope{key: a.key + "&" + b.key, filters: slices.Concat(a.filters, b.filters), local: a.local || b.local}
}

// Key 는 범위가 같으면 같은 값이다. 사용자마다 다른 결과를 캐시에서 섞지 않는 데 쓴다.
func (s *Scope) Key() string {
	if s == nil {
		return ""
	}
	return s.key
}

func (s *Scope) every(f func(filter) bool) bool {
	if s == nil {
		return true
	}
	return len(s.filters) > 0 && !slices.ContainsFunc(s.filters, func(v filter) bool { return !f(v) })
}

// SeesAll 은 주어진 종류를 모두 클러스터 전체에서 볼 수 있는지 알려 준다.
func (s *Scope) SeesAll(a Action, kinds ...string) bool {
	return s.every(func(f filter) bool {
		return !slices.ContainsFunc(kinds, func(k string) bool { return !f.seesAll(a, k) })
	})
}

// Sees 는 리소스 하나를 볼 수 있는지 알려 준다. DB 를 거치지 않는 값에 쓴다.
func (s *Scope) Sees(a Action, kind, namespace, name string) bool {
	return s.every(func(f filter) bool { return f.sees(a, kind, namespace, name) })
}

func (s *Scope) sql(f func(filter) string) string {
	if s == nil {
		return ""
	}
	if len(s.filters) == 0 {
		return " and false"
	}
	var b strings.Builder
	for _, v := range s.filters {
		b.WriteString(" and (" + f(v) + ")")
	}
	return b.String()
}

type scopeKey struct{}

// WithScope 는 이 요청의 모든 조회를 범위로 제한한다.
func WithScope(ctx context.Context, s *Scope) context.Context {
	return context.WithValue(ctx, scopeKey{}, s)
}

// ScopeFrom 은 요청의 범위다. 없으면 nil (제한 없음).
func ScopeFrom(ctx context.Context) *Scope {
	s, _ := ctx.Value(scopeKey{}).(*Scope)
	return s
}

// 아래 함수는 " and (…)" 조건을 돌려주고 인자를 args 뒤에 붙인다. 범위가 없으면 빈 문자열이다.

func scopeKinds(ctx context.Context, a Action, args *[]any) string {
	return ScopeFrom(ctx).sql(func(f filter) string { return f.kinds(a, args) })
}

func scopeCatalog(ctx context.Context, args *[]any) string {
	return ScopeFrom(ctx).sql(func(f filter) string { return f.catalog(args) })
}

func scopeEvents(ctx context.Context, args *[]any) string {
	return ScopeFrom(ctx).sql(func(f filter) string { return f.events(args) })
}

// hideKeys 는 볼 수 없는 ConfigMap 키 이름을 뺀다. 조회 함수가 행을 돌려주기 전에 불러야, 그 위의 어떤 코드도 숨긴 키를 받지 않는다.
func hideKeys(ctx context.Context, r *ResourceRow) {
	sc := ScopeFrom(ctx)
	if sc == nil || r.Kind != "ConfigMap" || len(r.StatusJSON) == 0 {
		return
	}
	var doc map[string]json.RawMessage
	if json.Unmarshal(r.StatusJSON, &doc) != nil {
		r.StatusJSON = nil
		return
	}
	hidden := false
	for _, field := range []string{"dataKeys", "binaryDataKeys", "changedKeys"} {
		raw, ok := doc[field]
		if !ok {
			continue
		}
		var keys []string
		if json.Unmarshal(raw, &keys) != nil { // 모르는 모양이면 통째로 뺀다
			delete(doc, field)
			hidden = true
			continue
		}
		n := len(keys)
		keys = slices.DeleteFunc(keys, func(k string) bool {
			return !sc.every(func(f filter) bool { return f.configKey(r.Namespace, r.Name, k) })
		})
		hidden = hidden || len(keys) < n
		doc[field], _ = json.Marshal(keys) // 문자열 목록은 실패하지 않는다
	}
	if hidden {
		doc["keysHidden"] = json.RawMessage("true")
	}
	r.StatusJSON, _ = json.Marshal(doc)
}

// kubeFilter 는 쿠버네티스 RBAC 의 답이다. list 할 수 있으면 상태, 이력, 키 이름을 모두 볼 수 있다.
type kubeFilter struct {
	known          []string // 권한을 물어본 종류 (볼 수 없는 것 포함)
	byKind, byName reach
	eventsAll      bool
	eventsIn       []string
	visible        map[string]bool
}

// reach 는 이름마다 전체(all) 또는 (names[i], namespaces[i]) 쌍이다.
type reach struct{ all, names, namespaces []string }

func (r *reach) add(name string, g Grant) {
	if g.All {
		r.all = append(r.all, name)
		return
	}
	for _, ns := range g.Namespaces {
		if ns != "" { // 빈 값은 클러스터 범위 리소스다. 네임스페이스 권한으로는 볼 수 없다.
			r.names, r.namespaces = append(r.names, name), append(r.namespaces, ns)
		}
	}
}

// NewScope 는 권한으로 범위를 만든다. 들어 있지 않은 종류는 볼 수 없다.
func NewScope(grants []Grant) (*Scope, error) {
	grants = slices.Clone(grants)
	slices.SortFunc(grants, func(a, b Grant) int { return strings.Compare(a.Group+"/"+a.Resource, b.Group+"/"+b.Resource) })
	// 빈 배열로 시작한다: nil 은 SQL 에서 null 이 되어 조건의 뜻이 달라진다.
	empty := func() reach { return reach{all: []string{}, names: []string{}, namespaces: []string{}} }
	s := kubeFilter{known: []string{}, byKind: empty(), byName: empty(), eventsIn: []string{}, visible: map[string]bool{}}
	for i := range grants {
		g := &grants[i]
		g.Namespaces = slices.Sorted(slices.Values(g.Namespaces))
		name := g.Group + "/" + g.Resource
		s.byName.add(name, *g)
		s.visible[name] = g.All || len(g.Namespaces) > 0
		if g.Kind != "" {
			s.known = append(s.known, g.Kind)
			s.byKind.add(g.Kind, *g)
		}
		if name == "/events" {
			var r reach
			r.add("", *g)
			s.eventsAll = g.All
			s.eventsIn = append(s.eventsIn, r.namespaces...)
		}
	}
	return newScope(s, grants)
}

func (r reach) has(name, namespace string) bool {
	if slices.Contains(r.all, name) {
		return true
	}
	for i, v := range r.names {
		if v == name && r.namespaces[i] == namespace {
			return true
		}
	}
	return false
}

func (r reach) sql(name string, args *[]any) string {
	n := len(*args)
	*args = append(*args, r.all, r.names, r.namespaces)
	return fmt.Sprintf("%[1]s = any($%[2]d) or (%[1]s, namespace) in (select * from unnest($%[3]d::text[], $%[4]d::text[]))", name, n+1, n+2, n+3)
}

// podMetrics 는 쿠버네티스에서 Pod 사용량을 주는 종류다. 사용량은 Pod 와 이것을 모두 list 할 수 있어야 보인다.
const podMetrics = "metrics.k8s.io/pods"

func (k kubeFilter) kinds(a Action, args *[]any) string {
	if a == Logs {
		return "false"
	}
	cond := k.byKind.sql("kind", args)
	if a == Metrics {
		return "kind = 'Pod' and (" + cond + ") and (" + k.byName.sql("'"+podMetrics+"'::text", args) + ")"
	}
	return cond
}

func (k kubeFilter) catalog(args *[]any) string {
	return k.byName.sql("(api_group || '/' || resource)", args)
}

// events: Event 를 볼 수 있어야 하고, 대상이 아는 종류면 그 종류도 볼 수 있어야 한다.
func (k kubeFilter) events(args *[]any) string {
	n := len(*args)
	*args = append(*args, k.eventsAll, k.eventsIn, k.known, k.byKind.all, k.byKind.names, k.byKind.namespaces)
	return fmt.Sprintf(`($%d::bool or namespace = any($%d)) and (object_kind <> all($%d) or object_kind = any($%d)
  or (object_kind, namespace) in (select * from unnest($%d::text[], $%d::text[])))`, n+1, n+2, n+3, n+4, n+5, n+6)
}

func (k kubeFilter) sees(a Action, kind, namespace, _ string) bool {
	if a == Logs { // 쿠버네티스 권한으로 볼 때는 로그 권한을 모른다: 막는다
		return false
	}
	if a == Metrics && (kind != "Pod" || !k.byName.has(podMetrics, namespace)) {
		return false
	}
	return k.byKind.has(kind, namespace)
}

func (k kubeFilter) seesAll(a Action, kind string) bool {
	if a == Logs {
		return false
	}
	if a == Metrics && (kind != "Pod" || !slices.Contains(k.byName.all, podMetrics)) {
		return false
	}
	return slices.Contains(k.byKind.all, kind)
}
func (k kubeFilter) partial(resource string) bool { return k.visible[resource] }

// configKey: ConfigMap 을 list 할 수 있으면 키도 모두 볼 수 있다. 볼 수 없는 ConfigMap 은 조회에서 이미 빠진다.
func (k kubeFilter) configKey(string, string, string) bool { return true }
