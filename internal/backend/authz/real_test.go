package authz

import (
	"context"
	"os"
	"slices"
	"testing"
	"time"

	authnv1 "k8s.io/api/authentication/v1"
	authv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"

	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type realSource struct{}

func (realSource) NamespaceNames(context.Context, string) ([]string, error) {
	return []string{"demo", "bank"}, nil
}
func (realSource) CatalogKinds(context.Context, string) ([]store.CatalogKind, error) {
	return []store.CatalogKind{{Group: "x.io", Resource: "widgets", Access: "allowed"}, {Resource: "secrets", Access: "excluded"}}, nil
}

// 실제 API 서버의 SubjectAccessReview 답이 기대와 같은지 본다. 임시 API 서버에서만 돌린다
// (docs/kubescope-rbac-test/8-authz-sar.sh). 운영 클러스터의 설정을 주지 않는다.
func TestRealAPIServer(t *testing.T) {
	path := os.Getenv("KUBESCOPE_TEST_KUBECONFIG")
	if path == "" {
		t.Skip("KUBESCOPE_TEST_KUBECONFIG 없음")
	}
	ctx := context.Background()
	adminCfg, err := clientcmd.BuildConfigFromFlags("", path)
	if err != nil {
		t.Fatal(err)
	}
	kc := kubernetes.NewForConfigOrDie(adminCfg)
	if v, err := kc.Discovery().ServerVersion(); err != nil || v.Platform == "" {
		t.Fatal(err)
	} else if _, err := kc.CoreV1().Namespaces().Get(ctx, "kubescope-authz-test", metav1.GetOptions{}); err != nil {
		t.Fatal("임시 API 서버가 아니다 (표시용 네임스페이스 kubescope-authz-test 가 없다)")
	}
	const ids = "kubescope-users"
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, ns := range []string{"kubescope", ids, "demo", "bank"} {
		_, err := kc.CoreV1().Namespaces().Create(ctx, &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: ns}}, metav1.CreateOptions{})
		must(err)
	}
	// 백엔드는 묻는 권한 하나만 가진다.
	_, err = kc.CoreV1().ServiceAccounts("kubescope").Create(ctx, &corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: "backend"}}, metav1.CreateOptions{})
	must(err)
	_, err = kc.RbacV1().ClusterRoles().Create(ctx, &rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "kubescope-authz"},
		Rules: []rbacv1.PolicyRule{{APIGroups: []string{"authorization.k8s.io"}, Resources: []string{"subjectaccessreviews"}, Verbs: []string{"create"}}}}, metav1.CreateOptions{})
	must(err)
	crb := func(name, role string, subjects ...rbacv1.Subject) {
		t.Helper()
		_, err := kc.RbacV1().ClusterRoleBindings().Create(ctx, &rbacv1.ClusterRoleBinding{ObjectMeta: metav1.ObjectMeta{Name: name},
			RoleRef: rbacv1.RoleRef{APIGroup: rbacv1.GroupName, Kind: "ClusterRole", Name: role}, Subjects: subjects}, metav1.CreateOptions{})
		must(err)
	}
	rb := func(ns, name, role string, subjects ...rbacv1.Subject) {
		t.Helper()
		_, err := kc.RbacV1().RoleBindings(ns).Create(ctx, &rbacv1.RoleBinding{ObjectMeta: metav1.ObjectMeta{Name: name},
			RoleRef: rbacv1.RoleRef{APIGroup: rbacv1.GroupName, Kind: "ClusterRole", Name: role}, Subjects: subjects}, metav1.CreateOptions{})
		must(err)
	}
	crb("kubescope-authz", "kubescope-authz", rbacv1.Subject{Kind: "ServiceAccount", Namespace: "kubescope", Name: "backend"})
	// 사용자 신원은 객체 없이 이름으로만 쓴다 (live 와 같다).
	user := func(id string) rbacv1.Subject {
		return rbacv1.Subject{Kind: "ServiceAccount", Namespace: ids, Name: "u-" + id}
	}
	rb("demo", "dev-view", "view", user(dev))
	crb("admin-view", "view", user(admin))
	expiry := int64(600)
	tok, err := kc.CoreV1().ServiceAccounts("kubescope").CreateToken(ctx, "backend", &authnv1.TokenRequest{Spec: authnv1.TokenRequestSpec{ExpirationSeconds: &expiry}}, metav1.CreateOptions{})
	must(err)
	cfg := rest.AnonymousClientConfig(adminCfg)
	cfg.BearerToken = tok.Status.Token
	review, err := FromConfig(cfg)
	must(err)

	// 백엔드의 신원은 묻는 것 말고는 아무것도 못 한다.
	self := kubernetes.NewForConfigOrDie(cfg)
	for _, ra := range []authv1.ResourceAttributes{{Verb: "list", Resource: "pods"}, {Verb: "get", Resource: "secrets", Namespace: "demo"},
		{Verb: "impersonate", Resource: "serviceaccounts"}, {Verb: "create", Resource: "serviceaccounts/token", Namespace: ids}, {Verb: "create", Group: "authorization.k8s.io", Resource: "selfsubjectrulesreviews"}} {
		ra := ra
		out, err := self.AuthorizationV1().SelfSubjectAccessReviews().Create(ctx, &authv1.SelfSubjectAccessReview{Spec: authv1.SelfSubjectAccessReviewSpec{ResourceAttributes: &ra}}, metav1.CreateOptions{})
		must(err)
		if out.Status.Allowed != (ra.Resource == "selfsubjectrulesreviews") { // 누구나 할 수 있는 것은 그대로다
			t.Errorf("백엔드가 %+v: %v", ra, out.Status.Allowed)
		}
	}

	a := New(review, realSource{}, "default", ids)
	now := time.Now()
	a.now = func() time.Time { return now }
	scope := func(id string) map[string]store.Grant {
		t.Helper()
		name, err := kubeid.Username(ids, id)
		must(err)
		grants, err := a.grants(ctx, name, kubeid.Groups(ids))
		must(err)
		out := map[string]store.Grant{}
		for _, g := range grants {
			out[g.Group+"/"+g.Resource] = g
		}
		return out
	}
	check := func(who string, g map[string]store.Grant, res string, all bool, ns ...string) {
		t.Helper()
		got := g[res]
		if got.All != all || !slices.Equal(got.Namespaces, ns) {
			t.Errorf("%s 의 %s: 전체 %v, 네임스페이스 %v (기대 %v %v)", who, res, got.All, got.Namespaces, all, ns)
		}
	}
	d := scope(dev)
	check("dev", d, "/pods", false, "demo")
	check("dev", d, "/events", false, "demo")
	check("dev", d, "apps/deployments", false, "demo")
	check("dev", d, "/secrets", false) // view 는 Secret 을 주지 않는다
	check("dev", d, "/nodes", false)
	check("dev", d, "x.io/widgets", false)
	ad := scope(admin)
	check("admin", ad, "/pods", true)
	check("admin", ad, "/configmaps", true)
	check("admin", ad, "/secrets", false)
	check("admin", ad, "/nodes", false) // view 는 클러스터 범위 리소스를 주지 않는다
	n := scope(none)
	for res, g := range n {
		if g.All || len(g.Namespaces) > 0 {
			t.Errorf("권한 없는 사용자가 %s: %+v", res, g)
		}
	}

	// 신원의 그룹에 준 권한은 모든 KubeScope 사용자에게 간다.
	rb("bank", "all-users", "view", rbacv1.Subject{Kind: "Group", Name: kubeid.Groups(ids)[1]})
	// 거둔 권한은 캐시(1분)가 끝난 뒤 사라진다. 범위는 Scope 로 받는다.
	sees := func(ns string) bool {
		t.Helper()
		s, err := a.Scope(ctx, dev)
		must(err)
		return s.Sees(store.View, "Pod", ns, "web")
	}
	if !sees("demo") {
		t.Fatal("dev 가 demo 의 Pod 를 보지 못한다")
	}
	must(kc.RbacV1().RoleBindings("demo").Delete(ctx, "dev-view", metav1.DeleteOptions{}))
	if !sees("demo") {
		t.Error("캐시가 끝나기 전에 바뀌었다")
	}
	deadline := time.Now().Add(20 * time.Second)
	for {
		now = now.Add(ttl + time.Second)
		if !sees("demo") && sees("bank") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("거둔 권한이 남았거나 그룹 권한이 오지 않았다")
		}
		time.Sleep(500 * time.Millisecond)
	}
	check("none(그룹)", scope(none), "/pods", false, "bank")

	// 묻는 권한을 거두면 범위를 만들지 못하고, 예전 범위를 쓰지 않는다.
	must(kc.RbacV1().ClusterRoleBindings().Delete(ctx, "kubescope-authz", metav1.DeleteOptions{}))
	deadline = time.Now().Add(20 * time.Second)
	for {
		now = now.Add(ttl + time.Second)
		if _, err := a.Scope(ctx, admin); err != nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("묻는 권한이 없는데 범위를 만들었다")
		}
		time.Sleep(500 * time.Millisecond)
	}
}
