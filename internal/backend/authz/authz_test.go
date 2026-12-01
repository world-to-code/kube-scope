package authz

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/api"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type source struct{ err error }

func (s source) NamespaceNames(context.Context, string) ([]string, error) {
	return []string{"a", "b"}, s.err
}
func (s source) CatalogKinds(context.Context, string) ([]store.CatalogKind, error) {
	return []store.CatalogKind{{Resource: "pods", Access: "allowed"}, {Group: "x.io", Resource: "widgets", Access: "allowed"},
		{Resource: "secrets", Access: "excluded"}}, nil
}

type sessions struct{ v store.Session }

func (s sessions) CreateSession(context.Context, []byte, store.Session) error  { return nil }
func (sessions) AuditLogin(context.Context, store.Session, string, bool) error { return nil }
func (s sessions) DeleteSession(context.Context, []byte) error                 { return nil }
func (s sessions) GetSession(context.Context, []byte, time.Time) (store.Session, error) {
	return s.v, nil
}

// as 는 실제 로그인 확인(auth.Protect)을 거친 요청의 context 를 만든다.
func as(t *testing.T, subject string, groups ...string) context.Context {
	t.Helper()
	groups = append(groups, "ops")
	a := auth.New(auth.Config{Issuer: "https://idp", AllowedGroup: "ops"},
		sessions{store.Session{Issuer: "https://idp", Subject: subject, Username: "name-" + subject, Groups: groups}}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	var ctx context.Context
	r := httptest.NewRequest("GET", "/api/v1/resources", nil)
	r.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "x"})
	a.Protect(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { ctx = r.Context() })).ServeHTTP(httptest.NewRecorder(), r)
	if ctx == nil {
		t.Fatal("로그인 확인을 통과하지 못했다")
	}
	return ctx
}

// cluster 는 가짜 API 서버다: 관리자 그룹은 전부, dev 그룹은 a 의 Pod 만 볼 수 있다.
type cluster struct {
	mu    sync.Mutex
	asked []Question
	err   error
}

func (c *cluster) review(_ context.Context, q Question) (bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.asked = append(c.asked, q)
	return slices.Contains(q.Groups, "system:masters") || slices.Contains(q.Groups, "oidc:admins") ||
		slices.Contains(q.Groups, "oidc:dev") && q.Group == "" && q.Resource == "pods" && q.Namespace == "a", c.err
}

func TestScope(t *testing.T) {
	c := &cluster{}
	a := New(c.review, source{}, "default")
	now := time.Now()
	a.now = func() time.Time { return now }
	must := func(ctx context.Context) *store.Scope {
		t.Helper()
		s, err := a.Scope(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}

	dev := must(as(t, "u1", "dev"))
	for _, q := range c.asked {
		if q.User != "oidc:u1" || !slices.Equal(q.Groups, []string{"oidc:dev", "oidc:ops", "system:authenticated"}) {
			t.Fatalf("다른 사용자로 물었다: %+v", q)
		}
		if q.Resource == "secrets" {
			t.Fatal("읽지 않는 종류를 물었다")
		}
		if q.Namespace != "" && (q.Resource == "nodes" || q.Resource == "widgets") {
			t.Fatalf("네임스페이스마다 물을 필요가 없다: %+v", q)
		}
	}
	admin := must(as(t, "u2", "admins"))
	none := must(as(t, "u3"))
	if dev.Key() == admin.Key() || dev.Key() == none.Key() || admin.Key() == none.Key() {
		t.Fatal("권한이 다른데 범위가 같다")
	}
	if dev.SeesAll(store.View, "Pod") || !admin.SeesAll(store.View, "Pod", "Node") || none.SeesAll(store.View, "Pod") {
		t.Fatal("볼 수 있는 종류가 다르다")
	}
	if must(as(t, "u4", "system:masters")).Key() != none.Key() {
		t.Fatal("IdP 의 system:masters 그룹이 쿠버네티스 관리자가 됐다")
	}

	// 1분 안에는 다시 묻지 않고, 그룹이 바뀌거나 1분이 지나면 다시 묻는다.
	n := len(c.asked)
	must(as(t, "u1", "dev"))
	if len(c.asked) != n {
		t.Fatal("기억한 범위를 쓰지 않았다")
	}
	if must(as(t, "u1")).Key() != none.Key() {
		t.Fatal("그룹이 바뀌었는데 예전 범위를 썼다")
	}
	now = now.Add(ttl)
	c.err = errors.New("api")
	if s, err := a.Scope(as(t, "u1", "dev")); err == nil || s != nil {
		t.Fatal("권한을 확인하지 못했는데 예전 범위를 썼다")
	}
	c.err = nil
	must(as(t, "u1", "dev"))

	if _, err := a.Scope(context.Background()); err == nil {
		t.Fatal("로그인하지 않았는데 범위를 줬다")
	}
	if _, err := New(c.review, source{err: errors.New("db")}, "default").Scope(as(t, "u1", "dev")); err == nil {
		t.Fatal("네임스페이스를 모르는데 범위를 줬다")
	}
}

// 새 종류를 수집하면 여기에도 넣어야 한다. 빠지면 로그인한 사용자에게 보이지 않는다.
func TestEveryKindHasResource(t *testing.T) {
	for _, k := range append(slices.Clone(api.Kinds), store.SecurityKinds...) {
		if store.KindResources[k].Name == "" {
			t.Errorf("%s 의 API 이름이 없다", k)
		}
	}
}

func TestParallel(t *testing.T) {
	var mu sync.Mutex
	got := make([]int, 100)
	if err := parallel(len(got), func(i int) error { mu.Lock(); got[i]++; mu.Unlock(); return nil }); err != nil {
		t.Fatal(err)
	}
	for i, n := range got {
		if n != 1 {
			t.Fatalf("%d 번을 %d 번 실행했다", i, n)
		}
	}
	if parallel(50, func(i int) error {
		if i == 7 {
			return errors.New("x")
		}
		return nil
	}) == nil || parallel(0, nil) != nil {
		t.Fatal("오류를 잘못 다뤘다")
	}
}
