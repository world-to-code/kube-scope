package live

import (
	"bytes"
	"context"
	"encoding/json"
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

func TestDeleteResource(t *testing.T) {
	pod := access.Scope{Namespace: "shop", Resource: "pods", Name: "web-1"}
	give := func(sc access.Scope) []access.Grant {
		g := grant(access.ResourceDelete, sc)
		g.Expires = time.Now().Add(time.Hour)
		return []access.Grant{g}
	}
	allowed := give(pod)
	owned := give(access.Scope{Namespace: "shop", Resource: "pods", Owner: "apps/deployments/web"})
	sts := give(access.Scope{Namespace: "shop", Group: "apps", Resource: "statefulsets", Name: "web-1"})
	gr := schema.GroupResource{Resource: "pods"}
	forbidden := apierrors.NewForbidden(gr, "web-1", errors.New("SECRET"))
	policy := apierrors.NewForbidden(gr, "web-1", errors.New("ValidatingAdmissionPolicy 'kubescope-users-changes' SECRET"))
	const body = `{"kind":"Pod","namespace":"shop","name":"web-1","uid":"p1"}`
	with := func(old, repl string) string { return strings.Replace(body, old, repl, 1) }
	both := []string{"dry", "run"}
	cases := []struct {
		name   string
		edit   func(f *fakeStore, obj map[string]any)
		grants []access.Grant
		body   string
		read   error
		dry    error
		run    error
		status int
		calls  []string
		audits []string
	}{
		{name: "삭제", grants: allowed, status: 200, calls: both, audits: []string{"started|", "done|"}},
		{name: "미리보기는 지우지 않는다", grants: allowed, body: with("{", `{"preview":true,`), status: 200, calls: []string{"dry"}},
		{name: "워크로드로 정한 권한", grants: owned, edit: func(f *fakeStore, _ map[string]any) {
			f.owners = map[string][]string{"p1": {"apps/deployments/web"}}
		}, status: 200, calls: both, audits: []string{"started|", "done|"}},
		{name: "다른 워크로드", grants: owned, status: 404, audits: []string{"denied|not_found"}},
		{name: "보기만 할 수 있다", grants: []access.Grant{grant(access.ResourceView, pod)}, status: 403, audits: []string{"denied|forbidden"}},
		{name: "받지 않은 최고 관리자", edit: func(f *fakeStore, _ map[string]any) { f.root = true }, status: 200, calls: both, audits: []string{"started|", "done|"}},
		{name: "Pod 권한으로 StatefulSet", grants: allowed, body: with("Pod", "StatefulSet"), status: 404, audits: []string{"denied|not_found"}},
		{name: "PVC 까지 지우는 StatefulSet", grants: sts, body: with("Pod", "StatefulSet"), status: 409, audits: []string{"denied|deletes_data"},
			edit: func(_ *fakeStore, o map[string]any) {
				o["spec"] = map[string]any{"persistentVolumeClaimRetentionPolicy": map[string]any{"whenDeleted": "Delete"}}
			}},
		{name: "PVC 를 남기는 StatefulSet", grants: sts, body: with("Pod", "StatefulSet"), status: 200, calls: both, audits: []string{"started|", "done|"}},
		{name: "이미 지우는 중", grants: allowed, status: 409, edit: func(_ *fakeStore, o map[string]any) {
			o["metadata"].(map[string]any)["deletionTimestamp"] = "2026-12-02T00:00:00Z"
		}},
		{name: "다시 만들어진 객체", grants: allowed, status: 404, edit: func(_ *fakeStore, o map[string]any) { o["metadata"].(map[string]any)["uid"] = "p2" }},
		{name: "읽을 RBAC 이 없다", grants: allowed, read: forbidden, status: 403, audits: []string{"denied|kubernetes_forbidden"}},
		{name: "지울 RBAC 이 없다", grants: allowed, dry: forbidden, status: 403, calls: []string{"dry"}, audits: []string{"denied|kubernetes_forbidden"}},
		{name: "정책이 막는다", grants: allowed, dry: policy, status: 403, calls: []string{"dry"}, audits: []string{"denied|policy_denied"}},
		{name: "그 사이에 다시 만들어졌다", grants: allowed, run: apierrors.NewConflict(gr, "web-1", errors.New("SECRET")), status: 409, calls: both, audits: []string{"started|", "failed|changed"}},
		{name: "답을 받지 못했다", grants: allowed, run: context.DeadlineExceeded, status: 502, calls: both, audits: []string{"started|", "unknown|unknown_result"}},
		{name: "시도를 남기지 못하면 지우지 않는다", grants: allowed, edit: func(f *fakeStore, _ map[string]any) { f.auditFail = "started" }, status: 500, calls: []string{"dry"}, audits: []string{"started|"}},
		{name: "PVC", grants: allowed, body: with("Pod", "PersistentVolumeClaim"), status: 400},
		{name: "Secret", grants: allowed, body: with("Pod", "Secret"), status: 400},
		{name: "ConfigMap", grants: allowed, body: with("Pod", "ConfigMap"), status: 400},
		{name: "UID 가 없다", grants: allowed, body: with(`"p1"`, `""`), status: 400},
		{name: "이름에 *", grants: allowed, body: with(`"web-1"`, `"*"`), status: 400},
		{name: "강제 삭제", grants: allowed, body: with("{", `{"force":true,`), status: 400},
		{name: "로그인하지 않음", grants: allowed, edit: func(f *fakeStore, _ map[string]any) { f.session = store.ErrNotFound }, status: 401},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := &fakeStore{actor: store.Actor{ID: user1, Name: "u"}, grants: c.grants}
			obj := map[string]any{
				"metadata": map[string]any{"uid": "p1", "ownerReferences": []any{map[string]any{"kind": "ReplicaSet", "name": "web-x", "uid": "r1", "apiVersion": "apps/v1", "controller": true}}},
				"spec":     map[string]any{"volumes": []any{map[string]any{"name": "tmp", "emptyDir": map[string]any{}}}, "env": "SECRET"},
			}
			if c.edit != nil {
				c.edit(f, obj)
			}
			who := "system:serviceaccount:kubescope-users:u-" + user1
			var calls []string
			var logs bytes.Buffer
			log := slog.New(slog.NewTextHandler(&logs, nil))
			mux := http.NewServeMux()
			New(f, nil, nil, func(_ context.Context, username string, _ schema.GroupVersionResource, _, _ string) (*unstructured.Unstructured, error) {
				if username != who {
					t.Errorf("읽은 신원 %s", username)
				}
				return &unstructured.Unstructured{Object: obj}, c.read
			}, nil, func(_ context.Context, username string, _ schema.GroupVersionResource, ns, name, uid string, dryRun bool) error {
				if username != who || ns != "shop" || name != "web-1" || uid != "p1" {
					t.Errorf("지운 대상 %s %s %s %s", username, ns, name, uid)
				}
				if dryRun {
					calls = append(calls, "dry")
					return c.dry
				}
				calls = append(calls, "run")
				return c.run
			}, nil, "default", "kubescope-users", log).Routes(mux)
			b := c.body
			if b == "" {
				b = body
			}
			req := httptest.NewRequest("POST", Path+"resources/delete", strings.NewReader(b))
			req.Header.Set("Origin", origin)
			req.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "s"})
			w := httptest.NewRecorder()
			auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, f, log).Protect(mux).ServeHTTP(w, req)
			if w.Code != c.status {
				t.Fatalf("응답 %d, 기대 %d: %s", w.Code, c.status, w.Body)
			}
			if got, want := strings.Join(calls, ","), strings.Join(c.calls, ","); got != want {
				t.Errorf("보낸 삭제 %q, 기대 %q", got, want)
			}
			if got, want := strings.Join(f.audits, ","), strings.Join(c.audits, ","); got != want {
				t.Errorf("감사 기록 %q, 기대 %q", got, want)
			}
			if all := w.Body.String() + logs.String(); strings.Contains(all, "SECRET") {
				t.Errorf("오류나 객체의 내용이 나왔다: %s", all)
			}
			if c.status == 200 {
				var out deleteOutput
				if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || out.Owner != "ReplicaSet web-x" || out.Applied != (len(calls) == 2) || out.Volatile == strings.Contains(b, "StatefulSet") {
					t.Errorf("%v %s", err, w.Body)
				}
			}
		})
	}
}

func TestImpersonateDelete(t *testing.T) {
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		got = append(got, strings.TrimSpace(strings.Join([]string{r.Method, r.URL.Path, r.Header.Get("Impersonate-User"), string(raw)}, " ")))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Success"}`))
	}))
	defer srv.Close()
	remove := ImpersonateDelete(&rest.Config{Host: srv.URL})
	for _, dry := range []bool{true, false} {
		if err := remove(context.Background(), "someone", readable["Pod"], "shop", "web-1", "p1", dry); err != nil {
			t.Fatal(err)
		}
	}
	if len(got) != 2 || !strings.Contains(got[0], `"dryRun":["All"]`) || strings.Contains(got[1], "dryRun") {
		t.Fatalf("%q", got)
	}
	for _, g := range got {
		if !strings.HasPrefix(g, "DELETE /api/v1/namespaces/shop/pods/web-1 someone ") || !strings.Contains(g, `"preconditions":{"uid":"p1"}`) ||
			!strings.Contains(g, `"propagationPolicy":"Background"`) || strings.Contains(g, "gracePeriodSeconds") {
			t.Errorf("%s", g)
		}
	}
	if err := remove(context.Background(), "", readable["Pod"], "shop", "web-1", "p1", true); err == nil || len(got) != 2 {
		t.Error("대신하지 않고 요청했다")
	}
}

// 서버, 정책, 화면이 지울 수 있는 종류가 같아야 한다.
func TestDeletableKinds(t *testing.T) {
	policy, err := os.ReadFile("../../../deploy/kubescope-live/changes-policy.yaml")
	if err != nil {
		t.Fatal(err)
	}
	web, err := os.ReadFile("../../../web/src/lib/changeKinds.ts")
	if err != nil {
		t.Fatal(err)
	}
	list := regexp.MustCompile(`(?s)in \['/pods', '/services'.*?\]`).FindString(string(policy))
	shown := regexp.MustCompile(`(?s)DELETE_KINDS.*?\]`).FindString(string(web))
	n := 0
	for kind, r := range readable {
		if strings.Contains(list, "'"+r.Group+"/"+r.Resource+"'") == keep[kind] || strings.Contains(shown, `"`+kind+`"`) == keep[kind] {
			t.Errorf("%s 가 다르다", kind)
		}
		if !keep[kind] {
			n++
		}
	}
	if got := len(regexp.MustCompile(`'[^']+'`).FindAllString(list, -1)); got != n {
		t.Errorf("정책의 종류 %d개, 서버의 종류 %d개", got, n)
	}
	if got := len(regexp.MustCompile(`"[A-Za-z]+"`).FindAllString(shown, -1)); got != n {
		t.Errorf("화면의 종류 %d개, 서버의 종류 %d개", got, n)
	}
}
