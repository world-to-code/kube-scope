package api

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type fixedScope struct {
	scope *store.Scope
	err   error
}

func (f *fixedScope) Scope(context.Context) (*store.Scope, error) { return f.scope, f.err }

func scopeOf(t *testing.T, kinds ...string) *store.Scope {
	t.Helper()
	var g []store.Grant
	for _, k := range kinds {
		g = append(g, store.Grant{Resource: k, Kind: k, All: true})
	}
	s, err := store.NewScope(g)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// 조회를 추가하면 실패한다. 권한 범위를 적용하고 store 의 TestScope 에 넣은 뒤 여기에 적는다.
func TestEveryReadIsScoped(t *testing.T) {
	scoped := []string{"CatalogKinds", "CatalogObjects", "Changes", "ConfigChanges", "Events", "History", "Observations", "Owners", "PodUsage", "ProblemSince",
		"ResourceAt", "StateAt", "Timeline", "UsagePods", "WarningsByNamespace"}
	unscoped := []string{"Range"} // 저장된 기간만 준다
	want := slices.Sorted(slices.Values(append(scoped, unscoped...)))
	var got []string
	for i, r := 0, reflect.TypeFor[Reader](); i < r.NumMethod(); i++ {
		got = append(got, r.Method(i).Name)
	}
	if slices.Sort(got); !slices.Equal(got, want) {
		t.Fatalf("확인하지 않은 조회가 있다: %v, 확인한 것 %v", got, want)
	}
}

func TestAuthorizerFailsClosed(t *testing.T) {
	f := &fakeReader{rows: sample().Rows}
	s, h := newTestServer(f)
	for _, a := range []*fixedScope{{err: errors.New("api")}, {}} {
		s.Authz = a
		for _, path := range []string{"/api/v1/meta", "/api/v1/resources", "/api/v1/usage/nodes", "/api/v1/catalog/kinds"} {
			if code := get(t, h, path, nil); code != 503 {
				t.Errorf("%s: 권한을 모르는데 %d", path, code)
			}
		}
	}
	s.Authz = &fixedScope{err: store.ErrNotFound}
	if code := get(t, h, "/api/v1/resources", nil); code != 403 {
		t.Errorf("등록되지 않은 계정인데 %d", code)
	}
	if f.stateCalls != 0 {
		t.Error("권한을 모르는데 데이터를 읽었다")
	}
}

func TestStateCacheIsPerScope(t *testing.T) {
	f := &fakeReader{rows: sample().Rows}
	s, h := newTestServer(f)
	for i, step := range []struct {
		scope *store.Scope
		calls int
	}{{scopeOf(t, "Pod"), 1}, {scopeOf(t, "Pod"), 1}, {scopeOf(t, "Pod", "Node"), 2}} {
		s.Authz = &fixedScope{scope: step.scope}
		if code := get(t, h, "/api/v1/resources", nil); code != 200 || f.stateCalls != step.calls {
			t.Errorf("%d: 응답 %d, 조회 %d번, 기대 %d번", i, code, f.stateCalls, step.calls)
		}
	}
}

func TestNodeUsageAndSecurityNeedFullAccess(t *testing.T) {
	s, h := newTestServer(&fakeReader{rows: sample().Rows})
	s.SetNodeUsage([]flusher.NodeUsage{{Node: "n1", At: t0.Add(-time.Second)}})
	full := append([]string{"Pod", "Node"}, store.SecurityKinds...)
	for _, c := range []struct {
		name            string
		kinds           []string
		nodes, security int
	}{
		{"Pod 만", []string{"Pod"}, 0, 403},
		{"정책 하나 빠짐", full[:len(full)-1], 1, 403},
		{"모두", full, 1, 200},
	} {
		s.Authz = &fixedScope{scope: scopeOf(t, c.kinds...)}
		var usage struct{ Items []NodeUsage }
		get(t, h, "/api/v1/usage/nodes", &usage)
		if code := get(t, h, "/api/v1/security", nil); len(usage.Items) != c.nodes || code != c.security {
			t.Errorf("%s: 노드 %d, 보안 %d", c.name, len(usage.Items), code)
		}
	}
}
