package live

import (
	"bufio"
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

	"github.com/gorilla/websocket"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/apimachinery/pkg/util/httpstream/spdy"
	remoteproto "k8s.io/apimachinery/pkg/util/remotecommand"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"
	utilexec "k8s.io/client-go/util/exec"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const execHello = `{"namespace":"shop","name":"web-1","uid":"p1","container":"app","cols":80,"rows":24}`

// term 은 입력을 그대로 돌려주는 셸이다. "exit" 를 받으면 exit 의 값으로 끝난다.
type term struct {
	*world
	before func(ctx context.Context) error // 셸을 열기 전에 실패한다
	exit   error
	got    chan string
	size   chan remotecommand.TerminalSize
	opened chan struct{}
	failOn string
	lines  []string // 기록한 명령
	flags  []store.TerminalFlag
}

func (f *term) AuditTerminalFlag(_ context.Context, _ store.Actor, fl store.TerminalFlag) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.flags = append(f.flags, fl)
	return nil
}

func (f *term) terminalFlags() []store.TerminalFlag {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]store.TerminalFlag(nil), f.flags...)
}

func (f *term) AuditCommand(_ context.Context, _ store.Actor, ns, name, uid, container, session, line string, approx, cancelled bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if ns != "shop" || name != "web-1" || uid != "p1" || container != "app" || len(session) != 24 {
		return errors.New("기록할 것이 빠졌다")
	}
	if approx {
		line += " (approx)"
	}
	f.lines = append(f.lines, line)
	if f.failOn == "command" {
		return errors.New("db")
	}
	return nil
}

func (f *term) commandLines() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.lines...)
}

func (f *term) AuditChange(_ context.Context, _ store.Actor, c store.WorkloadChange) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if c.Action != "exec" || c.Container != "app" || c.UID == "" {
		return errors.New("기록할 것이 빠졌다")
	}
	f.records = append(f.records, c.Phase+"|"+c.Reason)
	if c.Phase == f.failOn {
		return errors.New("db")
	}
	return nil
}

func (f *term) CanExec(ctx context.Context, username, ns, name string) (bool, error) {
	return f.world.CanReadLogs(ctx, username, ns, name)
}

func (f *term) Exec(ctx context.Context, username, _, _, _ string, t Terminal) error {
	close(f.opened)
	f.mu.Lock()
	same := username == f.user && strings.HasSuffix(username, "u-"+user1)
	if f.onOpen != "" {
		f.lost = f.onOpen
	}
	f.mu.Unlock()
	if !same {
		return errors.New("확인한 신원과 다르다")
	}
	if f.before != nil {
		return f.before(ctx)
	}
	go func() {
		for z := t.Sizes.Next(); z != nil; z = t.Sizes.Next() {
			f.size <- *z
		}
	}()
	// 컨테이너는 셸이 출력하기 전에 온 입력도 받아 둔다.
	input := make(chan string, 99)
	go func() {
		defer close(input)
		buf := make([]byte, 1<<10)
		for {
			n, err := t.In.Read(buf)
			if err != nil {
				return
			}
			f.got <- string(buf[:n])
			input <- string(buf[:n])
		}
	}()
	time.Sleep(100 * time.Millisecond)
	if _, err := io.WriteString(t.Out, "\r\n"); err != nil {
		return err
	}
	for text := range input {
		if text == "exit" {
			return f.exit
		}
		if _, err := io.WriteString(t.Out, text); err != nil {
			return err
		}
	}
	<-ctx.Done()
	return ctx.Err()
}

type termRun struct {
	*term
	srv  *Server
	http *httptest.Server
	logs *safeBuffer
}

func newTerm(t *testing.T, edit func(r *termRun)) *termRun {
	t.Helper()
	w := &world{fakeStore: fakeStore{actor: store.Actor{ID: user1},
		grants: []access.Grant{grant(access.PodExec, access.Scope{Namespace: "shop", Resource: "pods", Name: "web-1"})}}}
	r := &termRun{logs: &safeBuffer{}, term: &term{world: w, got: make(chan string, 99), size: make(chan remotecommand.TerminalSize, 99), opened: make(chan struct{})}}
	log := slog.New(slog.NewTextHandler(r.logs, nil))
	r.srv = New(r.term, nil, w, nil, nil, nil, nil, "default", "kubescope-users", log).WithTerminals(r.term, origin)
	r.srv.exec = execLimits{setup: 2 * time.Second, check: 50 * time.Millisecond, idle: 5 * time.Second, max: 8 * time.Second,
		write: time.Second, pong: 3 * time.Second, bytes: 1 << 20}
	if edit != nil {
		edit(r)
	}
	mux := http.NewServeMux()
	r.srv.Routes(mux)
	r.http = httptest.NewUnstartedServer(auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, r.term, log).Protect(mux))
	// 운영 서버와 같은 제한이다. 연결을 가로챈 뒤에는 끊지 않아야 한다.
	r.http.Config.ReadTimeout, r.http.Config.WriteTimeout = 100*time.Millisecond, 100*time.Millisecond
	r.http.Start()
	t.Cleanup(func() { r.srv.Stop(); r.http.Close() })
	return r
}

func (r *termRun) dial(from string) (*websocket.Conn, *http.Response, error) {
	h := http.Header{"Cookie": {"__Host-kubescope=s"}}
	if from != "" {
		h.Set("Origin", from)
	}
	return websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(r.http.URL, "http")+Path+"pods/exec", h)
}

func (r *termRun) open(t *testing.T, hello string) *websocket.Conn {
	t.Helper()
	c, _, err := r.dial(origin)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	_ = c.SetReadDeadline(time.Now().Add(6 * time.Second))
	if err := c.WriteMessage(websocket.TextMessage, []byte(hello)); err != nil {
		t.Fatal(err)
	}
	return c
}

func read(t *testing.T, c *websocket.Conn) (execEvent, string) {
	t.Helper()
	kind, raw, err := c.ReadMessage()
	if err != nil {
		t.Fatalf("읽기: %v", err)
	}
	if kind == websocket.BinaryMessage {
		return execEvent{}, string(raw)
	}
	var e execEvent
	if err := json.Unmarshal(raw, &e); err != nil {
		t.Fatal(err)
	}
	return e, ""
}

// ended 는 끝날 때까지 읽는다.
func ended(t *testing.T, c *websocket.Conn) (reason string, ready bool) {
	t.Helper()
	for {
		e, _ := read(t, c)
		ready = ready || e.Ready
		if e.End != "" {
			return e.End, ready
		}
	}
}

func (r *termRun) wantAudits(t *testing.T, want string) {
	t.Helper()
	if got := r.audits(); got != want {
		t.Errorf("기록 %q, 기대 %q", got, want)
	}
	if strings.Contains(r.logs.String(), "SECRET") {
		t.Errorf("로그에 내용이 남았다: %s", r.logs.String())
	}
}

func TestExecOrigin(t *testing.T) {
	for _, from := range []string{"", "null", "https://evil.example.com", "https://scope.example.com.evil.com", "http://scope.example.com"} {
		r := newTerm(t, nil)
		c, res, err := r.dial(from)
		if err == nil {
			_ = c.Close()
			t.Fatalf("%q 에서 연결됐다", from)
		}
		if res == nil || res.StatusCode != http.StatusForbidden {
			t.Errorf("%q: %v", from, res)
		}
	}
	r := newTerm(t, func(r *termRun) { r.srv.origin = "" })
	if _, _, err := r.dial(""); err == nil {
		t.Error("주소를 정하지 않았는데 연결됐다")
	}
	r = newTerm(t, func(r *termRun) { r.lose("session") })
	if _, res, err := r.dial(origin); err == nil || res.StatusCode != http.StatusUnauthorized {
		t.Error("로그인하지 않았는데 연결됐다")
	}
}

func TestExecSession(t *testing.T) {
	r := newTerm(t, func(r *termRun) { r.exit = utilexec.CodeExitError{Err: errors.New("SECRET"), Code: 130} })
	c := r.open(t, execHello)
	if e, _ := read(t, c); !e.Ready || !e.Recorded {
		t.Fatalf("준비 신호와 기록 알림이 먼저 와야 한다: %+v", e)
	}
	if _, out := read(t, c); out != "\r\n" {
		t.Fatalf("출력 %q", out)
	}
	if z := <-r.size; z.Width != 80 || z.Height != 24 {
		t.Errorf("처음 크기 %+v", z)
	}
	for _, bad := range []string{`{"cols":0,"rows":5}`, `{"cols":5000,"rows":5}`, `x`, `{"cols":120,"rows":40}`} {
		_ = c.WriteMessage(websocket.TextMessage, []byte(bad))
	}
	if z := <-r.size; z.Width != 120 || z.Height != 40 {
		t.Errorf("바꾼 크기 %+v", z)
	}
	time.Sleep(250 * time.Millisecond) // 서버의 읽기, 쓰기 제한이 지나도 이어진다
	_ = c.WriteMessage(websocket.BinaryMessage, []byte("SECRET \xff한"))
	if _, out := read(t, c); out != "SECRET \xff한" {
		t.Errorf("돌려받은 것 %q", out)
	}
	_ = c.WriteMessage(websocket.BinaryMessage, []byte("\x15ls -al\r"))
	if _, out := read(t, c); out != "\x15ls -al\r" {
		t.Errorf("돌려받은 것 %q", out)
	}
	_ = c.WriteMessage(websocket.BinaryMessage, []byte("exit"))
	if reason, _ := ended(t, c); reason != "ended" {
		t.Errorf("끝난 이유 %q", reason)
	}
	r.wantAudits(t, "started| done|")
	if got := r.commandLines(); len(got) != 1 || got[0] != "ls -al" {
		t.Errorf("기록한 명령 %q", got)
	}
}

// 친 명령으로 세션을 판단한다: 둘러보기는 그냥 두고, kill 에서 이상으로 올라 한 번 남긴다. Ctrl-C 로 버린 줄은 보지 않는다. 터미널은 막지 않는다.
func TestExecJudgesCommands(t *testing.T) {
	r := newTerm(t, nil)
	c := r.open(t, execHello)
	if e, _ := read(t, c); !e.Ready {
		t.Fatalf("준비: %+v", e)
	}
	read(t, c)
	for _, in := range []string{"ls\r", "history -c\x03", "kill -9 1\r", "kill -9 2\r"} {
		_ = c.WriteMessage(websocket.BinaryMessage, []byte(in))
		read(t, c)
	}
	_ = c.WriteMessage(websocket.BinaryMessage, []byte("exit"))
	if reason, _ := ended(t, c); reason != "ended" {
		t.Errorf("끝난 이유 %q", reason)
	}
	got := r.terminalFlags()
	if len(got) != 1 || got[0].Level != "anomalous" || got[0].Command != "kill -9 1" || got[0].Namespace != "shop" || len(got[0].Session) != 24 || got[0].Score != 0.55 {
		t.Fatalf("판단 기록 %+v", got)
	}
	if !strings.Contains(strings.Join(got[0].Reasons, ","), "kill") {
		t.Errorf("이유 %v", got[0].Reasons)
	}
}

// 명령을 기록하지 못하면 터미널을 끊고, 그 줄은 셸에 보내지 않는다.
func TestExecRecordFails(t *testing.T) {
	r := newTerm(t, func(r *termRun) { r.failOn = "command" })
	c := r.open(t, execHello)
	if e, _ := read(t, c); !e.Ready {
		t.Fatalf("준비: %+v", e)
	}
	read(t, c)
	_ = c.WriteMessage(websocket.BinaryMessage, []byte("rm -rf /data\r"))
	if reason, _ := ended(t, c); reason != "record_failed" {
		t.Errorf("끝난 이유 %q", reason)
	}
	r.wantAudits(t, "started| done|record_failed")
	select {
	case got := <-r.got:
		t.Errorf("기록하지 못한 입력이 셸에 갔다: %q", got)
	default:
	}
}

func TestExecRefused(t *testing.T) {
	forbidden := apierrors.NewForbidden(corev1.Resource("pods"), "web-1", errors.New("SECRET"))
	policy := apierrors.NewForbidden(corev1.Resource("pods"), "web-1", errors.New("ValidatingAdmissionPolicy 'kubescope-users-changes' SECRET"))
	open := func(err error) func(*termRun) {
		return func(r *termRun) { r.before = func(context.Context) error { return err } }
	}
	only := func(p access.Permission) func(*termRun) {
		return func(r *termRun) {
			r.grants = []access.Grant{grant(p, access.Scope{Namespace: "shop", Resource: "pods", Name: "web-1"})}
		}
	}
	lose := func(what string) func(*termRun) { return func(r *termRun) { r.lose(what) } }
	for _, c := range []struct {
		name, hello string
		edit        func(*termRun)
		end, audits string
		opens       bool
	}{
		{name: "등록되지 않은 계정", edit: lose("actor"), end: "not_registered"},
		{name: "권한 조회 실패", edit: lose("db"), end: "unavailable"},
		{name: "빈 입력", hello: `{}`, end: "bad_request"},
		{name: "크기가 없다", hello: strings.Replace(execHello, `"cols":80`, `"cols":0`, 1), end: "bad_request"},
		{name: "이름에 경로", hello: strings.Replace(execHello, "web-1", "web-1/exec", 1), end: "bad_request"},
		{name: "보기만 된다", edit: only(access.ResourceView), end: "forbidden", audits: "denied|forbidden"},
		{name: "로그 권한으로는 안 된다", edit: only(access.PodLogs), end: "forbidden", audits: "denied|forbidden"},
		{name: "다른 Pod", hello: strings.Replace(execHello, "web-1", "web-2", 1), end: "not_found", audits: "denied|not_found"},
		{name: "거부를 기록하지 못함", edit: func(r *termRun) { only(access.ResourceView)(r); r.failOn = "denied" }, end: "unavailable", audits: "denied|forbidden"},
		{name: "RBAC", edit: lose("rbac"), end: "kubernetes_forbidden", audits: "denied|kubernetes_forbidden"},
		{name: "API 서버 오류", edit: lose("kube"), end: "unavailable"},
		{name: "다시 만들어진 Pod", edit: lose("replaced"), end: "gone"},
		{name: "없는 Pod", edit: lose("pod"), end: "gone"},
		{name: "시도를 기록하지 못하면 열지 않는다", edit: func(r *termRun) { r.failOn = "started" }, end: "unavailable", audits: "started|"},
		{name: "열 때 RBAC", edit: open(forbidden), end: "kubernetes_forbidden", audits: "started| denied|kubernetes_forbidden", opens: true},
		{name: "열 때 정책", edit: open(policy), end: "policy_denied", audits: "started| denied|policy_denied", opens: true},
		{name: "없는 컨테이너", edit: open(apierrors.NewBadRequest("SECRET")), end: "rejected", audits: "started| failed|rejected", opens: true},
		{name: "셸이 없다", edit: open(errors.New("SECRET")), end: "no_shell", audits: "started| failed|no_shell", opens: true},
		{name: "셸이 없다 (종료 코드)", edit: open(utilexec.CodeExitError{Err: errors.New("SECRET"), Code: 127}), end: "no_shell", audits: "started| failed|no_shell", opens: true},
		{name: "열리지 않는다", edit: func(r *termRun) {
			r.srv.exec.setup = 300 * time.Millisecond
			r.before = func(ctx context.Context) error { <-ctx.Done(); return ctx.Err() }
		}, end: "unavailable", audits: "started| failed|unavailable", opens: true},
	} {
		t.Run(c.name, func(t *testing.T) {
			r := newTerm(t, c.edit)
			if c.hello == "" {
				c.hello = execHello
			}
			reason, ready := ended(t, r.open(t, c.hello))
			if reason != c.end || ready {
				t.Errorf("끝 %q 준비 %v, 기대 %q", reason, ready, c.end)
			}
			select {
			case <-r.opened:
				if !c.opens {
					t.Error("셸을 열었다")
				}
			default:
				if c.opens {
					t.Error("셸을 열지 않았다")
				}
			}
			r.wantAudits(t, c.audits)
		})
	}
}

// 여는 사이에 바뀌면 이미 보낸 입력도 셸에 닿지 않는다.
func TestExecChecksBeforeInput(t *testing.T) {
	for lost, want := range map[string]string{"grant": "access_lost", "session": "access_lost", "actor": "access_lost", "rbac": "kubernetes_forbidden", "replaced": "gone", "kube": "unavailable", "db": "unavailable"} {
		t.Run(lost, func(t *testing.T) {
			r := newTerm(t, func(r *termRun) { r.onOpen = lost; r.srv.exec.check = time.Hour })
			c := r.open(t, execHello)
			_ = c.WriteMessage(websocket.BinaryMessage, []byte("rm -rf /"))
			if reason, ready := ended(t, c); reason != want || ready {
				t.Errorf("끝 %q 준비 %v, 기대 %q", reason, ready, want)
			}
			if len(r.got) > 0 {
				t.Errorf("입력이 셸에 닿았다: %q", <-r.got)
			}
		})
	}
}

func TestExecRechecks(t *testing.T) {
	for lost, want := range map[string][2]string{
		"grant": {"access_lost", "denied"}, "session": {"access_lost", "denied"}, "actor": {"access_lost", "denied"},
		"rbac": {"kubernetes_forbidden", "denied"}, "replaced": {"gone", "done"}, "kube": {"unavailable", "done"}, "db": {"unavailable", "done"},
	} {
		t.Run(lost, func(t *testing.T) {
			r := newTerm(t, nil)
			c := r.open(t, execHello)
			read(t, c)
			r.lose(lost)
			if reason, _ := ended(t, c); reason != want[0] {
				t.Errorf("끝 %q, 기대 %q", reason, want[0])
			}
			r.wantAudits(t, "started| "+want[1]+"|"+want[0])
		})
	}
}

func TestExecLimits(t *testing.T) {
	for want, edit := range map[string]func(*termRun){
		"idle":     func(r *termRun) { r.srv.exec.idle = 300 * time.Millisecond },
		"timeout":  func(r *termRun) { r.srv.exec.max = 300 * time.Millisecond },
		"limit":    func(r *termRun) { r.srv.exec.bytes = 1 },
		"shutdown": func(r *termRun) { time.AfterFunc(300*time.Millisecond, r.srv.Stop) },
	} {
		t.Run(want, func(t *testing.T) {
			r := newTerm(t, edit)
			if reason, ready := ended(t, r.open(t, execHello)); reason != want || !ready {
				t.Errorf("끝 %q 준비 %v", reason, ready)
			}
			r.wantAudits(t, "started| done|"+want)
		})
	}

	t.Run("동시에 열 수 있는 수와 화면이 끊은 것", func(t *testing.T) {
		r := newTerm(t, nil)
		for range followPerUser {
			if !r.srv.terminalSlots.take(user1) {
				t.Fatal("자리가 없다")
			}
		}
		if reason, _ := ended(t, r.open(t, execHello)); reason != "too_many" {
			t.Errorf("끝 %q", reason)
		}
		r.srv.terminalSlots.release(user1)
		c := r.open(t, execHello)
		read(t, c)
		_ = c.Close()
		for i := 0; r.audits() != "started| done|closed"; i++ {
			if i > 100 {
				t.Fatalf("끊은 것을 모른다: %q", r.audits())
			}
			time.Sleep(20 * time.Millisecond)
		}
		for i := 0; !r.srv.terminalSlots.take(user1); i++ {
			if i > 100 {
				t.Fatal("자리를 돌려주지 않았다")
			}
			time.Sleep(20 * time.Millisecond)
		}
	})
}

// 실제 연결 코드를 API 서버처럼 답하는 서버에 붙인다.
func TestImpersonatedExec(t *testing.T) {
	const name = "system:serviceaccount:kubescope-users:u-1"
	var deny bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if r.Method != http.MethodPost || r.URL.Path != "/api/v1/namespaces/shop/pods/web-1/exec" || r.Header.Get("Impersonate-User") != name ||
			r.Header.Get("Authorization") != "Bearer base" || q.Get("container") != "app" || q.Get("tty") != "true" || q.Get("stdin") != "true" ||
			q.Get("stderr") == "true" || strings.Join(q["command"], "|") != strings.Join(shell, "|") {
			t.Errorf("요청이 다르다: %s %s %v", r.Method, r.URL, r.Header)
		}
		if deny {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusForbidden)
			_ = json.NewEncoder(w).Encode(apierrors.NewForbidden(corev1.Resource("pods"), "web-1", errors.New("ValidatingAdmissionPolicy 'x'")).Status())
			return
		}
		if _, err := httpstream.Handshake(r, w, []string{remoteproto.StreamProtocolV4Name}); err != nil {
			t.Error(err)
			return
		}
		streams := make(chan httpstream.Stream, 4)
		conn := spdy.NewResponseUpgrader().UpgradeResponse(w, r, func(s httpstream.Stream, _ <-chan struct{}) error { streams <- s; return nil })
		if conn == nil {
			return
		}
		defer func() { _ = conn.Close() }()
		by := map[string]httpstream.Stream{}
		for len(by) < 4 {
			s := <-streams
			by[s.Headers().Get(corev1.StreamType)] = s
		}
		var z remotecommand.TerminalSize
		if err := json.NewDecoder(by[corev1.StreamTypeResize]).Decode(&z); err != nil || z.Width != 80 {
			t.Errorf("크기 %+v %v", z, err)
		}
		line, _ := bufio.NewReader(by[corev1.StreamTypeStdin]).ReadString('\n')
		_, _ = io.WriteString(by[corev1.StreamTypeStdout], "받음:"+line)
		_ = by[corev1.StreamTypeStdout].Close()
		_ = json.NewEncoder(by[corev1.StreamTypeError]).Encode(map[string]string{"status": "Success"})
		_ = by[corev1.StreamTypeError].Close()
		<-conn.CloseChan()
	}))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	terminals := ImpersonateTerminals(&rest.Config{Host: srv.URL, BearerToken: "base"})
	run := func(username string) (string, error) {
		var out strings.Builder
		q := &sizes{ch: make(chan remotecommand.TerminalSize, 1), done: ctx.Done()}
		q.set(termSize{Cols: 80, Rows: 24})
		err := terminals.Exec(ctx, username, "shop", "web-1", "app", Terminal{In: strings.NewReader("ls\n"), Out: &out, Sizes: q})
		return out.String(), err
	}
	if out, err := run(name); err != nil || out != "받음:ls\n" {
		t.Errorf("%q %v", out, err)
	}
	deny = true
	if _, err := run(name); err == nil || !isStatus(err) || !strings.Contains(err.Error(), "ValidatingAdmissionPolicy") {
		t.Errorf("거부를 알 수 있어야 한다: %T %v", err, err)
	}
	if _, err := run(""); err == nil {
		t.Error("대신할 사람 없이 요청했다")
	}
}
