package live

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestChangeNode(t *testing.T) {
	n1 := access.Scope{Resource: "nodes", Name: "n1"}
	cordon := grant(access.NodeCordon, n1)
	cordon.Expires = time.Now().Add(time.Hour)
	forbidden := apierrors.NewForbidden(schema.GroupResource{Resource: "nodes"}, "n1", errors.New("SECRET"))
	policy := apierrors.NewInvalid(schema.GroupKind{Kind: "Node"}, "n1", nil)
	policy.ErrStatus.Message = "ValidatingAdmissionPolicy 'kubescope-users-changes' denied request: SECRET"
	const (
		c      = `{"action":"cordon","name":"n1","uid":"n-1"}`
		u      = `{"action":"uncordon","name":"n1","uid":"n-1"}`
		cPatch = `{"metadata":{"uid":"n-1"},"spec":{"unschedulable":true}}`
		uPatch = `{"metadata":{"uid":"n-1"},"spec":{"unschedulable":null}}`
	)
	preview := func(s string) string { return strings.Replace(s, "{", `{"preview":true,`, 1) }
	cases := []struct {
		name    string
		grants  []access.Grant
		root    bool
		body    string
		cordond bool // 지금 배치가 멈춰 있다
		uid     string
		dry     error
		status  int
		patches []string
		audits  []string
	}{
		{name: "배치 멈춤", grants: []access.Grant{cordon}, body: c, status: 200, patches: []string{"dry " + cPatch, "run " + cPatch}, audits: []string{"started|", "done|"}},
		{name: "다시 배치", grants: []access.Grant{cordon}, body: u, cordond: true, status: 200, patches: []string{"dry " + uPatch, "run " + uPatch}, audits: []string{"started|", "done|"}},
		{name: "미리 보기는 바꾸지 않는다", grants: []access.Grant{cordon}, body: preview(c), status: 200, patches: []string{"dry " + cPatch}},
		{name: "이미 멈춰 있다", grants: []access.Grant{cordon}, body: c, cordond: true, status: 409},
		{name: "다른 노드", grants: []access.Grant{cordon}, body: strings.Replace(c, `"n1"`, `"n2"`, 1), status: 404, audits: []string{"denied|not_found"}},
		{name: "보기만 할 수 있다", grants: []access.Grant{grant(access.ResourceView, n1)}, body: c, status: 403, audits: []string{"denied|forbidden"}},
		{name: "받지 않은 최고 관리자", root: true, body: c, status: 200, patches: []string{"dry " + cPatch, "run " + cPatch}, audits: []string{"started|", "done|"}},
		{name: "RBAC 이 없다", grants: []access.Grant{cordon}, body: c, dry: forbidden, status: 403, patches: []string{"dry " + cPatch}, audits: []string{"denied|kubernetes_forbidden"}},
		{name: "정책이 막는다", grants: []access.Grant{cordon}, body: c, dry: policy, status: 403, patches: []string{"dry " + cPatch}, audits: []string{"denied|policy_denied"}},
		{name: "다시 등록된 노드", grants: []access.Grant{cordon}, body: c, uid: "n-2", status: 404},
		{name: "모르는 작업", grants: []access.Grant{cordon}, body: strings.Replace(c, "cordon", "drain", 1), status: 400},
		{name: "모르는 필드", grants: []access.Grant{cordon}, body: strings.Replace(c, "{", `{"namespace":"x",`, 1), status: 400},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := &fakeStore{actor: store.Actor{ID: user1, Name: "u"}, grants: tc.grants, root: tc.root}
			uid := tc.uid
			if uid == "" {
				uid = "n-1"
			}
			get := func(_ context.Context, _ string, g schema.GroupVersionResource, ns, name string) (*unstructured.Unstructured, error) {
				if g != nodeGVR || ns != "" {
					t.Errorf("읽은 대상 %v %q", g, ns)
				}
				spec := map[string]any{}
				if tc.cordond {
					spec["unschedulable"] = true
				}
				return &unstructured.Unstructured{Object: map[string]any{"spec": spec, "metadata": map[string]any{"name": name, "uid": uid}}}, nil
			}
			var patches []string
			patch := func(_ context.Context, _ string, g schema.GroupVersionResource, ns, _, sub string, raw []byte, dryRun bool) error {
				if g != nodeGVR || ns != "" || sub != "" {
					t.Errorf("고친 대상 %v %q %q", g, ns, sub)
				}
				if dryRun {
					patches = append(patches, "dry "+string(raw))
					return tc.dry
				}
				patches = append(patches, "run "+string(raw))
				return nil
			}
			log := slog.New(slog.NewTextHandler(io.Discard, nil))
			srv := New(f, nil, nil, get, patch, nil, nil, "default", "kubescope-users", log)
			mux := http.NewServeMux()
			srv.Routes(mux)
			req := httptest.NewRequest("POST", Path+"nodes/change", strings.NewReader(tc.body))
			req.Header.Set("Origin", origin)
			req.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "s"})
			w := httptest.NewRecorder()
			auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, f, log).Protect(mux).ServeHTTP(w, req)
			if w.Code != tc.status {
				t.Fatalf("응답 %d, 기대 %d: %s", w.Code, tc.status, w.Body)
			}
			if got, want := strings.Join(patches, "\n"), strings.Join(tc.patches, "\n"); got != want {
				t.Errorf("보낸 변경:\n%s\n기대:\n%s", got, want)
			}
			if got, want := strings.Join(f.audits, ","), strings.Join(tc.audits, ","); got != want {
				t.Errorf("감사 기록 %q, 기대 %q", got, want)
			}
			if strings.Contains(w.Body.String(), "SECRET") {
				t.Errorf("오류 내용이 나왔다: %s", w.Body)
			}
			if tc.status == 200 {
				var out nodeOutput
				if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || out.Unschedulable != tc.cordond || out.Applied == strings.Contains(tc.body, "preview") {
					t.Errorf("%v %s", err, w.Body)
				}
			}
		})
	}
}
