package store

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

// Grant 는 한 종류를 어디에서 list 할 수 있는지다.
type Grant struct {
	Group, Resource string
	Kind            string   // 자세히 수집하는 종류만. 나머지는 빈 문자열
	All             bool     // 클러스터 전체
	Namespaces      []string // All 이 아닐 때 볼 수 있는 네임스페이스
}

// Scope 는 요청한 사용자가 볼 수 있는 범위다. nil 이면 제한이 없다 (로그인을 쓰지 않을 때).
type Scope struct {
	key              string
	known            []string // 권한을 물어본 종류 (볼 수 없는 것 포함)
	kinds, resources reach
	eventsAll        bool
	eventsIn         []string
	partial          map[string]bool // 일부라도 볼 수 있는 "그룹/리소스"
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
	s := &Scope{known: []string{}, kinds: empty(), resources: empty(), eventsIn: []string{}, partial: map[string]bool{}}
	for i := range grants {
		g := &grants[i]
		g.Namespaces = slices.Sorted(slices.Values(g.Namespaces))
		name := g.Group + "/" + g.Resource
		s.resources.add(name, *g)
		s.partial[name] = g.All || len(g.Namespaces) > 0
		if g.Kind != "" {
			s.known = append(s.known, g.Kind)
			s.kinds.add(g.Kind, *g)
		}
		if name == "/events" {
			var r reach
			r.add("", *g)
			s.eventsAll = g.All
			s.eventsIn = append(s.eventsIn, r.namespaces...)
		}
	}
	raw, err := json.Marshal(grants)
	if err != nil {
		return nil, fmt.Errorf("권한 범위 변환: %w", err)
	}
	s.key = fmt.Sprintf("%x", sha256.Sum256(raw))
	return s, nil
}

// Key 는 범위가 같으면 같은 값이다. 사용자마다 다른 결과를 캐시에서 섞지 않는 데 쓴다.
func (s *Scope) Key() string {
	if s == nil {
		return ""
	}
	return s.key
}

// SeesAll 은 주어진 종류를 모두 클러스터 전체에서 볼 수 있는지 알려 준다.
func (s *Scope) SeesAll(kinds ...string) bool {
	if s == nil {
		return true
	}
	for _, k := range kinds {
		if !slices.Contains(s.kinds.all, k) {
			return false
		}
	}
	return true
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

func (r reach) sql(name string, args *[]any) string {
	n := len(*args)
	*args = append(*args, r.all, r.names, r.namespaces)
	return fmt.Sprintf(" and (%[1]s = any($%[2]d) or (%[1]s, namespace) in (select * from unnest($%[3]d::text[], $%[4]d::text[])))", name, n+1, n+2, n+3)
}

// 아래 함수는 " and (…)" 조건을 돌려주고 인자를 args 뒤에 붙인다. 범위가 없으면 빈 문자열이다.

func scopeKinds(ctx context.Context, args *[]any) string {
	s := ScopeFrom(ctx)
	if s == nil {
		return ""
	}
	return s.kinds.sql("kind", args)
}

func scopeCatalog(ctx context.Context, args *[]any) string {
	s := ScopeFrom(ctx)
	if s == nil {
		return ""
	}
	return s.resources.sql("(api_group || '/' || resource)", args)
}

// scopeEvents: Event 를 볼 수 있어야 하고, 대상이 아는 종류면 그 종류도 볼 수 있어야 한다.
func scopeEvents(ctx context.Context, args *[]any) string {
	s := ScopeFrom(ctx)
	if s == nil {
		return ""
	}
	n := len(*args)
	*args = append(*args, s.eventsAll, s.eventsIn, s.known, s.kinds.all, s.kinds.names, s.kinds.namespaces)
	return fmt.Sprintf(` and ($%d::bool or namespace = any($%d)) and (object_kind <> all($%d) or object_kind = any($%d)
  or (object_kind, namespace) in (select * from unnest($%d::text[], $%d::text[])))`, n+1, n+2, n+3, n+4, n+5, n+6)
}
