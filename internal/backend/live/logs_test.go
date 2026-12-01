package live

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type fakePods struct {
	uids           []string // 부를 때마다 하나씩
	uidErr, logErr error
	text           string
	users          []string
	read           bool
}

func (p *fakePods) UID(_ context.Context, username, _, _ string) (string, error) {
	p.users = append(p.users, username)
	if p.uidErr != nil {
		return "", p.uidErr
	}
	uid := p.uids[0]
	if len(p.uids) > 1 {
		p.uids = p.uids[1:]
	}
	return uid, nil
}

func (p *fakePods) Logs(_ context.Context, username, _, _ string, _ LogOptions) ([]byte, error) {
	p.users, p.read = append(p.users, username), true
	return []byte(p.text), p.logErr
}

func (p *fakePods) CanReadLogs(context.Context, string, string, string) (bool, error) {
	return false, errors.New("한 번 읽을 때는 부르지 않는다")
}

func (p *fakePods) Follow(context.Context, string, string, string, LogOptions) (io.ReadCloser, error) {
	return nil, errors.New("한 번 읽을 때는 부르지 않는다")
}

func TestPodLogs(t *testing.T) {
	pod := access.Scope{Namespace: "shop", Resource: "pods", Name: "web-1"}
	owned := access.Scope{Namespace: "shop", Resource: "pods", Owner: "apps/deployments/web"}
	logs, byOwner := []access.Grant{grant(access.PodLogs, pod)}, []access.Grant{grant(access.PodLogs, owned)}
	forbidden := apierrors.NewForbidden(schema.GroupResource{Resource: "pods"}, "web-1", errors.New("SECRET"))
	const body = `{"namespace":"shop","name":"web-1","uid":"p1","container":"app"}`
	cases := []struct {
		name   string
		edit   func(f *fakeStore, p *fakePods)
		grants []access.Grant
		body   string
		origin string
		status int
		read   bool   // 로그까지 읽었나
		audit  string // "-" 이면 기록이 없다
	}{
		{name: "둘 다 허용", grants: logs, status: 200, read: true},
		{name: "최고 관리자", edit: func(f *fakeStore, _ *fakePods) { f.root = true }, status: 200, read: true},
		{name: "최고 관리자도 RBAC 을 따른다", edit: func(f *fakeStore, p *fakePods) { f.root, p.uidErr = true, forbidden }, status: 403, audit: "kubernetes_forbidden"},
		{name: "Pod 는 볼 수 있지만 로그는 RBAC 이 막는다", grants: logs, edit: func(_ *fakeStore, p *fakePods) { p.logErr = forbidden }, status: 403, read: true, audit: "kubernetes_forbidden"},
		{name: "워크로드로 정한 권한", grants: byOwner, status: 200, read: true},
		{name: "다른 워크로드가 만든 Pod", grants: byOwner, edit: func(f *fakeStore, _ *fakePods) { f.owners["p1"] = []string{"apps/deployments/api"} }, status: 404, audit: "not_found"},
		{name: "권한이 있는 Pod 의 UID 로 다른 Pod 를 요청", grants: byOwner, body: strings.Replace(body, "web-1", "api-1", 1), edit: func(_ *fakeStore, p *fakePods) { p.uids = []string{"p2"} }, status: 404, audit: "-"},
		{name: "다시 만들어진 Pod", grants: logs, edit: func(_ *fakeStore, p *fakePods) { p.uids = []string{"p2"} }, status: 404, audit: "-"},
		{name: "읽는 동안 다시 만들어진 Pod", grants: logs, edit: func(_ *fakeStore, p *fakePods) { p.uids = []string{"p1", "p2"} }, status: 404, read: true, audit: "-"},
		{name: "권한 없음", status: 404, audit: "not_found"},
		{name: "보기만 할 수 있다", grants: []access.Grant{grant(access.ResourceView, pod)}, status: 403, audit: "forbidden"},
		{name: "다른 네임스페이스", grants: logs, body: strings.Replace(body, "shop", "bank", 1), status: 404, audit: "not_found"},
		{name: "읽을 로그가 없다", grants: logs, edit: func(_ *fakeStore, p *fakePods) { p.logErr = apierrors.NewBadRequest("SECRET") }, status: 409, read: true, audit: "-"},
		{name: "API 서버 오류", grants: logs, edit: func(_ *fakeStore, p *fakePods) { p.logErr = errors.New("SECRET") }, status: 502, read: true, audit: "-"},
		{name: "감사 기록 실패", grants: logs, edit: func(f *fakeStore, _ *fakePods) { f.auditErr = errors.New("db") }, status: 500, read: true},
		{name: "이름에 *", grants: logs, body: strings.Replace(body, "web-1", "*", 1), status: 400, audit: "-"},
		{name: "컨테이너 없음", grants: logs, body: `{"namespace":"shop","name":"web-1","uid":"p1"}`, status: 400, audit: "-"},
		{name: "너무 많은 줄", grants: logs, body: strings.Replace(body, "{", `{"lines":2001,`, 1), status: 400, audit: "-"},
		{name: "모르는 필드", grants: logs, body: strings.Replace(body, "{", `{"user":"x",`, 1), status: 400, audit: "-"},
		{name: "다른 사이트의 요청", grants: logs, origin: "https://evil.example.com", status: 403, audit: "-"},
		{name: "로그인하지 않음", grants: logs, edit: func(f *fakeStore, _ *fakePods) { f.session = store.ErrNotFound }, status: 401, audit: "-"},
		{name: "등록되지 않았거나 사용 중지", grants: logs, edit: func(f *fakeStore, _ *fakePods) { f.actorErr = store.ErrNotFound }, status: 403, audit: "-"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := &fakeStore{actor: store.Actor{ID: user1, Name: "u"}, grants: c.grants, owners: map[string][]string{"p1": {"apps/replicasets/web-x", "apps/deployments/web"}}}
			p := &fakePods{uids: []string{"p1"}, text: "VALUE"}
			if c.edit != nil {
				c.edit(f, p)
			}
			w, out := callLogs(f, p, c.body, body, c.origin)
			if w.Code != c.status {
				t.Fatalf("응답 %d, 기대 %d: %s", w.Code, c.status, w.Body)
			}
			if got := strings.Contains(w.Body.String(), "VALUE"); got != (c.status == 200) {
				t.Errorf("로그가 응답에 있나 %v: %s", got, w.Body)
			}
			if strings.Contains(w.Body.String()+out, "SECRET") || strings.Contains(out, "VALUE") {
				t.Errorf("오류나 로그의 내용이 나왔다: %s %s", w.Body, out)
			}
			if p.read != c.read {
				t.Errorf("로그를 읽었나 %v, 기대 %v", p.read, c.read)
			}
			for _, u := range p.users {
				if u != "system:serviceaccount:kubescope-users:u-"+user1 {
					t.Errorf("다른 신원으로 읽었다: %s", u)
				}
			}
			if c.status == 200 && w.Header().Get("Cache-Control") != "no-store" {
				t.Error("응답을 저장할 수 있다")
			}
			if c.audit == "-" {
				if len(f.audits) != 0 {
					t.Errorf("감사 기록: %v", f.audits)
				}
			} else if len(f.audits) != 1 || !strings.HasSuffix(f.audits[0], "|"+c.audit) || strings.Contains(f.audits[0], "VALUE") {
				t.Errorf("감사 기록: %v, 기대 %q", f.audits, c.audit)
			}
		})
	}
}

func TestPodLogsTruncated(t *testing.T) {
	f := &fakeStore{actor: store.Actor{ID: user1}, root: true}
	w, _ := callLogs(f, &fakePods{uids: []string{"p1"}, text: strings.Repeat("a", maxLogBytes+1)}, "", `{"namespace":"shop","name":"web-1","uid":"p1","container":"app"}`, "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"truncated":true`) || strings.Count(w.Body.String(), "a") > maxLogBytes+10 {
		t.Errorf("응답 %d, %d바이트", w.Code, w.Body.Len())
	}
}

func TestImpersonatePodsNeedsUser(t *testing.T) {
	p := ImpersonatePods(&rest.Config{})
	if _, err := p.UID(context.Background(), "", "a", "b"); err == nil {
		t.Error("대신하지 않고 Pod 를 읽었다")
	}
	if _, err := p.Logs(context.Background(), "", "a", "b", LogOptions{}); err == nil {
		t.Error("대신하지 않고 로그를 읽었다")
	}
}

// callLogs 는 로그인 확인까지 거쳐 요청하고, 응답과 프로그램 로그를 준다.
func callLogs(f *fakeStore, p Pods, body, fallback, from string) (*httptest.ResponseRecorder, string) {
	if body == "" {
		body = fallback
	}
	if from == "" {
		from = origin
	}
	var out bytes.Buffer
	log := slog.New(slog.NewTextHandler(&out, nil))
	mux := http.NewServeMux()
	New(f, nil, p, nil, nil, nil, nil, "default", "kubescope-users", log).Routes(mux)
	r := httptest.NewRequest("POST", Path+"pods/logs", strings.NewReader(body))
	r.Header.Set("Origin", from)
	r.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "s"})
	w := httptest.NewRecorder()
	auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, f, log).Protect(mux).ServeHTTP(w, r)
	return w, out.String()
}
