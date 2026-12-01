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
	"strings"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/validation/field"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestChangeWorkload(t *testing.T) {
	web := access.Scope{Namespace: "shop", Group: "apps", Resource: "deployments", Name: "web"}
	timed := func(p access.Permission) []access.Grant {
		g := grant(p, web)
		g.Expires = time.Now().Add(time.Hour)
		return []access.Grant{g}
	}
	restart, scale := timed(access.WorkloadRestart), timed(access.WorkloadScale)
	gr := schema.GroupResource{Group: "apps", Resource: "deployments"}
	forbidden := apierrors.NewForbidden(gr, "web", errors.New("SECRET"))
	policy := apierrors.NewInvalid(schema.GroupKind{Group: "apps", Kind: "Deployment"}, "web", nil)
	policy.ErrStatus.Message = "ValidatingAdmissionPolicy 'kubescope-users-changes' denied request: SECRET"
	conflict := apierrors.NewConflict(gr, "web", errors.New("SECRET"))
	recreated := apierrors.NewInvalid(schema.GroupKind{Group: "apps", Kind: "Deployment"}, "web",
		field.ErrorList{field.Invalid(field.NewPath("metadata", "uid"), "SECRET", "field is immutable")})
	const (
		r       = `{"action":"restart","kind":"Deployment","namespace":"shop","name":"web","uid":"d1"}`
		sc      = `{"action":"scale","kind":"Deployment","namespace":"shop","name":"web","uid":"d1","replicas":5,"from":2}`
		rPatch  = `{"metadata":{"uid":"d1"},"spec":{"template":{"metadata":{"annotations":{"kubectl.kubernetes.io/restartedAt":"2026-12-02T01:02:03Z"}}}}}`
		scPatch = `{"metadata":{"resourceVersion":"7"},"spec":{"replicas":5}}`
		dry     = "dry  " + rPatch
		run     = "run  " + rPatch
		scDry   = "dry scale " + scPatch
		scRun   = "run scale " + scPatch
	)
	preview := func(s string) string { return strings.Replace(s, "{", `{"preview":true,`, 1) }
	cases := []struct {
		name    string
		edit    func(f *fakeStore, spec map[string]any)
		grants  []access.Grant
		body    string
		origin  string
		uid     string
		read    error
		dry     error
		run     error
		status  int
		patches []string
		audits  []string
	}{
		{name: "재시작", grants: restart, body: r, status: 200, patches: []string{dry, run}, audits: []string{"started|", "done|"}},
		{name: "재시작 미리보기는 바꾸지 않는다", grants: restart, body: preview(r), status: 200, patches: []string{dry}},
		{name: "크기", grants: scale, body: sc, status: 200, patches: []string{scDry, scRun}, audits: []string{"started|", "done|"}},
		{name: "크기 미리보기", grants: scale, body: preview(strings.Replace(sc, `,"from":2`, "", 1)), status: 200, patches: []string{scDry}},
		{name: "확인한 뒤 크기가 바뀌었다", grants: scale, body: strings.Replace(sc, `"from":2`, `"from":3`, 1), status: 409},
		{name: "재시작 권한으로 크기", grants: restart, body: sc, status: 403, audits: []string{"denied|forbidden"}},
		{name: "크기 권한으로 재시작", grants: scale, body: r, status: 403, audits: []string{"denied|forbidden"}},
		{name: "보기만 할 수 있다", grants: []access.Grant{grant(access.ResourceView, web)}, body: r, status: 403, audits: []string{"denied|forbidden"}},
		{name: "권한 없음", body: r, status: 404, audits: []string{"denied|not_found"}},
		{name: "받지 않은 최고 관리자", edit: func(f *fakeStore, _ map[string]any) { f.root = true }, body: r, status: 200, patches: []string{dry, run}, audits: []string{"started|", "done|"}},
		{name: "최고 관리자도 RBAC 을 따른다", edit: func(f *fakeStore, _ map[string]any) { f.root = true }, body: r, dry: forbidden, status: 403, patches: []string{dry}, audits: []string{"denied|kubernetes_forbidden"}},
		{name: "받은 최고 관리자", edit: func(f *fakeStore, _ map[string]any) { f.root = true }, grants: restart, body: r, status: 200, patches: []string{dry, run}, audits: []string{"started|", "done|"}},
		{name: "읽을 RBAC 이 없다", grants: restart, body: r, read: forbidden, status: 403, audits: []string{"denied|kubernetes_forbidden"}},
		{name: "바꿀 RBAC 이 없다", grants: restart, body: r, dry: forbidden, status: 403, patches: []string{dry}, audits: []string{"denied|kubernetes_forbidden"}},
		{name: "미리보기도 거부를 남긴다", grants: restart, body: preview(r), dry: forbidden, status: 403, patches: []string{dry}, audits: []string{"denied|kubernetes_forbidden"}},
		{name: "정책이 막는다", grants: restart, body: r, dry: policy, status: 403, patches: []string{dry}, audits: []string{"denied|policy_denied"}},
		{name: "다시 만들어진 객체", grants: restart, body: r, uid: "d2", status: 404},
		{name: "멈춘 롤아웃", grants: restart, body: r, edit: func(_ *fakeStore, s map[string]any) { s["paused"] = true }, status: 409},
		{name: "API 서버 오류", grants: restart, body: r, dry: errors.New("SECRET"), status: 502, patches: []string{dry}},
		{name: "시도를 남기지 못하면 바꾸지 않는다", grants: restart, body: r, edit: func(f *fakeStore, _ map[string]any) { f.auditFail = "started" }, status: 500, patches: []string{dry}, audits: []string{"started|"}},
		{name: "결과를 남기지 못해도 바뀐 것은 성공이다", grants: restart, body: r, edit: func(f *fakeStore, _ map[string]any) { f.auditFail = "done" }, status: 200, patches: []string{dry, run}, audits: []string{"started|", "done|"}},
		{name: "실행할 때 충돌", grants: scale, body: sc, run: conflict, status: 409, patches: []string{scDry, scRun}, audits: []string{"started|", "failed|changed"}},
		{name: "실행할 때 다시 만들어졌다", grants: restart, body: r, run: recreated, status: 409, patches: []string{dry, run}, audits: []string{"started|", "failed|changed"}},
		{name: "실행할 때 권한이 없어졌다", grants: restart, body: r, run: forbidden, status: 403, patches: []string{dry, run}, audits: []string{"started|", "failed|kubernetes_forbidden"}},
		{name: "답을 받지 못했다", grants: restart, body: r, run: context.DeadlineExceeded, status: 502, patches: []string{dry, run}, audits: []string{"started|", "unknown|unknown_result"}},
		{name: "줄이면 PVC 를 지우는 것은 줄이지 않는다", grants: scale, body: strings.Replace(sc, ":5", ":1", 1), status: 409, audits: []string{"denied|deletes_data"},
			edit: func(_ *fakeStore, s map[string]any) {
				s["persistentVolumeClaimRetentionPolicy"] = map[string]any{"whenScaled": "Delete"}
			}},
		{name: "그래도 늘릴 수는 있다", grants: scale, body: sc, status: 200, patches: []string{scDry, scRun}, audits: []string{"started|", "done|"},
			edit: func(_ *fakeStore, s map[string]any) {
				s["persistentVolumeClaimRetentionPolicy"] = map[string]any{"whenScaled": "Delete", "whenDeleted": "Retain"}
			}},
		{name: "DaemonSet 의 크기", grants: scale, body: strings.Replace(sc, "Deployment", "DaemonSet", 1), status: 400},
		{name: "Pod 재시작", grants: restart, body: strings.Replace(r, "Deployment", "Pod", 1), status: 400},
		{name: "모르는 작업", grants: restart, body: strings.Replace(r, "restart", "delete", 1), status: 400},
		{name: "재시작에 크기", grants: restart, body: strings.Replace(r, "{", `{"replicas":0,`, 1), status: 400},
		{name: "크기가 없다", grants: scale, body: strings.Replace(sc, `"replicas":5,`, "", 1), status: 400},
		{name: "음수", grants: scale, body: strings.Replace(sc, `:5`, `:-1`, 1), status: 400},
		{name: "너무 크다", grants: scale, body: strings.Replace(sc, `:5`, `:101`, 1), status: 400},
		{name: "확인한 크기 없이 실행", grants: scale, body: strings.Replace(sc, `,"from":2`, "", 1), status: 400},
		{name: "이름에 *", grants: restart, body: strings.Replace(r, `"web"`, `"*"`, 1), status: 400},
		{name: "모르는 필드", grants: restart, body: strings.Replace(r, "{", `{"image":"x",`, 1), status: 400},
		{name: "다른 사이트의 요청", grants: restart, body: r, origin: "https://evil.example.com", status: 403},
		{name: "로그인하지 않음", grants: restart, body: r, edit: func(f *fakeStore, _ map[string]any) { f.session = store.ErrNotFound }, status: 401},
		{name: "사용 중지", grants: restart, body: r, edit: func(f *fakeStore, _ map[string]any) { f.actorErr = store.ErrNotFound }, status: 403},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := &fakeStore{actor: store.Actor{ID: user1, Name: "u"}, grants: c.grants}
			spec := map[string]any{"replicas": int64(2)}
			if c.edit != nil {
				c.edit(f, spec)
			}
			uid := c.uid
			if uid == "" {
				uid = "d1"
			}
			who := "system:serviceaccount:kubescope-users:u-" + user1
			get := func(_ context.Context, username string, _ schema.GroupVersionResource, _, _ string) (*unstructured.Unstructured, error) {
				if username != who {
					t.Errorf("읽은 신원 %s", username)
				}
				return &unstructured.Unstructured{Object: map[string]any{"spec": spec, "metadata": map[string]any{
					"uid": uid, "resourceVersion": "7", "annotations": map[string]any{"argocd.argoproj.io/tracking-id": "SECRET"}}}}, c.read
			}
			ctx, hangUp := context.WithCancel(context.Background())
			defer hangUp()
			var patches []string
			patch := func(pctx context.Context, username string, g schema.GroupVersionResource, ns, name, sub string, raw []byte, dryRun bool) error {
				if username != who || g.Resource != "deployments" || ns != "shop" || name != "web" {
					t.Errorf("고친 대상 %s %v %s %s", username, g, ns, name)
				}
				if dryRun {
					patches = append(patches, "dry "+sub+" "+string(raw))
					return c.dry
				}
				patches = append(patches, "run "+sub+" "+string(raw))
				hangUp() // 브라우저가 끊겨도 끝까지 한다
				if pctx.Err() != nil {
					t.Error("브라우저가 끊기자 변경도 멈췄다")
				}
				return c.run
			}
			var logs bytes.Buffer
			log := slog.New(slog.NewTextHandler(&logs, nil))
			srv := New(f, nil, nil, get, patch, nil, nil, "default", "kubescope-users", log)
			srv.now = func() time.Time { return time.Date(2026, 12, 2, 1, 2, 3, 0, time.UTC) }
			mux := http.NewServeMux()
			srv.Routes(mux)
			req := httptest.NewRequest("POST", Path+"workloads/change", strings.NewReader(c.body)).WithContext(ctx)
			req.Header.Set("Origin", origin)
			if c.origin != "" {
				req.Header.Set("Origin", c.origin)
			}
			req.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "s"})
			w := httptest.NewRecorder()
			auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, f, log).Protect(mux).ServeHTTP(w, req)

			if w.Code != c.status {
				t.Fatalf("응답 %d, 기대 %d: %s", w.Code, c.status, w.Body)
			}
			if got, want := strings.Join(patches, "\n"), strings.Join(c.patches, "\n"); got != want {
				t.Errorf("보낸 변경:\n%s\n기대:\n%s", got, want)
			}
			if got, want := strings.Join(f.audits, ","), strings.Join(c.audits, ","); got != want {
				t.Errorf("감사 기록 %q, 기대 %q", got, want)
			}
			if all := w.Body.String() + logs.String(); strings.Contains(all, "SECRET") {
				t.Errorf("오류나 객체의 내용이 나왔다: %s", all)
			}
			if c.status == 200 {
				var out changeOutput
				if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || !out.ArgoCD || out.Replicas == nil || *out.Replicas != 2 || out.Applied == strings.Contains(c.body, "preview") {
					t.Errorf("%v %s", err, w.Body)
				}
			}
		})
	}
}

// 실제로 보내는 요청이 사용자를 대신하고, dry-run 과 scale 을 지키는지 본다.
func TestImpersonatePatch(t *testing.T) {
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		got = append(got, strings.Join([]string{r.Method, r.URL.Path, r.URL.Query().Get("dryRun"), r.URL.Query().Get("fieldManager"), r.URL.Query().Get("fieldValidation"), r.Header.Get("Impersonate-User"), r.Header.Get("Content-Type"), string(raw)}, " "))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"apiVersion":"apps/v1","kind":"Deployment","metadata":{"name":"web"}}`))
	}))
	defer srv.Close()
	patch := ImpersonatePatch(&rest.Config{Host: srv.URL})
	for _, c := range []struct {
		sub string
		dry bool
	}{{"", true}, {"scale", false}} {
		if err := patch(context.Background(), "someone", readable["Deployment"], "shop", "web", c.sub, []byte(`{}`), c.dry); err != nil {
			t.Fatal(err)
		}
	}
	want := []string{
		"PATCH /apis/apps/v1/namespaces/shop/deployments/web All kubescope Strict someone application/merge-patch+json {}",
		"PATCH /apis/apps/v1/namespaces/shop/deployments/web/scale  kubescope Strict someone application/merge-patch+json {}",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("%q", got)
	}
	if err := patch(context.Background(), "", readable["Deployment"], "shop", "web", "", nil, true); err == nil || len(got) != 2 {
		t.Error("대신하지 않고 요청했다")
	}
}

func TestChangeLimits(t *testing.T) {
	raw, err := os.ReadFile("../../../deploy/kubescope-live/changes-policy.yaml")
	if err != nil || !strings.Contains(string(raw), "orValue(0) <= 100") || maxReplicas != 100 {
		t.Errorf("정책의 최대 크기가 다르다: %v", err)
	}
}
