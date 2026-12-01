package live

import (
	"bufio"
	"bytes"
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

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const followBody = `{"namespace":"shop","name":"web-1","uid":"p1","container":"app"}`

// world 는 연결이 열려 있는 동안 바꿀 수 있는 저장소와 쿠버네티스다.
type world struct {
	fakeStore
	mu      sync.Mutex
	lost    string // 없어진 것
	openErr error
	onOpen  string // 로그를 여는 순간 없어질 것
	body    io.ReadCloser
	opened  bool
	user    string
	records []string
}

func (f *world) lose(what string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.lost = what
}

func (f *world) is(what string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.lost == what
}

func (f *world) audits() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return strings.Join(f.records, " ")
}

func (f *world) GetSession(ctx context.Context, h []byte, t time.Time) (store.Session, error) {
	if f.is("session") {
		return store.Session{}, store.ErrNotFound
	}
	return f.fakeStore.GetSession(ctx, h, t)
}

func (f *world) ActorFor(context.Context, string, string) (store.Actor, error) {
	if f.is("actor") {
		return store.Actor{}, store.ErrNotFound
	}
	return f.actor, nil
}

func (f *world) LoadAccess(ctx context.Context) (*access.State, error) {
	switch {
	case f.is("grant"):
		return (&fakeStore{actor: f.actor}).LoadAccess(ctx)
	case f.is("db"):
		return nil, errors.New("db")
	}
	return f.fakeStore.LoadAccess(ctx)
}

func (f *world) AuditLogRead(_ context.Context, _ store.Actor, _, name, _, _ string, _, follow bool, reason string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !follow {
		name += "!"
	}
	f.records = append(f.records, name+"|"+reason)
	return f.auditErr
}

func (f *world) UID(context.Context, string, string, string) (string, error) {
	switch {
	case f.is("replaced"):
		return "p2", nil
	case f.is("pod"):
		return "", apierrors.NewNotFound(corev1.Resource("pods"), "web-1")
	}
	return "p1", nil
}

func (f *world) Logs(context.Context, string, string, string, LogOptions) ([]byte, error) {
	return nil, errors.New("부르면 안 된다")
}

func (f *world) CanReadLogs(_ context.Context, username, _, _ string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.user = username
	if f.lost == "kube" {
		return false, errors.New("SECRET")
	}
	return f.lost != "rbac", nil
}

func (f *world) Follow(ctx context.Context, username, _, _ string, _ LogOptions) (io.ReadCloser, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.opened = true
	if username != f.user {
		return nil, errors.New("확인한 신원과 다르다")
	}
	if f.onOpen != "" {
		f.lost = f.onOpen
	}
	if f.openErr != nil {
		return nil, f.openErr
	}
	// 실제 연결처럼 ctx 가 끝나면 읽기도 끝난다.
	if c, ok := f.body.(*io.PipeReader); ok {
		context.AfterFunc(ctx, func() { _ = c.CloseWithError(context.Canceled) })
	}
	return f.body, nil
}

type stream struct {
	world *world
	srv   *Server
	http  *httptest.Server
	in    *io.PipeWriter
	logs  *safeBuffer
}

type safeBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (b *safeBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.b.Write(p)
}

func (b *safeBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.b.String()
}

func newStream(t *testing.T, edit func(s *stream)) *stream {
	t.Helper()
	r, w := io.Pipe()
	s := &stream{in: w, logs: &safeBuffer{}, world: &world{body: r, fakeStore: fakeStore{actor: store.Actor{ID: user1},
		grants: []access.Grant{grant(access.PodLogs, access.Scope{Namespace: "shop", Resource: "pods", Name: "web-1"})}}}}
	log := slog.New(slog.NewTextHandler(s.logs, nil))
	s.srv = New(s.world, nil, s.world, nil, nil, nil, nil, "default", "kubescope-users", log)
	s.srv.follow = followLimits{check: 50 * time.Millisecond, max: 10 * time.Second, write: time.Second, bytes: 1 << 20}
	if edit != nil {
		edit(s)
	}
	mux := http.NewServeMux()
	s.srv.Routes(mux)
	s.http = httptest.NewUnstartedServer(auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, s.world, log).Protect(mux))
	// 운영 서버와 같은 제한이다. 시험에서 빨리 지나가게 짧게 둔다.
	s.http.Config.ReadTimeout, s.http.Config.WriteTimeout = 200*time.Millisecond, 200*time.Millisecond
	s.http.Start()
	t.Cleanup(func() {
		_ = w.Close()
		s.srv.Stop()
		s.http.Close()
	})
	return s
}

func (s *stream) open(t *testing.T, body string) *http.Response {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, "POST", s.http.URL+Path+"pods/logs/follow", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Origin", origin)
	req.Header.Set("Cookie", "__Host-kubescope=s")
	res, err := s.http.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = res.Body.Close() })
	return res
}

func (s *stream) write(t *testing.T, text string) {
	t.Helper()
	if _, err := io.WriteString(s.in, text); err != nil {
		t.Fatalf("로그 쓰기: %v", err)
	}
}

// next 는 신호를 건너뛰고 다음 글이나 끝을 준다.
func next(t *testing.T, sc *bufio.Scanner) followEvent {
	t.Helper()
	for sc.Scan() {
		data, ok := strings.CutPrefix(sc.Text(), "data: ")
		if !ok {
			continue
		}
		var e followEvent
		if err := json.Unmarshal([]byte(data), &e); err != nil {
			t.Fatal(err)
		}
		if e != (followEvent{}) {
			return e
		}
	}
	t.Fatalf("끝났다는 말 없이 끊겼다: %v", sc.Err())
	return followEvent{}
}

func TestFollowOutlivesServerTimeouts(t *testing.T) {
	s := newStream(t, nil)
	res := s.open(t, followBody) // 로그가 아직 없어도 바로 응답한다
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "text/event-stream" || !strings.Contains(res.Header.Get("Cache-Control"), "no-store") {
		t.Fatalf("응답 %d %v", res.StatusCode, res.Header)
	}
	sc := bufio.NewScanner(res.Body)
	time.Sleep(600 * time.Millisecond) // 서버의 ReadTimeout, WriteTimeout 보다 길다
	s.write(t, "VALUE 1\n")
	if e := next(t, sc); e.Text != "VALUE 1\n" {
		t.Fatalf("%+v", e)
	}
	time.Sleep(400 * time.Millisecond)
	s.write(t, "가"[:1]) // 글자 가운데에서 나뉘어도 깨지지 않는다
	s.write(t, "가"[1:]+"\n")
	if e := next(t, sc); e.Text != "가\n" {
		t.Fatalf("%+v", e)
	}
	_ = s.in.Close()
	if e := next(t, sc); e.End != "ended" {
		t.Errorf("%+v", e)
	}
	if a := s.world.audits(); a != "web-1|" {
		t.Errorf("감사 기록: %s", a)
	}
	if s.world.user != "system:serviceaccount:kubescope-users:u-"+user1 || strings.Contains(s.logs.String(), "VALUE") {
		t.Errorf("신원 %s, 로그 %s", s.world.user, s.logs)
	}
}

// 열려 있는 동안 무엇이든 없어지면, 로그가 오든 안 오든 끊는다.
func TestFollowStopsWhenAccessIsLost(t *testing.T) {
	for what, want := range map[string]string{
		"session": "denied", "actor": "denied", "grant": "denied", "rbac": "denied",
		"replaced": "gone", "pod": "gone", "db": "unavailable", "kube": "unavailable",
	} {
		for _, quiet := range []bool{true, false} {
			t.Run(what, func(t *testing.T) {
				s := newStream(t, func(s *stream) {
					if !quiet {
						s.srv.follow.check = 100 * time.Millisecond
					}
				})
				sc := bufio.NewScanner(s.open(t, followBody).Body)
				s.write(t, "first\n")
				if e := next(t, sc); e.Text != "first\n" {
					t.Fatalf("%+v", e)
				}
				s.world.lose(what)
				if !quiet {
					time.Sleep(150 * time.Millisecond)
					go func() { _, _ = io.WriteString(s.in, "AFTER\n") }()
				}
				if e := next(t, sc); e.End != want || e.Text != "" {
					t.Errorf("%+v, 기대 %s", e, want)
				}
				if a := s.world.audits(); (a == "web-1| web-1|access_lost") != (want == "denied") {
					t.Errorf("감사 기록: %s", a)
				}
				if strings.Contains(s.logs.String(), "SECRET") {
					t.Errorf("오류의 내용이 나왔다: %s", s.logs)
				}
			})
		}
	}
}

// 확인한 뒤 로그를 여는 사이에 바뀌었으면 첫 글자도 보내지 않는다.
func TestFollowChecksAfterOpening(t *testing.T) {
	for what, want := range map[string]string{"replaced": "gone", "rbac": "denied", "session": "denied"} {
		t.Run(what, func(t *testing.T) {
			s := newStream(t, func(s *stream) {
				s.world.onOpen = what
				s.srv.follow.check = time.Hour // 정기 확인이 아니라 첫 글자 앞의 확인을 본다
			})
			sc := bufio.NewScanner(s.open(t, followBody).Body)
			go func() { _, _ = io.WriteString(s.in, "OTHER\n") }()
			if e := next(t, sc); e.End != want {
				t.Errorf("%+v, 기대 %s", e, want)
			}
		})
	}
}

func TestFollowRefused(t *testing.T) {
	for _, c := range []struct {
		name, body, lost string
		edit             func(f *world)
		status           int
		audits           string
	}{
		{name: "RBAC 거부", lost: "rbac", status: 403, audits: "web-1|kubernetes_forbidden"},
		{name: "KubeScope 권한 없음", lost: "grant", status: 404, audits: "web-1|not_found"},
		{name: "다시 만들어진 Pod", lost: "replaced", status: 404},
		{name: "로그인하지 않음", lost: "session", status: 401},
		{name: "사용 중지", lost: "actor", status: 403},
		{name: "API 서버 오류", lost: "kube", status: 502},
		{name: "재시작 전 로그", body: strings.Replace(followBody, "{", `{"previous":true,`, 1), status: 400},
		{name: "감사 기록 실패", edit: func(f *world) { f.auditErr = errors.New("db") }, status: 500, audits: "web-1|"},
	} {
		t.Run(c.name, func(t *testing.T) {
			s := newStream(t, func(s *stream) {
				s.world.lost = c.lost
				if c.edit != nil {
					c.edit(s.world)
				}
			})
			body := c.body
			if body == "" {
				body = followBody
			}
			if res := s.open(t, body); res.StatusCode != c.status {
				t.Errorf("응답 %d, 기대 %d", res.StatusCode, c.status)
			}
			if s.world.opened || s.world.audits() != c.audits {
				t.Errorf("로그를 열었나 %v, 감사 기록 %q", s.world.opened, s.world.audits())
			}
		})
	}
}

func TestFollowEnds(t *testing.T) {
	for _, c := range []struct {
		want string
		edit func(s *stream)
	}{
		{"timeout", func(s *stream) { s.srv.follow.max = 300 * time.Millisecond }},
		{"shutdown", func(s *stream) { time.AfterFunc(300*time.Millisecond, s.srv.Stop) }},
		{"logs_unavailable", func(s *stream) { s.world.openErr = apierrors.NewBadRequest("SECRET") }},
		{"denied", func(s *stream) {
			s.world.openErr = apierrors.NewForbidden(corev1.Resource("pods"), "x", errors.New("SECRET"))
		}},
		{"unavailable", func(s *stream) { s.world.openErr = errors.New("SECRET") }},
	} {
		t.Run(c.want, func(t *testing.T) {
			s := newStream(t, c.edit)
			if e := next(t, bufio.NewScanner(s.open(t, followBody).Body)); e.End != c.want {
				t.Errorf("%+v", e)
			}
			if strings.Contains(s.logs.String(), "SECRET") {
				t.Errorf("오류의 내용이 나왔다: %s", s.logs)
			}
		})
	}
	t.Run("limit", func(t *testing.T) {
		s := newStream(t, func(s *stream) { s.srv.follow.bytes = 10 })
		sc := bufio.NewScanner(s.open(t, followBody).Body)
		s.write(t, "0123456789")
		if e := next(t, sc); e.Text != "0123456789" {
			t.Errorf("%+v", e)
		}
		if e := next(t, sc); e.End != "limit" {
			t.Errorf("%+v", e)
		}
	})
}

func TestFollowSlots(t *testing.T) {
	s := newStream(t, nil)
	first := s.open(t, followBody)
	if res := s.open(t, followBody); res.StatusCode != 200 {
		t.Fatalf("두 번째 %d", res.StatusCode)
	}
	if res := s.open(t, followBody); res.StatusCode != 429 {
		t.Fatalf("세 번째 %d", res.StatusCode)
	}
	// 화면을 닫으면 자리가 난다.
	_ = first.Body.Close()
	s.http.Client().CloseIdleConnections()
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		s.srv.slots.mu.Lock()
		n := s.srv.slots.total
		s.srv.slots.mu.Unlock()
		if n <= 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("닫은 연결의 자리가 나지 않았다")
		}
	}

	var all slots
	for i := range followTotal {
		if !all.take(string(rune('a' + i))) {
			t.Fatalf("%d번째를 거부했다", i+1)
		}
	}
	if all.take("z") {
		t.Error("전체 제한을 넘었다")
	}
	all.release("a")
	if !all.take("z") {
		t.Error("빈자리를 쓰지 못한다")
	}
}

func TestWholeRunes(t *testing.T) {
	for in, want := range map[string]int{"": 0, "ab": 2, "가": 3, "a" + "가"[:2]: 1, "a" + "😀"[:3]: 1, "\xff": 1, "\x80\x80\x80\x80\x80": 5} {
		if got := wholeRunes([]byte(in)); got != want {
			t.Errorf("%q: %d, 기대 %d", in, got, want)
		}
	}
}

func TestFollowNeedsUser(t *testing.T) {
	p := ImpersonatePods(&rest.Config{})
	if _, err := p.CanReadLogs(context.Background(), "", "a", "b"); err == nil {
		t.Error("대신하지 않고 권한을 물었다")
	}
	if _, err := p.Follow(context.Background(), "", "a", "b", LogOptions{}); err == nil {
		t.Error("대신하지 않고 로그를 열었다")
	}
	if _, err := auth.Recheck(context.Background()); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("로그인하지 않은 요청을 확인했다: %v", err)
	}
}
