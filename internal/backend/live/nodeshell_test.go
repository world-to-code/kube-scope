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
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/remotecommand"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const shellImage = "registry.example.com/busybox@sha256:" + "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

var shellConfig = NodeShellConfig{Image: shellImage, Namespace: "kubescope-breakglass"}

type fakeShellKube struct {
	mu      sync.Mutex
	stuck   bool
	created []*corev1.Pod
	deleted []string
	execs   []string
}

func (k *fakeShellKube) Create(_ context.Context, p *corev1.Pod) (*corev1.Pod, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	out := p.DeepCopy()
	out.UID = types.UID("pu-" + p.Name)
	k.created = append(k.created, out)
	return out, nil
}

func (k *fakeShellKube) Get(_ context.Context, name string) (*corev1.Pod, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	for _, p := range k.created {
		if p.Name == name {
			out := p.DeepCopy()
			out.Status.Phase = corev1.PodRunning
			if k.stuck {
				out.Status.Phase = corev1.PodFailed
			}
			return out, nil
		}
	}
	return nil, errors.New("없다")
}

func (k *fakeShellKube) List(context.Context) ([]corev1.Pod, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	var out []corev1.Pod
	for _, p := range k.created {
		out = append(out, *p)
	}
	return out, nil
}

func (k *fakeShellKube) Delete(_ context.Context, name, uid string) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.deleted = append(k.deleted, name+"|"+uid)
	return nil
}

func (k *fakeShellKube) Exec(ctx context.Context, name string, t Terminal) error {
	k.mu.Lock()
	k.execs = append(k.execs, name)
	k.mu.Unlock()
	if _, err := io.WriteString(t.Out, "\r\n"); err != nil {
		return err
	}
	buf := make([]byte, 1<<10)
	for {
		n, err := t.In.Read(buf)
		if err != nil {
			return ctx.Err()
		}
		if strings.Contains(string(buf[:n]), "exit") {
			return nil
		}
		if _, err := t.Out.Write(buf[:n]); err != nil {
			return err
		}
	}
}

func (k *fakeShellKube) gone() []string {
	k.mu.Lock()
	defer k.mu.Unlock()
	return append([]string(nil), k.deleted...)
}

type shellRun struct {
	store *fakeStore
	kube  *fakeShellKube
	srv   *Server
	http  *httptest.Server
	term  *term
}

func newShellRun(t *testing.T, root bool, grants ...access.Grant) *shellRun {
	t.Helper()
	w := &world{fakeStore: fakeStore{actor: store.Actor{ID: user1}, root: root, grants: grants}}
	tm := &term{world: w, got: make(chan string, 99), size: make(chan remotecommand.TerminalSize, 99), opened: make(chan struct{})}
	k := &fakeShellKube{}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	srv := New(tm, nil, w, nil, nil, nil, nil, "default", "kubescope-users", log).WithTerminals(tm, origin).WithNodeShell(shellConfig, k)
	srv.exec = execLimits{setup: 2 * time.Second, check: 50 * time.Millisecond, idle: 5 * time.Second, max: 8 * time.Second, write: time.Second, pong: 3 * time.Second, bytes: 1 << 20}
	mux := http.NewServeMux()
	srv.Routes(mux)
	h := httptest.NewServer(auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, tm, log).Protect(mux))
	t.Cleanup(func() { srv.Stop(); h.Close() })
	return &shellRun{store: &w.fakeStore, kube: k, srv: srv, http: h, term: tm}
}

func (r *shellRun) open(t *testing.T, node string) (int, nodeShellOutput, string) {
	t.Helper()
	req, _ := http.NewRequest("POST", r.http.URL+Path+"nodes/shell", strings.NewReader(`{"name":"`+node+`"}`))
	req.Header.Set("Origin", origin)
	req.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "s"})
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	raw, _ := io.ReadAll(res.Body)
	var out nodeShellOutput
	_ = json.Unmarshal(raw, &out)
	return res.StatusCode, out, string(raw)
}

func shellGrant(id string, minutes int) access.Grant {
	g := grant(access.NodeShell, access.Scope{Resource: "nodes", Name: "n1"})
	g.ID, g.Expires = id, time.Now().Add(time.Duration(minutes)*time.Minute)
	return g
}

func TestNodeShellOpen(t *testing.T) {
	r := newShellRun(t, false, shellGrant("g1", 20))
	code, out, raw := r.open(t, "n1")
	if code != 200 || out.Namespace != "kubescope-breakglass" || out.Container != "shell" || out.UID == "" {
		t.Fatalf("%d %s", code, raw)
	}
	if d := time.Until(out.Expires); d < 19*time.Minute || d > 20*time.Minute {
		t.Errorf("만료는 승인을 따른다: %v", d)
	}
	p := r.kube.created[0]
	c := p.Spec.Containers[0]
	if p.Spec.NodeName != "n1" || !p.Spec.HostPID || c.SecurityContext == nil || !*c.SecurityContext.Privileged || c.Image != shellImage ||
		p.Namespace != "kubescope-breakglass" || p.Spec.ActiveDeadlineSeconds == nil || *p.Spec.ActiveDeadlineSeconds > 21*60 || *p.Spec.AutomountServiceAccountToken {
		t.Errorf("Pod %+v", p.Spec)
	}
	if got := strings.Join(r.store.audits, ","); got != "node.shell|n1|started|" {
		t.Errorf("기록 %q", got)
	}
	// 승인 하나로 한 번만
	if code, _, raw := r.open(t, "n1"); code != 409 || !strings.Contains(raw, `"used"`) {
		t.Errorf("두 번째 %d %s", code, raw)
	}
}

func TestNodeShellRefused(t *testing.T) {
	view := grant(access.ResourceView, access.Scope{Resource: "nodes", Name: "n1"})
	for _, tc := range []struct {
		name   string
		grants []access.Grant
		node   string
		code   int
		audit  string
	}{
		{"승인이 없다", []access.Grant{view}, "n1", 403, "node.shell|n1|denied|forbidden"},
		{"보이지 않는 노드", nil, "n1", 404, "node.shell|n1|denied|not_found"},
		{"다른 노드의 승인", []access.Grant{shellGrant("g1", 20)}, "n2", 404, "node.shell|n2|denied|not_found"},
		{"이름이 틀렸다", []access.Grant{shellGrant("g1", 20)}, "../x", 400, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newShellRun(t, false, tc.grants...)
			if code, _, raw := r.open(t, tc.node); code != tc.code {
				t.Errorf("%d %s", code, raw)
			}
			if got := strings.Join(r.store.audits, ","); got != tc.audit {
				t.Errorf("기록 %q", got)
			}
			if len(r.kube.created) != 0 {
				t.Error("Pod 를 띄웠다")
			}
		})
	}
}

func TestNodeShellRootAndStuck(t *testing.T) {
	r := newShellRun(t, true)
	code, out, _ := r.open(t, "n1")
	if d := time.Until(out.Expires); code != 200 || d < 29*time.Minute || d > 30*time.Minute {
		t.Errorf("최고 관리자 %d %v", code, d)
	}
	r = newShellRun(t, false, shellGrant("g1", 20))
	r.kube.stuck = true
	if code, _, raw := r.open(t, "n1"); code != 409 || !strings.Contains(raw, "not_started") {
		t.Errorf("뜨지 않은 Pod %d %s", code, raw)
	}
	if got := r.kube.gone(); len(got) != 1 {
		t.Errorf("뜨지 않은 Pod 를 지워야 한다: %v", got)
	}
	if len(r.store.closed) != 1 {
		t.Errorf("셸을 닫아야 한다: %v", r.store.closed)
	}
	if got := strings.Join(r.store.audits, ","); got != "node.shell|n1|started|,node.shell|n1|failed|not_started" {
		t.Errorf("기록 %q", got)
	}
}

func TestNodeShellOff(t *testing.T) {
	for _, cfg := range []NodeShellConfig{{Image: "busybox:1.37", Namespace: "kubescope-breakglass"}, {Image: shellImage, Namespace: "Bad_NS"}} {
		srv := New(&fakeStore{}, nil, nil, nil, nil, nil, nil, "default", "kubescope-users", slog.New(slog.NewTextHandler(io.Discard, nil))).WithNodeShell(cfg, &fakeShellKube{})
		if srv.nodeShell != nil {
			t.Errorf("켜면 안 된다: %+v", cfg)
		}
	}
}

// 셸은 연 사람만 그 Pod 로 열고, 친 명령을 남기고, 끝나면 Pod 를 지우고 닫는다.
func TestNodeShellTerminal(t *testing.T) {
	r := newShellRun(t, false, shellGrant("g1", 20))
	_, out, _ := r.open(t, "n1")
	hello := func(uid string) string {
		return `{"namespace":"kubescope-breakglass","name":"` + out.Pod + `","uid":"` + uid + `","container":"shell","cols":80,"rows":24}`
	}
	dial := func() *websocket.Conn {
		h := http.Header{"Origin": {origin}, "Cookie": {"__Host-kubescope=s"}}
		c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(r.http.URL, "http")+Path+"pods/exec", h)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = c.Close() })
		_ = c.SetReadDeadline(time.Now().Add(6 * time.Second))
		return c
	}
	c := dial()
	_ = c.WriteMessage(websocket.TextMessage, []byte(hello("other")))
	if reason, ready := ended(t, c); reason != "not_found" || ready {
		t.Errorf("다른 Pod %q", reason)
	}

	c = dial()
	_ = c.WriteMessage(websocket.TextMessage, []byte(hello(out.UID)))
	if e, _ := read(t, c); !e.Ready || !e.Recorded {
		t.Fatalf("준비 %+v", e)
	}
	_, _ = read(t, c)
	_ = c.WriteMessage(websocket.BinaryMessage, []byte("df -h\r"))
	_, _ = read(t, c)
	_ = c.WriteMessage(websocket.BinaryMessage, []byte("exit"))
	if reason, _ := ended(t, c); reason != "ended" {
		t.Errorf("끝 %q", reason)
	}
	time.Sleep(100 * time.Millisecond)
	if got := strings.Join(r.store.commands, ","); got != "n1|df -h" {
		t.Errorf("명령 %q", got)
	}
	if got := r.kube.gone(); len(got) != 1 || got[0] != out.Pod+"|"+out.UID {
		t.Errorf("지운 Pod %v", got)
	}
	r.store.shellMu.Lock()
	closed := len(r.store.closed)
	r.store.shellMu.Unlock()
	if closed != 1 {
		t.Error("닫지 않았다")
	}
	// 닫힌 셸은 다시 열 수 없다
	c = dial()
	_ = c.WriteMessage(websocket.TextMessage, []byte(hello(out.UID)))
	if reason, _ := ended(t, c); reason != "not_found" {
		t.Errorf("닫힌 셸 %q", reason)
	}
}

// 만료가 지났거나 열린 셸이 없는 Pod 는 지운다. 띄우는 중인 Pod 는 두고 본다.
func TestCleanNodeShells(t *testing.T) {
	r := newShellRun(t, false)
	now := time.Now()
	mk := func(name string, expires time.Time, age time.Duration) {
		p := shellPod(shellConfig, "n1", user1, expires, now)
		p.Name, p.CreationTimestamp.Time = name, now.Add(-age)
		_, _ = r.kube.Create(context.Background(), p)
	}
	mk("expired", now.Add(-time.Second), time.Hour)
	mk("starting", now.Add(10*time.Minute), 10*time.Second)
	mk("orphan", now.Add(10*time.Minute), 5*time.Minute)
	r.srv.cleanNodeShells(context.Background())
	if got := strings.Join(r.kube.gone(), ","); got != "expired|pu-expired,orphan|pu-orphan" {
		t.Errorf("지운 것 %q", got)
	}
}
