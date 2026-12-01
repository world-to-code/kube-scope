package live

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestEditConfig(t *testing.T) {
	key := access.Scope{Namespace: "shop", Resource: "configmaps", Name: "conf", Key: "open"}
	give := func(p access.Permission, sc access.Scope) []access.Grant {
		g := grant(p, sc)
		g.Expires = time.Now().Add(time.Hour)
		return []access.Grant{g}
	}
	edit := give(access.ConfigEdit, key)
	otherKey := key
	otherKey.Key = "other"
	gr := schema.GroupResource{Resource: "configmaps"}
	forbidden := apierrors.NewForbidden(gr, "conf", errors.New("SECRET"))
	const (
		body  = `{"namespace":"shop","name":"conf","key":"open","value":"SECRET-new","resourceVersion":"7"}`
		patch = `{"data":{"open":"SECRET-new"},"metadata":{"resourceVersion":"7","uid":"c1"}}`
		dry   = "dry " + patch
		run   = "run " + patch
	)
	with := func(old, repl string) string { return strings.Replace(body, old, repl, 1) }
	yes := true
	cases := []struct {
		name    string
		edit    func(f *fakeStore, cm *corev1.ConfigMap)
		grants  []access.Grant
		body    string
		read    error
		dry     error
		run     error
		status  int
		patches []string
		audits  []string
	}{
		{name: "수정", grants: edit, status: 200, patches: []string{dry, run}, audits: []string{"started|", "done|"}},
		{name: "미리보기", grants: edit, body: with("{", `{"preview":true,`), status: 200, patches: []string{dry}},
		{name: "빈 값으로", grants: edit, body: with("SECRET-new", ""), status: 200,
			patches: []string{strings.Replace(dry, "SECRET-new", "", 1), strings.Replace(run, "SECRET-new", "", 1)}, audits: []string{"started|", "done|"}},
		{name: "값만 볼 수 있다", grants: []access.Grant{grant(access.ConfigValues, key)}, status: 403, audits: []string{"denied|forbidden"}},
		{name: "다른 키의 수정 권한", grants: give(access.ConfigEdit, otherKey), status: 404, audits: []string{"denied|not_found"}},
		{name: "받지 않은 최고 관리자", edit: func(f *fakeStore, _ *corev1.ConfigMap) { f.root = true }, status: 200, patches: []string{dry, run}, audits: []string{"started|", "done|"}},
		{name: "읽은 뒤에 바뀌었다", grants: edit, body: with(`"7"`, `"6"`), status: 409},
		{name: "없는 키", grants: edit, edit: func(_ *fakeStore, cm *corev1.ConfigMap) { delete(cm.Data, "open") }, status: 404},
		{name: "바이너리", grants: edit, edit: func(_ *fakeStore, cm *corev1.ConfigMap) {
			cm.Data, cm.BinaryData = nil, map[string][]byte{"open": []byte("SECRET")}
		}, status: 422},
		{name: "바꿀 수 없게 만든 것", grants: edit, edit: func(_ *fakeStore, cm *corev1.ConfigMap) { cm.Immutable = &yes }, status: 409},
		{name: "같은 값", grants: edit, body: with("SECRET-new", "SECRET-old"), status: 409},
		{name: "읽을 RBAC 이 없다", grants: edit, read: forbidden, status: 403, audits: []string{"denied|kubernetes_forbidden"}},
		{name: "바꿀 RBAC 이 없다", grants: edit, dry: forbidden, status: 403, patches: []string{dry}, audits: []string{"denied|kubernetes_forbidden"}},
		{name: "API 서버 오류", grants: edit, dry: errors.New("SECRET"), status: 502, patches: []string{dry}},
		{name: "그 사이에 바뀌었다", grants: edit, run: apierrors.NewConflict(gr, "conf", errors.New("SECRET")), status: 409, patches: []string{dry, run}, audits: []string{"started|", "failed|changed"}},
		{name: "답을 받지 못했다", grants: edit, run: context.DeadlineExceeded, status: 502, patches: []string{dry, run}, audits: []string{"started|", "unknown|unknown_result"}},
		{name: "시도를 남기지 못하면 바꾸지 않는다", grants: edit, edit: func(f *fakeStore, _ *corev1.ConfigMap) { f.auditFail = "started" }, status: 500, patches: []string{dry}, audits: []string{"started|"}},
		{name: "읽은 버전이 없다", grants: edit, body: with(`,"resourceVersion":"7"`, ""), status: 400},
		{name: "너무 크다", grants: edit, body: with("SECRET-new", strings.Repeat("a", maxConfigValue+1)), status: 400},
		{name: "키에 *", grants: edit, body: with(`"open"`, `"*"`), status: 400},
		{name: "클러스터 인증서", grants: edit, body: with(`"conf"`, `"kube-root-ca.crt"`), status: 400},
		{name: "모르는 필드", grants: edit, body: with("{", `{"labels":{},`), status: 400},
		{name: "로그인하지 않음", grants: edit, edit: func(f *fakeStore, _ *corev1.ConfigMap) { f.session = store.ErrNotFound }, status: 401},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := &fakeStore{actor: store.Actor{ID: user1, Name: "u"}, grants: c.grants}
			cm := &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{UID: "c1", ResourceVersion: "7"}, Data: map[string]string{"open": "SECRET-old", "other": "SECRET"}}
			if c.edit != nil {
				c.edit(f, cm)
			}
			who := "system:serviceaccount:kubescope-users:u-" + user1
			var patches []string
			var logs bytes.Buffer
			log := slog.New(slog.NewTextHandler(&logs, nil))
			mux := http.NewServeMux()
			New(f, func(_ context.Context, username, _, _ string) (*corev1.ConfigMap, error) {
				if username != who {
					t.Errorf("읽은 신원 %s", username)
				}
				return cm, c.read
			}, nil, nil, func(_ context.Context, username string, g schema.GroupVersionResource, ns, name, sub string, raw []byte, dryRun bool) error {
				if username != who || g != configMaps || ns != "shop" || name != "conf" || sub != "" {
					t.Errorf("고친 대상 %s %v %s %s %s", username, g, ns, name, sub)
				}
				if dryRun {
					patches = append(patches, "dry "+string(raw))
					return c.dry
				}
				patches = append(patches, "run "+string(raw))
				return c.run
			}, nil, nil, "default", "kubescope-users", log).Routes(mux)
			b := c.body
			if b == "" {
				b = body
			}
			req := httptest.NewRequest("POST", Path+"configmaps/edit", strings.NewReader(b))
			req.Header.Set("Origin", origin)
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
				t.Errorf("값이 나왔다: %s", all)
			}
		})
	}
}
