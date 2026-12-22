package live

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"
	utilexec "k8s.io/client-go/util/exec"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/judge"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	execMessage = 64 << 10 // 화면이 보내는 메시지 하나의 크기
	maxTermSize = 1000
)

// shell 은 실행하는 유일한 명령이다. 화면에서 정하지 못한다.
// 먼저 빈 줄을 보낸다. 연결된 것을 이것으로 알고, 권한을 다시 확인한 뒤에야 입력을 보낸다.
var shell = []string{"sh", "-c", "echo; TERM=xterm-256color; export TERM; if command -v bash >/dev/null 2>&1; then exec bash; fi; exec sh"}

// execLimits 는 터미널 하나의 제한이다.
type execLimits struct {
	setup time.Duration // 셸이 열릴 때까지
	check time.Duration // 권한을 다시 확인하는 간격. 확인은 recheckLimit 안에 끝나므로 둘을 더한 시간 안에 끊긴다
	idle  time.Duration // 입력이 없는 시간
	max   time.Duration
	write time.Duration
	pong  time.Duration // 화면의 답이 없으면 끊는다
	bytes int64         // 받은 출력
}

var defaultExec = execLimits{setup: requestTimeout, check: 10 * time.Second, idle: 15 * time.Minute, max: time.Hour,
	write: 10 * time.Second, pong: 40 * time.Second, bytes: 64 << 20}

// Terminal 은 터미널 하나의 입출력이다.
type Terminal struct {
	In    io.Reader
	Out   io.Writer
	Sizes remotecommand.TerminalSizeQueue
}

// Terminals 는 username 의 신원으로 컨테이너에서 셸을 연다.
type Terminals interface {
	CanExec(ctx context.Context, username, namespace, name string) (bool, error)
	Exec(ctx context.Context, username, namespace, name, container string, t Terminal) error
}

type impersonatedTerminals struct{ base *rest.Config }

// ImpersonateTerminals 는 요청마다 그 사용자를 대신하는 Terminals 를 만든다.
func ImpersonateTerminals(base *rest.Config) Terminals { return impersonatedTerminals{base} }

func (p impersonatedTerminals) CanExec(ctx context.Context, username, namespace, name string) (bool, error) {
	cs, err := clientFor(p.base, username)
	if err != nil {
		return false, err
	}
	out, err := cs.AuthorizationV1().SelfSubjectAccessReviews().Create(ctx, &authorizationv1.SelfSubjectAccessReview{
		Spec: authorizationv1.SelfSubjectAccessReviewSpec{ResourceAttributes: &authorizationv1.ResourceAttributes{
			Verb: "create", Version: "v1", Resource: "pods", Subresource: "exec", Namespace: namespace, Name: name}}}, metav1.CreateOptions{})
	if err != nil {
		return false, err
	}
	return out.Status.Allowed, nil
}

func (p impersonatedTerminals) Exec(ctx context.Context, username, namespace, name, container string, t Terminal) error {
	cfg, err := configFor(p.base, username)
	if err != nil {
		return err
	}
	cfg.Timeout = 0 // 오래 열어 둔다. ctx 로 끝낸다
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		return fmt.Errorf("API 서버 클라이언트: %w", err)
	}
	req := cs.CoreV1().RESTClient().Post().Resource("pods").Namespace(namespace).Name(name).SubResource("exec").
		VersionedParams(&corev1.PodExecOptions{Container: container, Command: shell, Stdin: true, Stdout: true, TTY: true}, scheme.ParameterCodec)
	// POST 로 연다: 역할이 pods/exec 의 create 만 허용한다 (WebSocket 은 GET 이라 get 도 있어야 한다).
	ex, err := remotecommand.NewSPDYExecutor(cfg, http.MethodPost, req.URL())
	if err != nil {
		return err
	}
	return ex.StreamWithContext(ctx, remotecommand.StreamOptions{Stdin: t.In, Stdout: t.Out, Tty: true, TerminalSizeQueue: t.Sizes})
}

// WithTerminals 는 터미널을 켠다. origin 은 이 사이트의 주소다.
func (s *Server) WithTerminals(t Terminals, origin string) *Server {
	s.terminals, s.origin = t, origin
	return s
}

type termSize struct {
	Cols uint16 `json:"cols"`
	Rows uint16 `json:"rows"`
}

func (z termSize) valid() bool {
	return z.Cols > 0 && z.Rows > 0 && z.Cols <= maxTermSize && z.Rows <= maxTermSize
}

// execInput 은 화면이 처음 보내는 메시지다. 그 뒤의 글자 메시지는 termSize, 이진 메시지는 입력이다.
type execInput struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	UID       string `json:"uid"`
	Container string `json:"container"`
	// Context 는 kubectl 터미널의 기본 네임스페이스다. 다른 터미널은 쓰지 않는다.
	Context string `json:"context,omitempty"`
	termSize
}

func (in execInput) valid() bool {
	return (in.Context == "" || len(validation.IsDNS1123Label(in.Context)) == 0) && len(validation.IsDNS1123Label(in.Namespace)) == 0 && len(validation.IsDNS1123Subdomain(in.Name)) == 0 &&
		len(validation.IsDNS1123Label(in.Container)) == 0 && len(validation.IsDNS1123Label(strings.ToLower(in.UID))) == 0 && in.termSize.valid()
}

// execEvent 는 글자 메시지다. 출력은 이진 메시지로 보낸다.
type execEvent struct {
	Ready bool `json:"ready,omitempty"`
	// Recorded 는 입력한 명령을 감사 기록에 남긴다는 뜻이다. 화면이 알린다.
	Recorded bool `json:"recorded,omitempty"`
	// End 는 끝난 이유다 (docs/api.md).
	End string `json:"end,omitempty"`
}

// 터미널을 끝내는 이유. context 의 원인으로 쓰며 글자가 곧 화면에 보내는 값이다.
var (
	errExecClosed   = errors.New("closed")
	errExecRecord   = errors.New("record_failed") // 명령을 기록하지 못했다
	errExecIdle     = errors.New("idle")
	errExecTimeout  = errors.New("timeout")
	errExecLimit    = errors.New("limit")
	errExecShutdown = errors.New("shutdown")
	errExecSetup    = errors.New("unavailable")
)

// wsWriter 는 여러 곳에서 한 연결에 쓰게 한다.
type wsWriter struct {
	mu    sync.Mutex
	conn  *websocket.Conn
	limit time.Duration
}

func (w *wsWriter) send(kind int, data []byte) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if err := w.conn.SetWriteDeadline(time.Now().Add(w.limit)); err != nil {
		return err
	}
	return w.conn.WriteMessage(kind, data)
}

func (w *wsWriter) event(e execEvent) error {
	raw, err := json.Marshal(e)
	if err != nil {
		return err
	}
	return w.send(websocket.TextMessage, raw)
}

// sizes 는 마지막 크기만 남긴다.
type sizes struct {
	ch   chan remotecommand.TerminalSize
	done <-chan struct{}
}

func (q *sizes) set(z termSize) { // 한 고루틴에서만 부른다
	select {
	case <-q.ch:
	default:
	}
	q.ch <- remotecommand.TerminalSize{Width: z.Cols, Height: z.Rows}
}

func (q *sizes) Next() *remotecommand.TerminalSize {
	select {
	case z := <-q.ch:
		return &z
	case <-q.done:
		return nil
	}
}

type writerFunc func([]byte) (int, error)

func (f writerFunc) Write(p []byte) (int, error) { return f(p) }

// execPod 는 컨테이너의 셸을 WebSocket 으로 잇는다. 입력과 출력은 저장하지도 로그에 남기지도 않는다.
// 열려 있는 동안 처음과 같은 것을 되풀이해 확인하고, 하나라도 실패하거나 확인하지 못하면 끊는다.
func (s *Server) execPod(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	session, ok := auth.UserFrom(r.Context())
	if !ok {
		fail(w, http.StatusUnauthorized, "unauthenticated", "로그인이 필요합니다")
		return
	}
	// WebSocket 은 GET 으로 시작해서 auth.Protect 가 Origin 을 보지 않는다. 여기서 확인하지 않으면 다른 사이트가 이 사람의 쿠키로 셸을 연다.
	up := websocket.Upgrader{HandshakeTimeout: s.exec.write, CheckOrigin: func(r *http.Request) bool {
		return s.origin != "" && r.Header.Get("Origin") == s.origin
	}}
	conn, err := up.Upgrade(w, r, nil)
	if err != nil {
		return // Upgrade 가 응답했다
	}
	defer func() { _ = conn.Close() }()
	conn.SetReadLimit(execMessage)
	out := &wsWriter{conn: conn, limit: s.exec.write}
	end := func(reason string) {
		if out.event(execEvent{End: reason}) == nil {
			_ = out.send(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""))
		}
	}

	setup, cancelSetup := context.WithTimeout(r.Context(), s.exec.setup)
	defer cancelSetup()
	who, err := s.store.ActorFor(setup, session.Issuer, session.Subject)
	if errors.Is(err, store.ErrNotFound) {
		end("not_registered")
		return
	}
	if err != nil {
		s.log.Error("사용자 확인 실패", "error", err)
		end("unavailable")
		return
	}
	if !s.terminalSlots.take(who.ID) {
		end("too_many")
		return
	}
	defer s.terminalSlots.release(who.ID)

	var in execInput
	_ = conn.SetReadDeadline(time.Now().Add(s.exec.write))
	kind, raw, err := conn.ReadMessage()
	if err != nil {
		return
	}
	if kind != websocket.TextMessage || json.Unmarshal(raw, &in) != nil || !in.valid() {
		end("bad_request")
		return
	}
	termID := newTermID() // 이 터미널의 명령 기록을 시작, 끝 기록과 잇는다
	open := s.podTarget
	if s.nodeShell != nil && in.Namespace == s.nodeShell.cfg.Namespace {
		open = s.nodeShellTarget // 긴급 노드 셸의 Pod 는 그 셸을 연 사람만, 노드 셸로만 연다
	}
	if s.kubectl != nil && in.Namespace == s.kubectl.cfg.Namespace {
		open = s.kubectlTarget // 작업 Pod 는 띄운 사람만, 그 세션의 키로 연다
	}
	t, ok := open(setup, r, who, in, termID, end)
	if !ok {
		return
	}
	if t.done != nil {
		defer t.done()
	}
	s.runTerminal(r, conn, out, end, in, t)
}

// termTarget 은 터미널이 여는 대상이다: 다시 확인하는 것, 셸을 여는 것, 기록하는 것.
type termTarget struct {
	recheck func(context.Context) error
	run     func(context.Context, Terminal) error
	record  func(phase, reason string) error                  // 시작과 끝
	command func(context.Context, CommandLine) error          // 친 명령 한 줄. 실패하면 그 입력은 보내지 않는다
	flag    func(context.Context, string, judge.Result) error // 판단기가 단계를 올렸다
	max     time.Duration                                     // 0 이면 기본 한도
	done    func()                                            // 끝난 뒤 (노드 셸: Pod 를 지운다)
}

// podTarget 은 컨테이너의 셸이다. 사용자 자신의 신원으로 연다.
func (s *Server) podTarget(setup context.Context, r *http.Request, who store.Actor, in execInput, termID string, end func(string)) (termTarget, bool) {
	record := func(phase, reason string) error {
		actx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), recheckLimit)
		defer cancel()
		err := s.store.AuditChange(actx, who, store.WorkloadChange{Action: "exec", Kind: "Pod", Namespace: in.Namespace, Name: in.Name, UID: in.UID,
			Container: in.Container, Session: termID, Phase: phase, Reason: reason})
		if err != nil {
			s.log.Error("감사 기록 실패", "error", err)
		}
		return err
	}
	deny := func(reason string) {
		if record(store.ChangeDenied, reason) != nil {
			reason = "unavailable"
		}
		end(reason)
	}
	// 1. KubeScope 권한. 워크로드로 정한 권한은 이 UID 를 만든 워크로드로 판정한다.
	scope := access.Scope{Namespace: in.Namespace, Resource: "pods", Name: in.Name}
	can, err := s.checker(setup, who.ID, scope, in.UID)
	if err != nil {
		s.log.Error("권한 조회 실패", "error", err)
		end("unavailable")
		return termTarget{}, false
	}
	if !can(access.PodExec) {
		if can(access.ResourceView) {
			deny("forbidden")
		} else {
			deny("not_found")
		}
		return termTarget{}, false
	}
	// 2. 사용자 자신의 쿠버네티스 권한과, 이름의 Pod 가 요청한 그 Pod 인지.
	username, err := kubeid.Username(s.identities, who.ID)
	if err != nil {
		s.log.Error("신원 확인 실패", "error", err)
		end("unavailable")
		return termTarget{}, false
	}
	podAccess := func(ctx context.Context) error {
		allowed, err := s.terminals.CanExec(ctx, username, in.Namespace, in.Name)
		if err != nil {
			return err
		}
		if !allowed {
			return apierrors.NewForbidden(corev1.Resource("pods/exec"), in.Name, errors.New("RBAC"))
		}
		uid, err := s.pods.UID(ctx, username, in.Namespace, in.Name)
		if err == nil && uid != in.UID {
			return errReplaced
		}
		return err
	}
	if err := podAccess(setup); err != nil {
		reason, denied := s.execReason(err)
		if denied {
			deny(reason)
		} else {
			end(reason)
		}
		return termTarget{}, false
	}
	// scope 는 1. 에서 정했다
	return termTarget{
		recheck: func(ctx context.Context) error {
			if err := s.stillAllowed(ctx, who.ID, scope, in.UID, access.PodExec); err != nil {
				return err
			}
			return podAccess(ctx)
		},
		run: func(ctx context.Context, t Terminal) error {
			return s.terminals.Exec(ctx, username, in.Namespace, in.Name, in.Container, t)
		},
		record: record,
		command: func(ctx context.Context, l CommandLine) error {
			return s.store.AuditCommand(ctx, who, in.Namespace, in.Name, in.UID, in.Container, termID, l.Text, l.Approx, l.Cancelled)
		},
		flag: func(ctx context.Context, line string, res judge.Result) error {
			return s.store.AuditTerminalFlag(ctx, who, store.TerminalFlag{Namespace: in.Namespace, Name: in.Name, UID: in.UID, Container: in.Container,
				Session: termID, Level: res.Level, Score: res.Score, Command: line, Reasons: judgeReasons(res)})
		},
	}, true
}

// judgeReasons 는 판단의 근거를 기록할 글로 바꾼다.
func judgeReasons(r judge.Result) []string {
	reasons := make([]string, 0, len(r.Signals))
	for _, sig := range r.Signals {
		reasons = append(reasons, sig.Text+" ("+sig.Match+")")
	}
	return reasons
}

// runTerminal 은 열린 연결에 셸을 잇는다. 열려 있는 동안 t.recheck 를 되풀이하고, 하나라도 실패하면 끊는다.
func (s *Server) runTerminal(r *http.Request, conn *websocket.Conn, out *wsWriter, end func(string), in execInput, t termTarget) {

	// 3. 시도를 먼저 남긴다. 남기지 못하면 열지 않는다.
	record := t.record
	if record(store.ChangeStarted, "") != nil {
		end("unavailable")
		return
	}

	// 연결을 가로챈 뒤에는 화면이 끊어도 r.Context() 가 끝나지 않는다. 읽는 쪽이 알아채고 끝낸다.
	ctx, stop := context.WithCancelCause(r.Context())
	defer stop(nil)
	defer context.AfterFunc(s.stopping, func() { stop(errExecShutdown) })()
	limit := s.exec.max
	if t.max > 0 && t.max < limit {
		limit = t.max
	}
	defer time.AfterFunc(limit, func() { stop(errExecTimeout) }).Stop()
	opening := time.AfterFunc(s.exec.setup, func() { stop(errExecSetup) })
	defer opening.Stop()
	idle := time.AfterFunc(s.exec.idle, func() { stop(errExecIdle) })
	defer idle.Stop()
	recheck := func() error {
		rctx, cancel := context.WithTimeout(ctx, recheckLimit)
		defer cancel()
		return t.recheck(rctx)
	}

	ready := make(chan struct{}) // 셸이 열리고 권한을 다시 확인했다. 그 전의 입력은 보내지 않는다
	stdin, input := io.Pipe()
	defer context.AfterFunc(ctx, func() { _ = stdin.CloseWithError(io.EOF); _ = input.Close() })()
	queue := &sizes{ch: make(chan remotecommand.TerminalSize, 1), done: ctx.Done()}
	queue.set(in.termSize)
	// 입력한 명령을 줄 단위로 감사 기록에 남긴다. Enter 가 든 입력은 기록을 마친 뒤에 셸로 보낸다.
	// 기록하지 못하면 그 입력은 보내지 않고 터미널을 끊는다: 기록되지 않은 명령은 실행되지 않는다.
	var lines []CommandLine
	commands := newCmdRecorder(func(l CommandLine) { lines = append(lines, l) })
	// 친 명령으로 이 세션이 평소와 다르거나 위험한지 판단한다 (judge). 단계가 오를 때 감사 기록에 남기고, 알림은 그 기록을 센 지표로 나간다.
	// 판단은 막지 않는다: 기록하지 못해도 터미널은 그대로 둔다.
	judged := judge.NewSession()
	go func() {
		stop(readTerminal(ctx, conn, s.exec.pong, func(p []byte) error {
			select {
			case <-ready:
			case <-ctx.Done():
				return ctx.Err()
			}
			idle.Reset(s.exec.idle)
			lines = lines[:0]
			_, _ = commands.Write(p)
			for _, l := range lines {
				actx, cancel := context.WithTimeout(ctx, recheckLimit)
				err := t.command(actx, l)
				cancel()
				if err != nil {
					s.log.Error("명령 기록 실패", "error", err)
					return errExecRecord
				}
				if l.Cancelled {
					continue
				}
				if r := judged.Add(l.Text); r.Raised {
					actx, cancel := context.WithTimeout(ctx, recheckLimit)
					err := t.flag(actx, l.Text, r)
					cancel()
					if err != nil {
						s.log.Error("터미널 판단 기록 실패", "error", err)
					}
					s.log.Warn("터미널 세션 이상", "namespace", in.Namespace, "pod", in.Name, "level", r.Level, "score", r.Score)
				}
			}
			_, err := input.Write(p)
			return err
		}, queue.set))
	}()

	var sent int64
	isReady := false
	output := writerFunc(func(p []byte) (int, error) { // 한 고루틴에서만 부른다
		if !isReady {
			if err := recheck(); err != nil {
				stop(err)
				return 0, err
			}
			// 화면에 알리기 전에 표시한다. 나중에 하면 그 사이에 끊겼을 때 열린 셸을 열지 못했다고 남긴다.
			isReady = true
			opening.Stop()
			close(ready)
			if err := out.event(execEvent{Ready: true, Recorded: true}); err != nil {
				stop(errExecClosed)
				return 0, err
			}
		}
		if ctx.Err() != nil {
			return 0, ctx.Err()
		}
		if sent += int64(len(p)); sent > s.exec.bytes {
			stop(errExecLimit)
			return 0, errExecLimit
		}
		if err := out.send(websocket.BinaryMessage, p); err != nil {
			stop(errExecClosed)
			return 0, err
		}
		return len(p), nil
	})

	var err error
	done := make(chan error, 1)
	go func() {
		done <- t.run(ctx, Terminal{In: stdin, Out: output, Sizes: queue})
	}()
	tick := time.NewTicker(s.exec.check)
	defer tick.Stop()
	for {
		select {
		case <-tick.C:
			if err := recheck(); err != nil {
				stop(err)
			} else if out.send(websocket.PingMessage, nil) != nil {
				stop(errExecClosed)
			}
			continue
		case <-ctx.Done():
			err = context.Cause(ctx)
		case err = <-done:
			if cause := context.Cause(ctx); cause != nil {
				err = cause // 끊어서 생긴 오류보다 끊은 이유가 맞다
			} else {
				select {
				case <-ready:
					// 셸이 열린 뒤에는 종료 코드가 무엇이든 셸이 끝난 것이다.
					if code := (utilexec.CodeExitError{}); errors.As(err, &code) {
						err = nil
					}
				default:
					if err == nil || !isStatus(err) {
						err = errNoShell
					}
				}
			}
		}
		break
	}
	stop(errExecClosed)

	reason, denied := s.execReason(err)
	phase := store.ChangeDone
	select {
	case <-ready:
	default:
		phase = store.ChangeFailed
	}
	if denied {
		phase = store.ChangeDenied
	}
	if reason == "ended" {
		_ = record(phase, "")
	} else {
		_ = record(phase, reason)
	}
	end(reason)
}

// newTermID 는 터미널 하나를 가리키는 임의의 값이다.
func newTermID() string {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// errNoShell 은 컨테이너에 셸이 없어서 열지 못한 것이다.
var errNoShell = errors.New("no_shell")

func isStatus(err error) bool {
	var status apierrors.APIStatus
	return errors.As(err, &status)
}

// execReason 은 화면에 알리고 감사 기록에 남길 이유다. denied 면 권한이나 정책 때문이다. 쿠버네티스의 오류 문장은 쓰지 않는다.
func (s *Server) execReason(err error) (reason string, denied bool) {
	for _, known := range []error{errExecRecord, errExecClosed, errExecIdle, errExecTimeout, errExecLimit, errExecShutdown, errExecSetup, errNoShell} {
		if errors.Is(err, known) {
			return known.Error(), false
		}
	}
	switch {
	case err == nil:
		return "ended", false
	case errors.Is(err, errAccessLost):
		return "access_lost", true
	case errors.Is(err, errReplaced):
		return "gone", false
	}
	switch _, code, _ := changeError(err); code {
	case "policy_denied", "kubernetes_forbidden":
		return code, true
	case "not_found":
		return "gone", false
	case "rejected": // 없는 컨테이너, 끝난 Pod
		return code, false
	}
	s.log.Error("터미널 실패", "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
	return "unavailable", false
}

// readTerminal 은 화면이 보낸 것을 읽는다. 언제나 끝난 이유를 돌려준다.
func readTerminal(ctx context.Context, conn *websocket.Conn, pong time.Duration, input func([]byte) error, resize func(termSize)) error {
	alive := func(string) error { return conn.SetReadDeadline(time.Now().Add(pong)) }
	conn.SetPongHandler(alive)
	for ctx.Err() == nil {
		_ = alive("")
		kind, raw, err := conn.ReadMessage()
		if err != nil {
			return errExecClosed
		}
		if kind == websocket.BinaryMessage {
			if err := input(raw); err != nil {
				if errors.Is(err, errExecRecord) {
					return err
				}
				return errExecClosed
			}
			continue
		}
		var z termSize
		if json.Unmarshal(raw, &z) == nil && z.valid() {
			resize(z)
		}
	}
	return errExecClosed
}
