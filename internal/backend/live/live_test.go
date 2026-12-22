package live

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	user1  = "11111111-1111-4111-8111-111111111111"
	user2  = "22222222-2222-4222-8222-222222222222"
	origin = "https://scope.example.com"
)

// fakeStore 는 세션, 계정, 권한과 감사 기록을 흉내 낸다.
type fakeStore struct {
	auth.Sessions
	session  error
	actor    store.Actor
	actorErr error
	grants   []access.Grant
	root     bool
	nodePods map[string][]store.ResourceRow
	auditErr error
	// auditFail 은 기록하지 못할 변경의 단계다.
	auditFail  string
	audits     []string
	owners     map[string][]string
	commands   []string // 터미널에서 기록한 줄
	commandErr error
	shellMu    sync.Mutex
	shells     map[string]*store.NodeShell // 노드 셸: id 로
	usedGrants map[string]bool
	closed     []string
}

func (f *fakeStore) GetSession(context.Context, []byte, time.Time) (store.Session, error) {
	return store.Session{Issuer: store.LocalIssuer, Subject: f.actor.ID}, f.session
}
func (f *fakeStore) ActorFor(context.Context, string, string) (store.Actor, error) {
	return f.actor, f.actorErr
}
func (f *fakeStore) LoadAccess(context.Context) (*access.State, error) {
	return access.NewState(time.Now(), []access.Unit{{ID: "top"}}, []access.User{{ID: f.actor.ID, Unit: "top", Root: f.root}}, nil, nil, f.grants), nil
}
func (f *fakeStore) AuditConfigRead(_ context.Context, who store.Actor, ns, name, key, reason string) error {
	f.audits = append(f.audits, strings.Join([]string{who.ID, ns, name, key, reason}, "|"))
	return f.auditErr
}

func (f *fakeStore) AuditCommand(_ context.Context, who store.Actor, ns, name, uid, container, session, line string, approx, cancelled bool) error {
	f.commands = append(f.commands, line)
	if f.commandErr != nil {
		return f.commandErr
	}
	return nil
}

func (f *fakeStore) AuditTerminalFlag(context.Context, store.Actor, store.TerminalFlag) error {
	return nil
}

func (f *fakeStore) AuditSecret(_ context.Context, who store.Actor, action, ns, name, key, reason string) error {
	f.audits = append(f.audits, strings.Join([]string{who.ID, action, ns, name, key, reason}, "|"))
	return f.auditErr
}

func (f *fakeStore) AuditLogRead(_ context.Context, who store.Actor, ns, name, uid, container string, _, follow bool, reason string) error {
	if follow {
		container += ":follow"
	}
	f.audits = append(f.audits, strings.Join([]string{who.ID, ns, name, uid, container, reason}, "|"))
	return f.auditErr
}
func (f *fakeStore) AuditYAMLRead(_ context.Context, who store.Actor, kind, ns, name, uid, reason string) error {
	f.audits = append(f.audits, strings.Join([]string{who.ID, kind, ns, name, uid, reason}, "|"))
	return f.auditErr
}
func (f *fakeStore) AuditConfigEdit(_ context.Context, _ store.Actor, _, _, _ string, _ bool, phase, reason string) error {
	return f.AuditChange(context.Background(), store.Actor{}, store.WorkloadChange{Phase: phase, Reason: reason})
}
func (f *fakeStore) AuditChange(_ context.Context, _ store.Actor, c store.WorkloadChange) error {
	f.audits = append(f.audits, c.Phase+"|"+c.Reason)
	if c.Phase == f.auditFail {
		return errors.New("db")
	}
	return f.auditErr
}
func (f *fakeStore) OpenNodeShell(_ context.Context, user, node, grant string, expires time.Time) (string, error) {
	f.shellMu.Lock()
	defer f.shellMu.Unlock()
	if f.shells == nil {
		f.usedGrants, f.shells = map[string]bool{}, map[string]*store.NodeShell{}
	}
	if grant != "" && f.usedGrants[grant] {
		return "", store.ErrUsed
	}
	f.usedGrants[grant] = grant != ""
	id := fmt.Sprintf("shell-%d", len(f.shells)+1)
	f.shells[id] = &store.NodeShell{ID: id, User: user, Node: node, Expires: expires}
	return id, nil
}
func (f *fakeStore) SetNodeShellPod(_ context.Context, id, pod, uid string) error {
	f.shellMu.Lock()
	defer f.shellMu.Unlock()
	f.shells[id].Pod, f.shells[id].PodUID = pod, uid
	return nil
}
func (f *fakeStore) CloseNodeShell(_ context.Context, id string) error {
	f.shellMu.Lock()
	defer f.shellMu.Unlock()
	f.closed = append(f.closed, id)
	delete(f.shells, id)
	return nil
}
func (f *fakeStore) OpenNodeShellByPod(_ context.Context, pod string) (store.NodeShell, error) {
	f.shellMu.Lock()
	defer f.shellMu.Unlock()
	for _, s := range f.shells {
		if s.Pod == pod && pod != "" && time.Now().Before(s.Expires) {
			return *s, nil
		}
	}
	return store.NodeShell{}, store.ErrNotFound
}
func (f *fakeStore) AuditNodeShell(_ context.Context, _ store.Actor, node, _, _, phase, reason string) error {
	f.shellMu.Lock()
	defer f.shellMu.Unlock()
	f.audits = append(f.audits, "node.shell|"+node+"|"+phase+"|"+reason)
	return f.auditErr
}
func (f *fakeStore) AuditNodeCommand(_ context.Context, _ store.Actor, node, _, line string, _, _ bool) error {
	f.shellMu.Lock()
	defer f.shellMu.Unlock()
	f.commands = append(f.commands, node+"|"+line)
	return f.commandErr
}

func (f *fakeStore) AuditTerminalSession(_ context.Context, _ store.Actor, _, pod, phase, reason string) error {
	f.shellMu.Lock()
	defer f.shellMu.Unlock()
	f.audits = append(f.audits, "terminal.session|"+pod+"|"+phase+"|"+reason)
	return f.auditErr
}
func (f *fakeStore) AuditTerminalCommand(_ context.Context, _ store.Actor, _, line string, _, _ bool) error {
	f.shellMu.Lock()
	defer f.shellMu.Unlock()
	f.commands = append(f.commands, "kubectl|"+line)
	return f.commandErr
}
func (f *fakeStore) AuditTerminalAPI(_ context.Context, _ store.Actor, a store.TerminalAPI) error {
	f.shellMu.Lock()
	defer f.shellMu.Unlock()
	outcome := "allowed"
	if a.Denied {
		outcome = "denied"
	}
	f.audits = append(f.audits, "terminal.api|"+a.Method+"|"+a.Path+"|"+outcome)
	return f.auditErr
}

func (f *fakeStore) AuditNodeLogs(_ context.Context, _ store.Actor, node, service, reason string) error {
	f.audits = append(f.audits, "node.logs|"+node+"|"+service+"|"+reason)
	return f.auditErr
}

func (f *fakeStore) PodsOnNode(_ context.Context, _, node string) ([]store.ResourceRow, error) {
	return f.nodePods[node], nil
}

func (f *fakeStore) OwnerScopes(_ context.Context, _, uid string) ([]string, error) {
	return f.owners[uid], nil
}

func grant(p access.Permission, sc access.Scope) access.Grant {
	return access.Grant{ID: "g", User: user1, Permission: p, Scope: sc}
}

func TestConfigValue(t *testing.T) {
	cm := access.Scope{Namespace: "shop", Resource: "configmaps", Name: "conf", Key: "open"}
	owned := cm
	owned.Name, owned.Owner = "", "apps/deployments/web"
	values := []access.Grant{grant(access.ConfigValues, cm)}
	gr := schema.GroupResource{Resource: "configmaps"}
	const body = `{"namespace":"shop","name":"conf","key":"open"}`
	cases := []struct {
		name   string
		edit   func(f *fakeStore)
		grants []access.Grant
		body   string
		origin string
		kube   error
		status int
		read   bool   // API 서버까지 갔나
		audit  string // 감사 기록의 이유. "-" 이면 기록이 없다
	}{
		{name: "둘 다 허용", grants: values, status: 200, read: true, audit: ""},
		{name: "최고 관리자도 사용자 신원으로 읽는다", edit: func(f *fakeStore) { f.root = true }, status: 200, read: true, audit: ""},
		{name: "최고 관리자도 RBAC 이 막으면 볼 수 없다", edit: func(f *fakeStore) { f.root = true }, kube: apierrors.NewForbidden(gr, "conf", errors.New("SECRET")), status: 403, read: true, audit: "kubernetes_forbidden"},
		{name: "권한 없음", status: 404, audit: "not_found"},
		{name: "키 이름만 볼 수 있다", grants: []access.Grant{grant(access.ConfigKeys, cm)}, status: 403, audit: "forbidden"},
		{name: "다른 키", grants: values, body: `{"namespace":"shop","name":"conf","key":"closed"}`, status: 404, audit: "not_found"},
		{name: "다른 네임스페이스", grants: values, body: `{"namespace":"bank","name":"conf","key":"open"}`, status: 404, audit: "not_found"},
		{name: "워크로드로 정한 권한", grants: []access.Grant{grant(access.ConfigValues, owned)}, status: 404, audit: "not_found"},
		{name: "RBAC 거부", grants: values, kube: apierrors.NewForbidden(gr, "conf", errors.New("SECRET")), status: 403, read: true, audit: "kubernetes_forbidden"},
		{name: "없는 ConfigMap", grants: values, kube: apierrors.NewNotFound(gr, "conf"), status: 404, read: true, audit: "-"},
		{name: "API 서버 오류", grants: values, kube: errors.New("SECRET"), status: 502, read: true, audit: "-"},
		{name: "감사 기록 실패", grants: values, edit: func(f *fakeStore) { f.auditErr = errors.New("db") }, status: 500, read: true, audit: ""},
		{name: "거부를 기록하지 못함", edit: func(f *fakeStore) { f.auditErr = errors.New("db") }, status: 500, audit: "not_found"},
		{name: "이름에 *", grants: values, body: `{"namespace":"shop","name":"*","key":"open"}`, status: 400, audit: "-"},
		{name: "키에 *", grants: values, body: `{"namespace":"shop","name":"conf","key":"*"}`, status: 400, audit: "-"},
		{name: "경로를 벗어나는 이름", grants: values, body: `{"namespace":"shop","name":"../secrets/x","key":"open"}`, status: 400, audit: "-"},
		{name: "모르는 필드", grants: values, body: `{"namespace":"shop","name":"conf","key":"open","user":"x"}`, status: 400, audit: "-"},
		{name: "다른 사이트의 요청", grants: values, origin: "https://evil.example.com", status: 403, audit: "-"},
		{name: "로그인하지 않음", grants: values, edit: func(f *fakeStore) { f.session = store.ErrNotFound }, status: 401, audit: "-"},
		{name: "등록되지 않았거나 사용 중지", grants: values, edit: func(f *fakeStore) { f.actorErr = store.ErrNotFound }, status: 403, audit: "-"},
		{name: "신원을 만들 수 없는 ID", edit: func(f *fakeStore) { f.actor.ID, f.root = "x:y", true }, status: 500, audit: "-"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := &fakeStore{actor: store.Actor{ID: user1, Name: "u"}, grants: c.grants}
			if c.edit != nil {
				c.edit(f)
			}
			read := ""
			get := func(_ context.Context, username, ns, name string) (*corev1.ConfigMap, error) {
				read = username + " " + ns + "/" + name
				if c.kube != nil {
					return nil, c.kube
				}
				return &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{ResourceVersion: "7"}, Data: map[string]string{"open": "VALUE", "closed": "OTHER"}}, nil
			}
			var logs bytes.Buffer
			log := slog.New(slog.NewTextHandler(&logs, nil))
			mux := http.NewServeMux()
			New(f, get, nil, nil, nil, nil, nil, "default", "kubescope-users", log).Routes(mux)
			h := auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, f, log).Protect(mux)

			b, o := c.body, c.origin
			if b == "" {
				b = body
			}
			if o == "" {
				o = origin
			}
			r := httptest.NewRequest("POST", Path+"configmaps/value", strings.NewReader(b))
			r.Header.Set("Origin", o)
			r.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "s"})
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)

			if w.Code != c.status {
				t.Fatalf("응답 %d, 기대 %d: %s", w.Code, c.status, w.Body)
			}
			if got := strings.Contains(w.Body.String(), "VALUE"); got != (c.status == 200) {
				t.Errorf("값이 응답에 있나 %v: %s", got, w.Body)
			}
			if all := w.Body.String() + logs.String(); strings.Contains(all, "OTHER") || strings.Contains(all, "SECRET") || strings.Contains(logs.String(), "VALUE") {
				t.Errorf("다른 키나 오류의 내용이 나왔다: %s %s", w.Body, logs.String())
			}
			if (read != "") != c.read || c.read && read != "system:serviceaccount:kubescope-users:u-"+user1+" shop/conf" {
				t.Errorf("API 서버 요청: %q", read)
			}
			if c.status == 200 && w.Header().Get("Cache-Control") != "no-store" {
				t.Error("응답을 저장할 수 있다")
			}
			if c.audit == "-" {
				if len(f.audits) != 0 {
					t.Errorf("감사 기록: %v", f.audits)
				}
			} else if len(f.audits) != 1 || !strings.HasSuffix(f.audits[0], "|"+c.audit) || !strings.HasPrefix(f.audits[0], user1+"|") || strings.Contains(f.audits[0], "VALUE") {
				t.Errorf("감사 기록: %v, 기대 %q", f.audits, c.audit)
			}
		})
	}
}

func TestImpersonateNeedsUser(t *testing.T) {
	if _, err := Impersonate(&rest.Config{})(context.Background(), "", "a", "b"); err == nil {
		t.Error("대신하지 않고 요청했다")
	}
}

// 실제 API 서버에서 사용자를 대신한다. 임시 API 서버에만 쓴다. 토큰의 주인은 ks-users 의 ServiceAccount 를 대신할 권한만 갖고,
// user1 의 신원에는 shop 의 ConfigMap 을 읽는 권한만 있어야 한다. shop 과 bank 에 c1(open=VALUE)이 있다.
func TestImpersonateReal(t *testing.T) {
	server, token := os.Getenv("KUBESCOPE_TEST_KUBE_SERVER"), os.Getenv("KUBESCOPE_TEST_KUBE_TOKEN")
	if server == "" || token == "" {
		t.Skip("KUBESCOPE_TEST_KUBE_SERVER, KUBESCOPE_TEST_KUBE_TOKEN 이 없다")
	}
	if !strings.HasPrefix(server, "https://127.0.0.1:") {
		t.Fatal("로컬의 임시 API 서버에서만 돌린다")
	}
	get := Impersonate(&rest.Config{Host: server, BearerToken: token, TLSClientConfig: rest.TLSClientConfig{Insecure: true}})
	name := func(id string) string { n, _ := kubeid.Username("ks-users", id); return n }
	for _, c := range []struct {
		what, user, ns string
		ok             bool
	}{
		{"바인딩이 있는 네임스페이스", name(user1), "shop", true},
		{"바인딩이 없는 네임스페이스", name(user1), "bank", false},
		{"바인딩이 없는 사용자", name(user2), "shop", false},
		{"관리자", "system:admin", "shop", false},
		{"다른 네임스페이스의 ServiceAccount", "system:serviceaccount:bank:powerful", "bank", false},
	} {
		cm, err := get(context.Background(), c.user, c.ns, "c1")
		if c.ok && (err != nil || cm.Data["open"] != "VALUE") || !c.ok && !apierrors.IsForbidden(err) {
			t.Errorf("%s: %v", c.what, err)
		}
	}
}
