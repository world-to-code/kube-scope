package authz

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/api"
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

const (
	dev   = "11111111-1111-4111-8111-111111111111"
	admin = "22222222-2222-4222-8222-222222222222"
	none  = "33333333-3333-4333-8333-333333333333"
	sa    = "system:serviceaccount:kubescope-users:u-"
)

// cluster 는 가짜 API 서버다: admin 은 전부, dev 는 a 의 Pod 만 볼 수 있다.
type cluster struct {
	mu    sync.Mutex
	asked []Question
	err   error
}

func (c *cluster) review(_ context.Context, q Question) (bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.asked = append(c.asked, q)
	return q.User == sa+admin || q.User == sa+dev && q.Group == "" && q.Resource == "pods" && q.Namespace == "a", c.err
}

func TestScope(t *testing.T) {
	c, ctx := &cluster{}, context.Background()
	a := New(c.review, source{}, "default", "kubescope-users")
	now := time.Now()
	a.now = func() time.Time { return now }
	must := func(id string) *store.Scope {
		t.Helper()
		s, err := a.Scope(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}

	d := must(dev)
	for _, q := range c.asked {
		if q.User != sa+dev || !slices.Equal(q.Groups, []string{"system:serviceaccounts", "system:serviceaccounts:kubescope-users", "system:authenticated"}) {
			t.Fatalf("다른 신원으로 물었다: %+v", q)
		}
		if q.Resource == "secrets" {
			t.Fatal("읽지 않는 종류를 물었다")
		}
		if q.Namespace != "" && (q.Resource == "nodes" || q.Resource == "widgets") {
			t.Fatalf("네임스페이스마다 물을 필요가 없다: %+v", q)
		}
	}
	ad, no := must(admin), must(none)
	if d.Key() == ad.Key() || d.Key() == no.Key() || ad.Key() == no.Key() {
		t.Fatal("권한이 다른데 범위가 같다")
	}
	if d.SeesAll(store.View, "Pod") || !ad.SeesAll(store.View, "Pod", "Node") || no.SeesAll(store.View, "Pod") {
		t.Fatal("볼 수 있는 종류가 다르다")
	}

	// 1분 안에는 다시 묻지 않고, 1분이 지나면 다시 묻는다.
	n := len(c.asked)
	must(dev)
	if len(c.asked) != n {
		t.Fatal("기억한 범위를 쓰지 않았다")
	}
	now = now.Add(ttl)
	c.err = errors.New("api")
	if s, err := a.Scope(ctx, dev); err == nil || s != nil {
		t.Fatal("권한을 확인하지 못했는데 예전 범위를 썼다")
	}
	c.err = nil
	must(dev)

	n = len(c.asked)
	for _, id := range []string{"", "system:admin", dev + ":x"} {
		if s, err := a.Scope(ctx, id); err == nil || s != nil || len(c.asked) != n {
			t.Fatalf("사용자 ID 가 아닌 %q 로 물었다", id)
		}
	}
	if _, err := New(c.review, source{err: errors.New("db")}, "default", "kubescope-users").Scope(ctx, dev); err == nil {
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
