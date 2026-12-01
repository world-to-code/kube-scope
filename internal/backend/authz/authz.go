// Package authz 는 로그인한 사용자가 무엇을 볼 수 있는지 API 서버에 묻는다 (SubjectAccessReview).
// KubeScope 권한에 더해 쿠버네티스 RBAC 도 따르게 할 때만 쓴다 (AUTHZ_KUBERNETES=true). 둘 다 허용해야 보인다.
package authz

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	authv1 "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	// prefix 는 로그인한 사용자와 그룹에 붙인다. IdP 에 system:masters 같은 그룹이 있어도 쿠버네티스의 그룹이 되지 않는다.
	prefix = "oidc:"
	// 자체 로그인 사용자는 KubeScope 사용자 ID 로 묻는다.
	localPrefix = "kubescope:"

	ttl         = time.Minute // 권한을 거두면 늦어도 이만큼 뒤에 적용된다
	timeout     = 14 * time.Second
	parallelism = 16
)

// Question 은 "이 사용자가 이것을 list 할 수 있나" 다. Namespace 가 비면 클러스터 전체다.
type Question struct {
	User                       string
	Groups                     []string
	Group, Resource, Namespace string
}

// Review 는 질문 하나에 답한다.
type Review func(ctx context.Context, q Question) (bool, error)

// Source 는 무엇에 대해 물어볼지 알려 준다.
type Source interface {
	NamespaceNames(ctx context.Context, cluster string) ([]string, error)
	CatalogKinds(ctx context.Context, cluster string) ([]store.CatalogKind, error)
}

// InCluster 는 Pod 의 ServiceAccount 로 API 서버에 묻는다 (subjectaccessreviews create 권한이 필요하다).
func InCluster() (Review, error) {
	cfg, err := rest.InClusterConfig()
	if err != nil {
		return nil, fmt.Errorf("권한 확인용 API 서버 설정: %w", err)
	}
	cfg.QPS, cfg.Burst, cfg.Timeout = 200, 400, 10*time.Second
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		return nil, fmt.Errorf("권한 확인용 클라이언트: %w", err)
	}
	return func(ctx context.Context, q Question) (bool, error) {
		out, err := cs.AuthorizationV1().SubjectAccessReviews().Create(ctx, &authv1.SubjectAccessReview{Spec: authv1.SubjectAccessReviewSpec{
			User: q.User, Groups: q.Groups,
			ResourceAttributes: &authv1.ResourceAttributes{Verb: "list", Group: q.Group, Resource: q.Resource, Namespace: q.Namespace},
		}}, metav1.CreateOptions{})
		if err != nil {
			return false, err
		}
		return out.Status.Allowed && !out.Status.Denied, nil
	}, nil
}

// Authorizer 는 사용자마다 범위를 계산해 잠깐 기억한다.
type Authorizer struct {
	review  Review
	source  Source
	cluster string
	now     func() time.Time

	mu    sync.Mutex
	users map[string]*entry
}

type entry struct {
	mu      sync.Mutex // 같은 사용자의 요청이 겹쳐도 한 번만 묻는다
	scope   *store.Scope
	expires time.Time
	used    time.Time // Authorizer.mu 로 지킨다
}

// New 는 Authorizer 를 만든다.
func New(review Review, source Source, cluster string) *Authorizer {
	return &Authorizer{review: review, source: source, cluster: cluster, now: time.Now, users: map[string]*entry{}}
}

// Scope 는 요청한 사용자의 범위다. 로그인한 사용자가 없거나 하나라도 답을 못 받으면 오류다.
func (a *Authorizer) Scope(ctx context.Context) (*store.Scope, error) {
	u, ok := auth.UserFrom(ctx)
	if !ok || u.Subject == "" {
		return nil, errors.New("로그인한 사용자가 없다")
	}
	groups := []string{"system:authenticated"}
	for _, g := range u.Groups {
		groups = append(groups, prefix+g)
	}
	slices.Sort(groups)
	// 길이를 함께 적어, 다른 조합이 같은 키가 되지 않게 한다.
	var key strings.Builder
	for _, v := range append([]string{u.Issuer, u.Subject}, groups...) {
		fmt.Fprintf(&key, "%d:%s", len(v), v)
	}
	e := a.entry(key.String())
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.scope != nil && a.now().Before(e.expires) {
		return e.scope, nil
	}
	e.scope = nil // 새로 확인하지 못하면 예전 범위를 쓰지 않는다
	// 먼저 물은 사람이 창을 닫아도, 기다리는 다른 요청이 결과를 쓸 수 있게 끝까지 묻는다.
	rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), timeout)
	defer cancel()
	started := a.now()
	// 이름은 바뀌거나 다른 사람이 다시 쓸 수 있으므로, 바뀌지 않는 subject 로 묻는다.
	name := prefix + u.Subject
	if u.Issuer == store.LocalIssuer {
		name = localPrefix + u.Subject // OIDC 사용자와 겹치지 않게 한다
	}
	scope, err := a.resolve(rctx, name, groups)
	if err != nil {
		return nil, err
	}
	e.scope, e.expires = scope, started.Add(ttl)
	return scope, nil
}

func (a *Authorizer) entry(key string) *entry {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.now()
	for k, e := range a.users {
		if now.Sub(e.used) > 10*ttl {
			delete(a.users, k)
		}
	}
	e := a.users[key]
	if e == nil {
		e = &entry{}
		a.users[key] = e
	}
	e.used = now
	return e
}

func (a *Authorizer) resolve(ctx context.Context, user string, groups []string) (*store.Scope, error) {
	namespaces, err := a.source.NamespaceNames(ctx, a.cluster)
	if err != nil {
		return nil, err
	}
	catalog, err := a.source.CatalogKinds(ctx, a.cluster)
	if err != nil {
		return nil, err
	}
	// 자세히 수집하는 종류와 Event 는 네임스페이스마다 묻는다. 나머지는 수가 많아 클러스터 전체 권한만 묻는다 (더 좁게만 틀린다).
	type target struct {
		grant store.Grant
		each  bool
	}
	targets := []target{{store.Grant{Resource: "events"}, true}, {store.Grant{Group: "metrics.k8s.io", Resource: "pods"}, true}}
	seen := map[[2]string]bool{{"", "events"}: true, {"metrics.k8s.io", "pods"}: true}
	for kind, r := range store.KindResources {
		targets = append(targets, target{store.Grant{Group: r.Group, Resource: r.Name, Kind: kind}, !r.Cluster})
		seen[[2]string{r.Group, r.Name}] = true
	}
	for _, k := range catalog {
		if k.Access == "allowed" && !seen[[2]string{k.Group, k.Resource}] {
			targets = append(targets, target{store.Grant{Group: k.Group, Resource: k.Resource}, false})
		}
	}

	ask := func(i int, ns string) (bool, error) {
		g := targets[i].grant
		return a.review(ctx, Question{User: user, Groups: groups, Group: g.Group, Resource: g.Resource, Namespace: ns})
	}
	all := make([]bool, len(targets))
	if err := parallel(len(targets), func(i int) (err error) {
		all[i], err = ask(i, "")
		return err
	}); err != nil {
		return nil, fmt.Errorf("권한 확인: %w", err)
	}
	type pair struct {
		target int
		ns     string
	}
	var pairs []pair
	for i := range targets {
		targets[i].grant.All = all[i]
		if !all[i] && targets[i].each {
			for _, ns := range namespaces {
				pairs = append(pairs, pair{i, ns})
			}
		}
	}
	allowed := make([]bool, len(pairs))
	if err := parallel(len(pairs), func(i int) (err error) {
		allowed[i], err = ask(pairs[i].target, pairs[i].ns)
		return err
	}); err != nil {
		return nil, fmt.Errorf("권한 확인: %w", err)
	}
	for i, p := range pairs {
		if allowed[i] {
			g := &targets[p.target].grant
			g.Namespaces = append(g.Namespaces, p.ns)
		}
	}
	grants := make([]store.Grant, len(targets))
	for i, t := range targets {
		grants[i] = t.grant
	}
	return store.NewScope(grants)
}

// parallel 은 f(0..n-1) 을 나눠 실행하고 첫 오류를 돌려준다. 오류가 나면 남은 것은 시작하지 않는다.
func parallel(n int, f func(int) error) error {
	var (
		wg    sync.WaitGroup
		mu    sync.Mutex
		next  int
		first error
	)
	for range min(n, parallelism) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				mu.Lock()
				i := next
				next++
				stop := first != nil || i >= n
				mu.Unlock()
				if stop {
					return
				}
				if err := f(i); err != nil {
					mu.Lock()
					if first == nil {
						first = err
					}
					mu.Unlock()
				}
			}
		}()
	}
	wg.Wait()
	return first
}
