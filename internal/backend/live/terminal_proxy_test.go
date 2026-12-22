package live

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"

	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestParseAPI(t *testing.T) {
	cases := []struct {
		method, path, query string
		want                apiRequest
	}{
		{"GET", "/api/v1/namespaces/demo/pods", "", apiRequest{resource: true, verb: "list", ns: "demo", version: "v1", res: "pods"}},
		{"GET", "/api/v1/namespaces/demo/pods", "watch=true", apiRequest{resource: true, verb: "watch", ns: "demo", version: "v1", res: "pods"}},
		{"GET", "/api/v1/pods", "", apiRequest{resource: true, verb: "list", version: "v1", res: "pods"}},
		{"POST", "/api/v1/namespaces/demo/pods/web/exec", "command=sh", apiRequest{resource: true, verb: "create", ns: "demo", version: "v1", res: "pods", name: "web", sub: "exec"}},
		{"PATCH", "/apis/apps/v1/namespaces/demo/deployments/web/scale", "", apiRequest{resource: true, verb: "patch", ns: "demo", group: "apps", version: "v1", res: "deployments", name: "web", sub: "scale"}},
		{"GET", "/api/v1/namespaces/demo", "", apiRequest{resource: true, verb: "get", version: "v1", res: "namespaces", name: "demo"}},
		{"PUT", "/api/v1/namespaces/demo/finalize", "", apiRequest{resource: true, verb: "update", version: "v1", res: "namespaces", name: "demo", sub: "finalize"}},
		{"GET", "/api/v1/nodes/n1/proxy/logs/", "", apiRequest{resource: true, verb: "get", version: "v1", res: "nodes", name: "n1", sub: "proxy"}},
		{"DELETE", "/api/v1/namespaces/demo/pods", "", apiRequest{resource: true, verb: "deletecollection", ns: "demo", version: "v1", res: "pods"}},
		{"GET", "/apis/apps/v1", "", apiRequest{version: "v1", group: "apps"}},
		{"GET", "/healthz", "", apiRequest{}},
	}
	for _, c := range cases {
		q, _ := url.ParseQuery(c.query)
		got := parseAPI(c.method, c.path, q)
		c.want.path = c.path
		if got != c.want {
			t.Errorf("%s %s: %+v, want %+v", c.method, c.path, got, c.want)
		}
	}
}

func TestDiscoveryPath(t *testing.T) {
	for _, p := range []string{"/api", "/apis", "/api/v1", "/apis/apps", "/apis/apps/v1", "/version", "/openapi/v3/apis/apps/v1"} {
		if !discoveryPath(p) {
			t.Errorf("%s 는 탐색이다", p)
		}
	}
	for _, p := range []string{"/healthz", "/metrics", "/logs/kube-apiserver.log", "/livez"} {
		if discoveryPath(p) {
			t.Errorf("%s 는 탐색이 아니다", p)
		}
	}
}

func TestRestartAndCordonPatches(t *testing.T) {
	if !restartOnly([]byte(`{"spec":{"template":{"metadata":{"annotations":{"kubectl.kubernetes.io/restartedAt":"2026-12-23T10:00:00+09:00"}}}}}`)) {
		t.Error("rollout restart 패치")
	}
	if restartOnly([]byte(`{"spec":{"template":{"metadata":{"annotations":{"kubectl.kubernetes.io/restartedAt":"x"}},"spec":{"containers":[{"name":"a","image":"evil"}]}}}}`)) {
		t.Error("이미지를 함께 바꾸면 재시작이 아니다")
	}
	for _, b := range []string{`{"spec":{"unschedulable":true}}`, `{"spec":{"unschedulable":null}}`} {
		if !cordonOnly([]byte(b)) {
			t.Errorf("cordon 패치: %s", b)
		}
	}
	if cordonOnly([]byte(`{"spec":{"unschedulable":true,"taints":[]}}`)) || cordonOnly([]byte(`{"metadata":{"labels":{"a":"b"}},"spec":{"unschedulable":true}}`)) {
		t.Error("다른 것을 함께 바꾸면 cordon 이 아니다")
	}
}

// proxyFixture 는 API 서버 대신 받은 요청을 적는 서버와 프록시다.
type proxyFixture struct {
	p    *TerminalProxy
	st   *fakeStore
	key  string
	mu   sync.Mutex
	got  []string
	hdrs []http.Header
}

func newProxyFixture(t *testing.T, grants ...access.Grant) *proxyFixture {
	t.Helper()
	for i := range grants {
		grants[i].ID = fmt.Sprintf("g%d", i) // 같은 ID 면 하나만 남는다
	}
	f := &proxyFixture{st: &fakeStore{actor: store.Actor{ID: user1}, grants: grants}}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.got = append(f.got, r.Method+" "+r.URL.Path)
		f.hdrs = append(f.hdrs, r.Header.Clone())
		f.mu.Unlock()
		_, _ = io.WriteString(w, `{"kind":"Status","status":"Success"}`)
	}))
	t.Cleanup(api.Close)
	u, _ := url.Parse(api.URL)
	clusterScoped := map[string]bool{"nodes": true, "namespaces": true, "clusterroles": true}
	f.p = &TerminalProxy{base: &rest.Config{Host: api.URL}, store: f.st, log: slog.New(slog.NewTextHandler(io.Discard, nil)), sessions: map[string]*termSession{},
		namespaced: func(_, _, resource string) (bool, error) { return !clusterScoped[resource], nil },
		forward: func(_ *rest.Config, username string) (http.RoundTripper, *url.URL, error) {
			return roundTripFunc(func(r *http.Request) (*http.Response, error) {
				r.Header.Set("Impersonate-User", username) // client-go 의 대신하기와 같다
				return http.DefaultTransport.RoundTrip(r)
			}), u, nil
		},
		owners: func(context.Context, *termSession, apiRequest) ([]string, error) { return nil, nil },
	}
	key, err := f.p.add(f.st.actor, "system:serviceaccount:kubescope-users:u-u1", "term1")
	if err != nil {
		t.Fatal(err)
	}
	f.key = key
	return f
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func (f *proxyFixture) do(method, path, body string, hdr ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Authorization", "Bearer "+f.key)
	for i := 0; i+1 < len(hdr); i += 2 {
		r.Header.Set(hdr[i], hdr[i+1])
	}
	w := httptest.NewRecorder()
	f.p.ServeHTTP(w, r)
	return w
}

func termGrant(ns string) access.Grant {
	return grant(access.TerminalKubectl, access.Scope{Resource: "namespaces", Name: ns})
}

func TestTerminalProxyChecksPermissions(t *testing.T) {
	demoAll := func(p access.Permission) access.Grant {
		return grant(p, access.Scope{Namespace: "demo", Resource: access.Any, Group: access.Any, Name: access.Any})
	}
	cases := []struct {
		name     string
		grants   []access.Grant
		method   string
		path     string
		body     string
		status   int
		audit    string // 기록에 남아야 하는 것 (비면 남지 않아야 한다)
		contains string
	}{
		{"탐색은 터미널 권한만 있으면", []access.Grant{termGrant("demo")}, "GET", "/apis/apps/v1", "", 200, "", ""},
		{"목록: YAML 보기 전부", []access.Grant{termGrant("demo"), demoAll(access.ResourceYAML)}, "GET", "/api/v1/namespaces/demo/pods", "", 200, "", ""},
		{"목록: 터미널 권한이 없는 네임스페이스", []access.Grant{termGrant("demo"), grant(access.ResourceYAML, access.Scope{Namespace: access.Any, Group: access.Any, Resource: access.Any, Name: access.Any})}, "GET", "/api/v1/namespaces/shop/pods", "", 403, "denied", "shop"},
		{"모든 네임스페이스는 터미널 권한 * 가 있어야", []access.Grant{termGrant("demo"), demoAll(access.ResourceYAML)}, "GET", "/api/v1/pods", "", 403, "denied", "-n"},
		{"이름 하나만 받았으면 목록은 막고", []access.Grant{termGrant("demo"), grant(access.ResourceYAML, access.Scope{Namespace: "demo", Resource: "pods", Name: "web-1"})}, "GET", "/api/v1/namespaces/demo/pods", "", 403, "denied", "하나씩"},
		{"그 이름은 본다", []access.Grant{termGrant("demo"), grant(access.ResourceYAML, access.Scope{Namespace: "demo", Resource: "pods", Name: "web-1"})}, "GET", "/api/v1/namespaces/demo/pods/web-1", "", 200, "", ""},
		{"Secret 은 막는다", []access.Grant{termGrant("*"), demoAll(access.SecretValues)}, "GET", "/api/v1/namespaces/demo/secrets", "", 403, "denied", "Secret"},
		{"노드 proxy 는 막는다", []access.Grant{termGrant("*"), grant(access.NodeLogs, access.Scope{Resource: "nodes", Name: access.Any})}, "GET", "/api/v1/nodes/n1/proxy/logs/", "", 403, "denied", "proxy"},
		{"토큰 발급은 막는다", []access.Grant{termGrant("demo"), demoAll(access.ResourceCreate)}, "POST", "/api/v1/namespaces/demo/serviceaccounts/default/token", "{}", 403, "denied", "토큰"},
		{"exec 는 터미널 접속 권한", []access.Grant{termGrant("demo"), demoAll(access.ResourceYAML)}, "POST", "/api/v1/namespaces/demo/pods/web-1/exec", "", 403, "denied", "터미널 접속"},
		{"exec 허용은 기록", []access.Grant{termGrant("demo"), grant(access.PodExec, access.Scope{Namespace: "demo", Resource: "pods", Name: "web-1"})}, "POST", "/api/v1/namespaces/demo/pods/web-1/exec", "", 200, "allowed", ""},
		{"logs 는 로그 보기", []access.Grant{termGrant("demo"), grant(access.PodLogs, access.Scope{Namespace: "demo", Resource: "pods", Name: "web-1"})}, "GET", "/api/v1/namespaces/demo/pods/web-1/log", "", 200, "allowed", ""},
		{"재시작 패치는 재시작 권한으로", []access.Grant{termGrant("demo"), grant(access.WorkloadRestart, access.Scope{Namespace: "demo", Group: "apps", Resource: "deployments", Name: "web"})}, "PATCH", "/apis/apps/v1/namespaces/demo/deployments/web",
			`{"spec":{"template":{"metadata":{"annotations":{"kubectl.kubernetes.io/restartedAt":"t"}}}}}`, 200, "allowed", ""},
		{"재시작 권한으로 이미지를 바꾸지 못한다", []access.Grant{termGrant("demo"), grant(access.WorkloadRestart, access.Scope{Namespace: "demo", Group: "apps", Resource: "deployments", Name: "web"})}, "PATCH", "/apis/apps/v1/namespaces/demo/deployments/web",
			`{"spec":{"template":{"spec":{"containers":[{"name":"a","image":"evil"}]}}}}`, 403, "denied", "YAML 수정"},
		{"크기 조정", []access.Grant{termGrant("demo"), grant(access.WorkloadScale, access.Scope{Namespace: "demo", Group: "apps", Resource: "deployments", Name: "web"})}, "PATCH", "/apis/apps/v1/namespaces/demo/deployments/web/scale", `{"spec":{"replicas":2}}`, 200, "allowed", ""},
		{"cordon 은 노드 배치 멈춤", []access.Grant{termGrant("*"), grant(access.NodeCordon, access.Scope{Resource: "nodes", Name: "n1"})}, "PATCH", "/api/v1/nodes/n1", `{"spec":{"unschedulable":true}}`, 200, "allowed", ""},
		{"만들기는 본문의 이름으로", []access.Grant{termGrant("demo"), grant(access.ResourceCreate, access.Scope{Namespace: "demo", Resource: "configmaps", Name: "app-*"})}, "POST", "/api/v1/namespaces/demo/configmaps", `{"metadata":{"name":"app-1"}}`, 200, "allowed", ""},
		{"만들기: 범위 밖 이름", []access.Grant{termGrant("demo"), grant(access.ResourceCreate, access.Scope{Namespace: "demo", Resource: "configmaps", Name: "app-*"})}, "POST", "/api/v1/namespaces/demo/configmaps", `{"metadata":{"name":"other"}}`, 403, "denied", "other"},
		{"삭제", []access.Grant{termGrant("demo"), demoAll(access.ResourceDelete)}, "DELETE", "/api/v1/namespaces/demo/pods/web-1", "", 200, "allowed", ""},
		{"비리소스 주소는 막는다", []access.Grant{termGrant("*")}, "GET", "/metrics", "", 403, "denied", "/metrics"},
		{"최고 관리자도 Secret 은 막는다", nil, "GET", "/api/v1/namespaces/demo/secrets/db", "", 403, "denied", "Secret"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := newProxyFixture(t, c.grants...)
			if c.grants == nil {
				f.st.root = true
			}
			w := f.do(c.method, c.path, c.body)
			if w.Code != c.status {
				t.Fatalf("상태 %d, 원하는 것 %d: %s", w.Code, c.status, w.Body.String())
			}
			if c.contains != "" && !strings.Contains(w.Body.String(), c.contains) {
				t.Errorf("까닭에 %q 가 없다: %s", c.contains, w.Body.String())
			}
			recorded := strings.Join(f.st.audits, "\n")
			if c.audit == "" && recorded != "" {
				t.Errorf("읽기는 기록하지 않는다: %s", recorded)
			}
			if c.audit != "" && !strings.Contains(recorded, "|"+c.audit) {
				t.Errorf("기록 %q 가 없다: %s", c.audit, recorded)
			}
			if forwarded := len(f.got) > 0; forwarded != (c.status == 200) {
				t.Errorf("보냈는가 %v (상태 %d)", forwarded, c.status)
			}
		})
	}
}

func TestTerminalProxySessionAndHeaders(t *testing.T) {
	f := newProxyFixture(t, termGrant("demo"), grant(access.ResourceYAML, access.Scope{Namespace: "demo", Group: access.Any, Resource: access.Any, Name: access.Any}))
	// 받은 대신하기 머리글은 지우고, 그 사람으로만 보낸다.
	w := f.do("GET", "/api/v1/namespaces/demo/pods", "", "Impersonate-User", "system:admin", "Impersonate-Group", "system:masters")
	if w.Code != 200 || len(f.hdrs) != 1 {
		t.Fatalf("상태 %d", w.Code)
	}
	if got := f.hdrs[0].Values("Impersonate-User"); len(got) != 1 || got[0] != "system:serviceaccount:kubescope-users:u-u1" {
		t.Errorf("대신하는 사람 %v", got)
	}
	if got := f.hdrs[0].Get("Impersonate-Group"); got != "" {
		t.Errorf("받은 그룹을 넘겼다: %s", got)
	}
	if got := f.hdrs[0].Get("Authorization"); strings.Contains(got, f.key) {
		t.Error("세션 키를 API 서버로 넘겼다")
	}
	// 키를 버리면 통하지 않는다.
	f.p.revoke(f.key)
	if w := f.do("GET", "/api/v1/namespaces/demo/pods", ""); w.Code != http.StatusUnauthorized {
		t.Errorf("버린 키: %d", w.Code)
	}
	r := httptest.NewRequest("GET", "/api/v1/namespaces/demo/pods", nil)
	w = httptest.NewRecorder()
	f.p.ServeHTTP(w, r)
	if w.Code != http.StatusUnauthorized {
		t.Errorf("키 없음: %d", w.Code)
	}
}

func TestTerminalProxyRefusesWhenAuditFails(t *testing.T) {
	f := newProxyFixture(t, termGrant("demo"), grant(access.ResourceDelete, access.Scope{Namespace: "demo", Group: access.Any, Resource: access.Any, Name: access.Any}))
	f.st.auditErr = io.ErrUnexpectedEOF
	if w := f.do("DELETE", "/api/v1/namespaces/demo/pods/web-1", ""); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("상태 %d", w.Code)
	}
	if len(f.got) != 0 {
		t.Error("기록하지 못한 요청을 보냈다")
	}
}

func TestTerminalProxyOwnerGrant(t *testing.T) {
	owner := grant(access.PodLogs, access.Scope{Namespace: "demo", Resource: "pods", Owner: "apps/deployments/web"})
	f := newProxyFixture(t, termGrant("demo"), owner)
	f.p.owners = func(_ context.Context, _ *termSession, req apiRequest) ([]string, error) {
		if req.name == "web-abc" {
			return []string{"apps/deployments/web"}, nil
		}
		return nil, nil
	}
	if w := f.do("GET", "/api/v1/namespaces/demo/pods/web-abc/log", ""); w.Code != 200 {
		t.Errorf("워크로드로 준 권한: %d %s", w.Code, w.Body.String())
	}
	if w := f.do("GET", "/api/v1/namespaces/demo/pods/db-0/log", ""); w.Code != 403 {
		t.Errorf("다른 워크로드의 Pod: %d", w.Code)
	}
}

func TestTerminalProxyEndsStreamsOnRevoke(t *testing.T) {
	f := newProxyFixture(t, termGrant("demo"), grant(access.ResourceYAML, access.Scope{Namespace: "demo", Group: access.Any, Resource: access.Any, Name: access.Any}))
	s := f.p.lookup(&http.Request{Header: http.Header{"Authorization": {"Bearer " + f.key}}})
	if s == nil {
		t.Fatal("세션이 없다")
	}
	f.p.revoke(f.key)
	select {
	case <-s.ctx.Done():
	default:
		t.Error("버린 세션의 요청이 끝나지 않는다")
	}
}

func TestKubeconfigHasOnlySessionKey(t *testing.T) {
	cfg, err := kubeconfig("https://live.kubescope.svc:8443", []byte("CA"), "kst_abc", "demo")
	if err != nil {
		t.Fatal(err)
	}
	s := string(cfg)
	for _, want := range []string{"server: https://live.kubescope.svc:8443", "token: kst_abc", "namespace: demo", "certificate-authority-data: Q0E="} {
		if !strings.Contains(s, want) {
			t.Errorf("%q 가 없다:\n%s", want, s)
		}
	}
}

func TestTerminalConfigValid(t *testing.T) {
	img := "docker.io/alpine/k8s:1.35.0@sha256:" + strings.Repeat("a", 64)
	ok := TerminalConfig{Image: img, Namespace: "kubescope-terminal", ProxyURL: "https://live.kubescope.svc:8443"}
	if !ok.Valid() {
		t.Error("올바른 설정")
	}
	for _, bad := range []TerminalConfig{
		{Image: "alpine/k8s:1.35.0", Namespace: ok.Namespace, ProxyURL: ok.ProxyURL},
		{Image: img, Namespace: ok.Namespace, ProxyURL: "http://live:8443"},
		{Image: img, Namespace: ok.Namespace, ProxyURL: "https://live:8443/x"},
		{Image: img, Namespace: "Bad_NS", ProxyURL: ok.ProxyURL},
	} {
		if bad.Valid() {
			t.Errorf("틀린 설정을 받았다: %+v", bad)
		}
	}
}
