package live

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestCreateResource(t *testing.T) {
	give := func(sc access.Scope) []access.Grant {
		g := grant(access.ResourceCreate, sc)
		g.Expires = time.Now().Add(time.Hour)
		return []access.Grant{g}
	}
	allowed := give(access.Scope{Namespace: "shop", Group: "apps", Resource: "deployments", Name: "web-*"})
	gr := schema.GroupResource{Group: "apps", Resource: "deployments"}
	deny := func(text string) error { return apierrors.NewForbidden(gr, "web-1", errors.New(text+" SECRET")) }
	const object = `{"apiVersion":"apps/v1","kind":"Deployment","metadata":{"name":"web-1","namespace":"shop","labels":{"app":"web"}},"spec":{"replicas":1,"env":"SECRET"}}`
	with := func(old, repl string) string {
		if strings.Count(object, old) != 1 {
			t.Fatalf("바꿀 글이 하나가 아니다: %s", old)
		}
		return strings.Replace(object, old, repl, 1)
	}
	both := []string{"dry", "run"}
	root := func(f *fakeStore) { f.root = true }
	cases := []struct {
		name   string
		edit   func(f *fakeStore)
		grants []access.Grant
		object string
		extra  string
		dry    error
		run    error
		status int
		calls  []string
		audits []string
		says   string
	}{
		{name: "만들기", grants: allowed, status: 200, calls: both, audits: []string{"started|", "done|"}, says: `"applied":true`},
		{name: "미리보기", grants: allowed, extra: `"preview":true,`, status: 200, calls: []string{"dry"}, says: `"applied":false`},
		{name: "최고 관리자는 받지 않아도 된다", edit: root, status: 200, calls: both, audits: []string{"started|", "done|"}},
		{name: "최고 관리자도 RBAC 을 따른다", edit: root, dry: deny("x"), status: 403, calls: []string{"dry"}, audits: []string{"denied|kubernetes_forbidden"}},
		{name: "권한이 없다", status: 403, audits: []string{"denied|forbidden"}},
		{name: "이름이 범위 밖이다", grants: allowed, object: with("web-1", "api"), status: 403, audits: []string{"denied|forbidden"}},
		{name: "네임스페이스가 범위 밖이다", grants: allowed, object: with(`"shop"`, `"bank"`), status: 403, audits: []string{"denied|forbidden"}},
		{name: "종류가 범위 밖이다", grants: allowed, object: with(`"Deployment"`, `"StatefulSet"`), status: 403, audits: []string{"denied|forbidden"}},
		{name: "정책이 막는다", grants: allowed, dry: deny("ValidatingAdmissionPolicy"), status: 403, calls: []string{"dry"}, audits: []string{"denied|policy_denied"}, says: "ServiceAccount"},
		{name: "Pod 보안 기준", grants: allowed, dry: deny("violates PodSecurity"), status: 403, calls: []string{"dry"}, audits: []string{"denied|policy_denied"}, says: "PodSecurity"},
		{name: "할당량", grants: allowed, dry: deny("exceeded quota"), status: 403, calls: []string{"dry"}, says: "ResourceQuota"},
		{name: "이미 있다", grants: allowed, dry: apierrors.NewAlreadyExists(gr, "web-1"), status: 409, calls: []string{"dry"}, says: "이미 있습니다"},
		{name: "그 사이에 생겼다", grants: allowed, run: apierrors.NewAlreadyExists(gr, "web-1"), status: 409, calls: both, audits: []string{"started|", "failed|exists"}},
		{name: "네임스페이스가 없다", grants: allowed, dry: apierrors.NewNotFound(schema.GroupResource{Resource: "namespaces"}, "shop"), status: 404, calls: []string{"dry"}, says: "네임스페이스"},
		{name: "답을 받지 못했다", grants: allowed, run: context.DeadlineExceeded, status: 502, calls: both, audits: []string{"started|", "unknown|unknown_result"}},
		{name: "시도를 남기지 못하면 만들지 않는다", grants: allowed, edit: func(f *fakeStore) { f.auditFail = "started" }, status: 500, calls: []string{"dry"}, audits: []string{"started|"}},
		{name: "가린 값", grants: allowed, object: with("SECRET", Masked), status: 400, says: "실제 값"},
		{name: "apiVersion 이 다르다", grants: allowed, object: with("apps/v1", "v1"), status: 400},
		{name: "Secret", edit: root, object: `{"apiVersion":"v1","kind":"Secret","metadata":{"name":"x","namespace":"shop"}}`, status: 400},
		{name: "PVC", edit: root, object: `{"apiVersion":"v1","kind":"PersistentVolumeClaim","metadata":{"name":"x","namespace":"shop"}}`, status: 400},
		{name: "ReplicaSet", edit: root, object: with(`"Deployment"`, `"ReplicaSet"`), status: 400},
		{name: "finalizer", grants: allowed, object: with(`"labels"`, `"finalizers":["x/y"],"labels"`), status: 400},
		{name: "generateName", grants: allowed, object: with(`"name"`, `"generateName"`), status: 400},
		{name: "status", grants: allowed, object: with(`"spec"`, `"status":{},"spec"`), status: 400},
		{name: "네임스페이스를 적지 않았다", edit: root, object: with(`"namespace":"shop",`, ""), status: 400},
		{name: "객체가 null", edit: root, object: "null", status: 400},
		{name: "목록", edit: root, object: "[]", status: 400},
		{name: "모르는 입력", grants: allowed, extra: `"force":true,`, status: 400},
		{name: "너무 크다", grants: allowed, object: with("SECRET", strings.Repeat("a", maxCreate)), status: 400},
		{name: "로그인하지 않음", grants: allowed, edit: func(f *fakeStore) { f.session = store.ErrNotFound }, status: 401},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := &fakeStore{actor: store.Actor{ID: user1, Name: "u"}, grants: c.grants}
			if c.edit != nil {
				c.edit(f)
			}
			var calls []string
			var logs bytes.Buffer
			log := slog.New(slog.NewTextHandler(&logs, nil))
			mux := http.NewServeMux()
			New(f, nil, nil, nil, nil, nil, func(_ context.Context, username string, r schema.GroupVersionResource, ns string, obj *unstructured.Unstructured, dryRun bool) error {
				if username != "system:serviceaccount:kubescope-users:u-"+user1 || r.Resource != "deployments" || ns != "shop" || obj.GetName() != "web-1" {
					t.Errorf("만든 대상 %s %s %s/%s", username, r.Resource, ns, obj.GetName())
				}
				obj.SetName("changed") // 두 번째 요청에 영향을 주면 안 된다
				if dryRun {
					calls = append(calls, "dry")
					return c.dry
				}
				calls = append(calls, "run")
				return c.run
			}, "default", "kubescope-users", log).Routes(mux)
			body := c.object
			if body == "" {
				body = object
			}
			req := httptest.NewRequest("POST", Path+"resources/create", strings.NewReader(`{`+c.extra+`"object":`+body+`}`))
			req.Header.Set("Origin", origin)
			req.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "s"})
			w := httptest.NewRecorder()
			auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, f, log).Protect(mux).ServeHTTP(w, req)
			if w.Code != c.status || !strings.Contains(w.Body.String(), c.says) {
				t.Fatalf("응답 %d, 기대 %d %q: %s", w.Code, c.status, c.says, w.Body)
			}
			if got, want := strings.Join(calls, ","), strings.Join(c.calls, ","); got != want {
				t.Errorf("보낸 요청 %q, 기대 %q", got, want)
			}
			if got, want := strings.Join(f.audits, ","), strings.Join(c.audits, ","); got != want {
				t.Errorf("감사 기록 %q, 기대 %q", got, want)
			}
			if all := w.Body.String() + logs.String(); strings.Contains(all, "SECRET") {
				t.Errorf("객체나 오류의 내용이 나왔다: %s", all)
			}
		})
	}
}

func TestImpersonateCreate(t *testing.T) {
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		got = append(got, strings.Join([]string{r.Method, r.URL.Path, r.URL.Query().Get("dryRun"), r.URL.Query().Get("fieldValidation"), r.Header.Get("Impersonate-User")}, " "))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(raw)
	}))
	defer srv.Close()
	create := ImpersonateCreate(&rest.Config{Host: srv.URL})
	obj := &unstructured.Unstructured{Object: map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": "a", "namespace": "shop"}}}
	for _, dry := range []bool{true, false} {
		if err := create(context.Background(), "someone", readable["Pod"], "shop", obj, dry); err != nil {
			t.Fatal(err)
		}
	}
	if want := "POST /api/v1/namespaces/shop/pods All Strict someone|POST /api/v1/namespaces/shop/pods  Strict someone"; strings.Join(got, "|") != want {
		t.Errorf("%q", got)
	}
	if err := create(context.Background(), "", readable["Pod"], "shop", obj, true); err == nil || len(got) != 2 {
		t.Error("대신하지 않고 요청했다")
	}
}

// 서버, 정책, 화면이 만들 수 있는 종류가 같아야 한다.
func TestCreatableKinds(t *testing.T) {
	policy, err := os.ReadFile("../../../deploy/kubescope-live/changes-policy.yaml")
	if err != nil {
		t.Fatal(err)
	}
	web, err := os.ReadFile("../../../web/src/lib/changeKinds.ts")
	if err != nil {
		t.Fatal(err)
	}
	list := regexp.MustCompile(`(?s)in \['/pods', 'apps/deployments'.*?\]`).FindString(string(policy))
	shown := regexp.MustCompile(`(?s)CREATE_KINDS.*?\]`).FindString(string(web))
	for kind, r := range readable {
		if strings.Contains(list, "'"+r.Group+"/"+r.Resource+"'") != creatable[kind] || strings.Contains(shown, `"`+kind+`"`) != creatable[kind] {
			t.Errorf("%s 가 다르다", kind)
		}
	}
	if n, m := len(regexp.MustCompile(`'[^']+'`).FindAllString(list, -1)), len(regexp.MustCompile(`"[A-Za-z]+"`).FindAllString(shown, -1)); n != len(creatable) || m != len(creatable) {
		t.Errorf("정책 %d개, 화면 %d개, 서버 %d개", n, m, len(creatable))
	}
}
