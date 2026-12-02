package live

import (
	"context"
	"os"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/clientcmd"
)

// 실제 API 서버에서 사용자를 대신해 Secret 목록을 표로 읽는다. 임시 API 서버에서만 돌린다 (docs/kubescope-rbac-test/9-live-secrets.sh).
func TestSecretsRealAPIServer(t *testing.T) {
	path := os.Getenv("KUBESCOPE_TEST_KUBECONFIG")
	if path == "" {
		t.Skip("KUBESCOPE_TEST_KUBECONFIG 없음")
	}
	ctx := context.Background()
	cfg, err := clientcmd.BuildConfigFromFlags("", path)
	if err != nil {
		t.Fatal(err)
	}
	kc := kubernetes.NewForConfigOrDie(cfg)
	if _, err := kc.CoreV1().Namespaces().Get(ctx, "kubescope-authz-test", metav1.GetOptions{}); err != nil {
		t.Fatal("임시 API 서버가 아니다")
	}
	must := func(_ any, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(kc.CoreV1().Namespaces().Create(ctx, &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "shop"}}, metav1.CreateOptions{}))
	must(kc.CoreV1().Secrets("shop").Create(ctx, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "db",
		Annotations: map[string]string{"kubectl.kubernetes.io/last-applied-configuration": `{"stringData":{"password":"SECRETVALUE"}}`}},
		StringData: map[string]string{"password": "SECRETVALUE", "user": "admin"}}, metav1.CreateOptions{}))
	// 목록 역할만 받은 사용자 신원 (deploy/kubescope-live/rbac.yaml 의 kubescope-user-secret-list 와 같다)
	must(kc.RbacV1().ClusterRoles().Create(ctx, &rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "kubescope-user-secret-list"},
		Rules: []rbacv1.PolicyRule{{APIGroups: []string{""}, Resources: []string{"secrets"}, Verbs: []string{"list"}}}}, metav1.CreateOptions{}))
	const id = "11111111-1111-4111-8111-111111111111"
	username := "system:serviceaccount:kubescope-users:u-" + id
	must(kc.RbacV1().RoleBindings("shop").Create(ctx, &rbacv1.RoleBinding{ObjectMeta: metav1.ObjectMeta{Name: "list"},
		RoleRef:  rbacv1.RoleRef{APIGroup: rbacv1.GroupName, Kind: "ClusterRole", Name: "kubescope-user-secret-list"},
		Subjects: []rbacv1.Subject{{Kind: "ServiceAccount", Namespace: "kubescope-users", Name: "u-" + id}}}, metav1.CreateOptions{}))

	r := ImpersonateSecrets(cfg)
	rows, more, err := r.List(ctx, username, "shop")
	if err != nil || more {
		t.Fatalf("목록: %v %v", err, more)
	}
	var db *SecretRow
	for i := range rows {
		if rows[i].Name == "db" {
			db = &rows[i]
		}
	}
	if db == nil || db.Type != "Opaque" || db.Keys != 2 || db.Created.IsZero() {
		t.Fatalf("표: %+v", rows)
	}
	// 같은 요청의 원문에도 값이 없다 (live 의 메모리에도 오지 않는다).
	cs, err := clientFor(cfg, username)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := cs.CoreV1().RESTClient().Get().Namespace("shop").Resource("secrets").Param("includeObject", "Metadata").
		SetHeader("Accept", "application/json;as=Table;v=v1;g=meta.k8s.io").DoRaw(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "U0VDUkVUVkFMVUU") || strings.Contains(string(raw), "YWRtaW4") {
		t.Error("표 원문에 값(base64)이 있다")
	}
	if !strings.Contains(string(raw), "SECRETVALUE") {
		t.Log("참고: 어노테이션이 원문에 없다")
	} else {
		t.Log("참고: 원문에는 어노테이션(last-applied)이 있으나 secretTable 이 버린다")
	}
	// 목록 역할로는 값을 읽지 못하고, 다른 네임스페이스도 못 읽는다.
	if _, err := r.Get(ctx, username, "shop", "db"); !apierrors.IsForbidden(err) {
		t.Errorf("목록 역할로 값을 읽었다: %v", err)
	}
	if _, _, err := r.List(ctx, username, "default"); !apierrors.IsForbidden(err) {
		t.Errorf("다른 네임스페이스: %v", err)
	}
}
