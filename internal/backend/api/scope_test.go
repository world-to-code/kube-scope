package api

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/prom"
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
	scoped := []string{"CatalogChanges", "CatalogKinds", "CatalogObjects", "Changes", "ConfigChanges", "Creations", "Events", "History", "Observations", "PolicyObservations", "RolloutObservations", "Owners", "PodUsage", "ProblemObservations", "ProblemSince", "Subtree",
		"Quarantines", "Allowed", "ResourceAt", "StateAt", "Timeline", "UsagePods", "Warnings", "WarningsByNamespace"}
	// Range: 저장된 기간만 준다. TerminalCommands: 부르는 쪽이 먼저 그 파드의 Allowed(Logs) 를 확인한다.
	// ChangeActors: 장애 근거가 범위로 거른 Subtree 의 UID 와 그때 상태의 ConfigMap 이름으로만 묻는다.
	// K8sAuditFor: 같은 방법으로, 범위로 거른 Subtree 와 ConfigMap 의 네임스페이스·이름으로만 묻는다.
	// K8sAuditLastUse: 부르는 쪽이 먼저 RBAC 을 모두 보는지(최고 관리자) 확인하고, 마지막 때만 준다.
	unscoped := []string{"Range", "TerminalCommands", "ChangeActors", "K8sAuditFor", "K8sAuditLastUse"}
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
	s.SetNodeUsage("default", []flusher.NodeUsage{{Node: "n1", At: t0.Add(-time.Second)}})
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

// 다른 클러스터는 등록돼 있고, 모든 클러스터를 볼 수 있는 사람(로그인을 쓰지 않거나 최고 관리자)만 고른다.
func TestPickCluster(t *testing.T) {
	f := &fakeReader{rows: sample().Rows}
	s, h := newTestServer(f)
	if code := get(t, h, "/api/v1/meta?cluster=east", nil); code != 404 {
		t.Fatalf("등록 기능이 없는데 %d", code)
	}
	s.WithClusters(func(context.Context) ([]string, error) { return []string{"east"}, nil })
	var meta map[string]any
	if code := get(t, h, "/api/v1/meta?cluster=east", &meta); code != 200 || meta["clusterId"] != "east" {
		t.Fatalf("%d %v", code, meta)
	}
	if code := get(t, h, "/api/v1/meta?cluster=west", nil); code != 404 {
		t.Errorf("모르는 클러스터 %d", code)
	}
	if code := get(t, h, "/api/v1/meta", &meta); code != 200 || meta["clusterId"] != "default" {
		t.Errorf("기본은 자기 클러스터 %v", meta)
	}
	// 최고 관리자가 아닌 범위: 다른 클러스터는 없다.
	who := func(user string) *store.Scope {
		sc, err := store.NewAccessScope(access.NewState(time.Now(), []access.Unit{{ID: "t"}},
			[]access.User{{ID: "u", Unit: "t"}, {ID: "root", Unit: "t", Root: true}}, nil, nil,
			[]access.Grant{{ID: "1", User: "u", Permission: access.ResourceHistory, Scope: access.Scope{Namespace: access.Any, Group: access.Any, Resource: access.Any, Name: access.Any}}}), user)
		if err != nil {
			t.Fatal(err)
		}
		return sc
	}
	s.Authz = &fixedScope{scope: who("root")}
	if code := get(t, h, "/api/v1/meta?cluster=east", nil); code != 200 {
		t.Errorf("최고 관리자 %d", code)
	}
	s.Authz = &fixedScope{scope: who("u")}
	if code := get(t, h, "/api/v1/meta?cluster=east", nil); code != 404 {
		t.Errorf("최고 관리자가 아닌데 %d", code)
	}
	if code := get(t, h, "/api/v1/meta?cluster=default", nil); code != 200 {
		t.Errorf("자기 클러스터는 된다 %d", code)
	}
}

// 연결한 Prometheus 는 자기 클러스터의 것이다. 다른 클러스터를 고르면 노드 추이가 없고 live 기능을 숨긴다.
func TestOtherClusterHasNoPrometheus(t *testing.T) {
	f := &fakeReader{rows: sample().Rows}
	s, h := newTestServer(f)
	p, _ := prom.New("http://127.0.0.1:1")
	s.WithPrometheus(p, time.Hour).WithClusters(func(context.Context) ([]string, error) { return []string{"east"}, nil })
	var meta map[string]any
	if get(t, h, "/api/v1/meta", &meta); meta["nodeHistory"] != true || meta["local"] != true {
		t.Errorf("자기 클러스터 %v", meta)
	}
	if get(t, h, "/api/v1/meta?cluster=east", &meta); meta["nodeHistory"] != false || meta["local"] != false {
		t.Errorf("다른 클러스터 %v", meta)
	}
	if code := get(t, h, "/api/v1/usage/nodes/history?cluster=east", nil); code != 404 {
		t.Errorf("다른 클러스터의 노드 추이 %d", code)
	}
	s.SetNodeUsage("east", []flusher.NodeUsage{{Node: "e1", At: s.now()}})
	s.SetNodeUsage("default", []flusher.NodeUsage{{Node: "d1", At: s.now()}})
	var nodes struct{ Items []NodeUsage }
	if get(t, h, "/api/v1/usage/nodes?cluster=east", &nodes); len(nodes.Items) != 1 || nodes.Items[0].Node != "e1" {
		t.Errorf("클러스터마다의 노드 사용량 %+v", nodes)
	}
}
