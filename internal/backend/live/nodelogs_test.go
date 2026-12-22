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
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestNodeLogs(t *testing.T) {
	n1 := access.Scope{Resource: "nodes", Name: "n1"}
	logs := grant(access.NodeLogs, n1)
	logs.Expires = time.Now().Add(time.Hour)
	forbidden := apierrors.NewForbidden(schema.GroupResource{Resource: "nodes/proxy"}, "n1", errors.New("SECRET"))
	off := apierrors.NewNotFound(schema.GroupResource{Resource: "nodes"}, "SECRET")
	const body = `{"name":"n1","service":"kubelet","lines":100}`
	cases := []struct {
		name   string
		grants []access.Grant
		body   string
		text   string
		err    error
		status int
		read   bool
		audits []string
	}{
		{name: "읽는다", grants: []access.Grant{logs}, body: body, text: "I1222 kubelet started", status: 200, read: true, audits: []string{"node.logs|n1|kubelet|"}},
		{name: "너무 길면 자른다", grants: []access.Grant{logs}, body: body, text: strings.Repeat("x", maxLogBytes+1), status: 200, read: true, audits: []string{"node.logs|n1|kubelet|"}},
		{name: "보기만 할 수 있다", grants: []access.Grant{grant(access.ResourceView, n1)}, body: body, status: 403, audits: []string{"node.logs|n1|kubelet|forbidden"}},
		{name: "다른 노드", grants: []access.Grant{logs}, body: strings.Replace(body, "n1", "n2", 1), status: 404, audits: []string{"node.logs|n2|kubelet|not_found"}},
		{name: "RBAC 이 없다", grants: []access.Grant{logs}, body: body, err: forbidden, status: 403, read: true, audits: []string{"node.logs|n1|kubelet|kubernetes_forbidden"}},
		{name: "kubelet 이 조회를 켜지 않았다", grants: []access.Grant{logs}, body: body, err: off, status: 409, read: true},
		{name: "API 서버 오류", grants: []access.Grant{logs}, body: body, err: errors.New("SECRET"), status: 502, read: true},
		{name: "모르는 서비스", grants: []access.Grant{logs}, body: strings.Replace(body, "kubelet", "sshd", 1), status: 400},
		{name: "너무 많은 줄", grants: []access.Grant{logs}, body: strings.Replace(body, "100", "5000", 1), status: 400},
		{name: "경로를 섞은 서비스", grants: []access.Grant{logs}, body: strings.Replace(body, "kubelet", "../exec", 1), status: 400},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := &fakeStore{actor: store.Actor{ID: user1, Name: "u"}, grants: tc.grants}
			read := false
			reader := func(_ context.Context, username, node, service string, lines int64) ([]byte, error) {
				read = true
				if username != "system:serviceaccount:kubescope-users:u-"+user1 || node != "n1" || service != "kubelet" || lines != 100 {
					t.Errorf("읽은 것 %s %s %s %d", username, node, service, lines)
				}
				return []byte(tc.text), tc.err
			}
			log := slog.New(slog.NewTextHandler(io.Discard, nil))
			srv := New(f, nil, nil, nil, nil, nil, nil, "default", "kubescope-users", log).WithNodeLogs(reader)
			mux := http.NewServeMux()
			srv.Routes(mux)
			req := httptest.NewRequest("POST", Path+"nodes/logs", strings.NewReader(tc.body))
			req.Header.Set("Origin", origin)
			req.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "s"})
			w := httptest.NewRecorder()
			auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, f, log).Protect(mux).ServeHTTP(w, req)
			if w.Code != tc.status {
				t.Fatalf("응답 %d, 기대 %d: %s", w.Code, tc.status, w.Body)
			}
			if read != tc.read {
				t.Errorf("읽었나 %v", read)
			}
			if got, want := strings.Join(f.audits, ","), strings.Join(tc.audits, ","); got != want {
				t.Errorf("감사 기록 %q, 기대 %q", got, want)
			}
			if strings.Contains(w.Body.String(), "SECRET") {
				t.Errorf("오류 내용이 나왔다: %s", w.Body)
			}
			if tc.status == 200 {
				var out nodeLogOutput
				if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || len(out.Text) > maxLogBytes || out.Truncated != (len(tc.text) > maxLogBytes) {
					t.Errorf("%v %d %v", err, len(out.Text), out.Truncated)
				}
			}
		})
	}
}

// 실제 요청은 사용자를 대신해 노드 로그 조회 경로만 부른다.
func TestImpersonateNodeLogs(t *testing.T) {
	var got string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		got = r.Method + " " + r.URL.Path + "?query=" + q.Get("query") + "&tailLines=" + q.Get("tailLines") + " " + r.Header.Get("Impersonate-User")
		_, _ = w.Write([]byte("log"))
	}))
	defer srv.Close()
	text, err := ImpersonateNodeLogs(&rest.Config{Host: srv.URL})(context.Background(), "someone", "n1", "kubelet", 50)
	if err != nil || string(text) != "log" {
		t.Fatal(text, err)
	}
	if want := "GET /api/v1/nodes/n1/proxy/logs/?query=kubelet&tailLines=50 someone"; got != want {
		t.Errorf("%q, 기대 %q", got, want)
	}
	if _, err := ImpersonateNodeLogs(&rest.Config{Host: srv.URL})(context.Background(), "", "n1", "kubelet", 50); err == nil {
		t.Error("대신하지 않고 요청했다")
	}
}
