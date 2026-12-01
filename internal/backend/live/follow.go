package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	followPerUser = 2
	followTotal   = 10
	followChunk   = 32 << 10
	recheckLimit  = 5 * time.Second
)

// followLimits 는 이어보기 연결 하나의 제한이다.
type followLimits struct {
	check time.Duration // 권한을 다시 확인하는 간격. 확인이 끝날 때까지 로그를 보내지 않는다
	max   time.Duration
	write time.Duration // 받는 쪽이 느리면 끊는다
	bytes int
}

var defaultFollow = followLimits{check: 10 * time.Second, max: 10 * time.Minute, write: 10 * time.Second, bytes: 5 << 20}

// slots 는 동시에 열린 연결을 센다.
type slots struct {
	mu    sync.Mutex
	users map[string]int
	total int
}

func (s *slots) take(user string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.total >= followTotal || s.users[user] >= followPerUser {
		return false
	}
	if s.users == nil {
		s.users = map[string]int{}
	}
	s.users[user]++
	s.total++
	return true
}

func (s *slots) release(user string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.total--
	if s.users[user]--; s.users[user] == 0 {
		delete(s.users, user)
	}
}

// followEvent 는 보내는 것 하나다. 비어 있으면 연결을 유지하는 신호다.
type followEvent struct {
	Text string `json:"text,omitempty"`
	// End 는 끝난 이유다: ended, gone, denied, logs_unavailable, unavailable, timeout, limit, shutdown
	End string `json:"end,omitempty"`
}

// followLogs 는 새 로그를 계속 보낸다 (text/event-stream).
// 열려 있는 동안에도 처음과 같은 것을 되풀이해 확인하고, 하나라도 실패하거나 확인하지 못하면 끊는다.
func (s *Server) followLogs(w http.ResponseWriter, r *http.Request) {
	// no-transform: 중간에서 압축하려고 모아 두지 않게 한다.
	w.Header().Set("Cache-Control", "no-store, no-transform")
	setup, cancelSetup := context.WithTimeout(r.Context(), requestTimeout)
	defer cancelSetup()
	t, ok := s.logTarget(setup, w, r, true)
	if !ok {
		return
	}
	if !s.slots.take(t.who.ID) {
		fail(w, http.StatusTooManyRequests, "too_many_streams", "이어보기를 너무 많이 열었습니다. 다른 이어보기를 멈추고 다시 시도하세요")
		return
	}
	defer s.slots.release(t.who.ID)

	// 로그가 아직 없으면 API 서버가 첫 줄까지 응답하지 않는다. 그래서 로그를 열기 전에 권한과 UID 를 따로 확인한다.
	if err := s.podAccess(setup, t); err != nil {
		s.failLogs(setup, w, t, err)
		return
	}
	if err := t.record(setup, ""); err != nil {
		s.internal(w, "감사 기록", err)
		return
	}
	rc := http.NewResponseController(w)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Accel-Buffering", "no")
	send := func(e followEvent) bool {
		raw, err := json.Marshal(e)
		if err != nil || rc.SetWriteDeadline(time.Now().Add(s.follow.write)) != nil {
			return false
		}
		if _, err := fmt.Fprintf(w, "data: %s\n\n", raw); err != nil {
			return false
		}
		return rc.Flush() == nil
	}

	ctx, cancel := context.WithTimeout(r.Context(), s.follow.max)
	defer cancel()
	defer context.AfterFunc(s.stopping, cancel)()
	// stop 은 연결을 끝낸다. 시간이 다 됐거나 프로그램이 꺼지는 중이면 err 보다 그것이 이유다.
	stop := func(err error) {
		switch {
		case s.stopping.Err() != nil:
			send(followEvent{End: "shutdown"})
		case errors.Is(ctx.Err(), context.DeadlineExceeded):
			send(followEvent{End: "timeout"})
		case ctx.Err() != nil: // 화면이 끊었다
		default:
			send(followEvent{End: s.endReason(ctx, t, err)})
		}
	}
	if !send(followEvent{}) {
		return
	}

	chunks := make(chan string)
	ended := make(chan error, 1)
	go func() { ended <- s.pump(ctx, t, chunks) }()
	tick := time.NewTicker(s.follow.check)
	defer tick.Stop()
	var checked time.Time // 로그를 연 뒤에 확인한 시각. 첫 글자를 보내기 전에 반드시 확인한다
	sent := 0
	for {
		select {
		case <-ctx.Done():
			stop(nil)
			return
		case err := <-ended:
			stop(err)
			return
		case <-tick.C:
			if err := s.recheck(ctx, t); err != nil {
				stop(err)
				return
			}
			if !checked.IsZero() {
				checked = time.Now()
			}
			if !send(followEvent{}) {
				return
			}
		case text := <-chunks:
			// 로그가 쉬지 않고 와도 확인이 밀리지 않는다.
			if checked.IsZero() || time.Since(checked) >= s.follow.check {
				if err := s.recheck(ctx, t); err != nil {
					stop(err)
					return
				}
				checked = time.Now()
			}
			if !send(followEvent{Text: text}) {
				return
			}
			if sent += len(text); sent >= s.follow.bytes {
				send(followEvent{End: "limit"})
				return
			}
		}
	}
}

// pump 는 로그를 읽어 out 에 넣는다. 다 읽으면 nil 이다.
func (s *Server) pump(ctx context.Context, t *logTarget, out chan<- string) error {
	body, err := s.pods.Follow(ctx, t.username, t.in.Namespace, t.in.Name, LogOptions{Container: t.in.Container, Lines: t.in.Lines})
	if err != nil {
		return err
	}
	defer func() { _ = body.Close() }()
	buf := make([]byte, followChunk)
	n := 0
	for {
		m, err := body.Read(buf[n:])
		n += m
		cut := n
		if err == nil {
			cut = wholeRunes(buf[:n])
		}
		if cut > 0 {
			select {
			case out <- strings.ToValidUTF8(string(buf[:cut]), "�"):
			case <-ctx.Done():
				return ctx.Err()
			}
			n = copy(buf, buf[cut:n])
		}
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

// wholeRunes 는 끝에서 잘린 글자를 뺀 길이다.
func wholeRunes(b []byte) int {
	for i := len(b) - 1; i >= 0 && i >= len(b)-utf8.UTFMax; i-- {
		if utf8.RuneStart(b[i]) {
			if utf8.FullRune(b[i:]) {
				return len(b)
			}
			return i
		}
	}
	return len(b)
}

// errAccessLost 는 열려 있는 동안 로그인이 끝났거나 KubeScope 권한이 없어진 것이다.
var errAccessLost = errors.New("권한이 없어졌다")

// recheck 는 로그인, 계정, KubeScope 권한, 쿠버네티스 권한과 UID 를 처음부터 다시 확인한다.
func (s *Server) recheck(ctx context.Context, t *logTarget) error {
	ctx, cancel := context.WithTimeout(ctx, recheckLimit)
	defer cancel()
	if err := s.stillAllowed(ctx, t.who.ID, t.scope(), t.in.UID, access.PodLogs); err != nil {
		return err
	}
	return s.podAccess(ctx, t)
}

// stillAllowed 는 로그인, 계정, KubeScope 권한을 다시 확인한다. 하나라도 없어졌으면 errAccessLost 다.
func (s *Server) stillAllowed(ctx context.Context, id string, scope access.Scope, uid string, p access.Permission) error {
	session, err := auth.Recheck(ctx)
	if errors.Is(err, store.ErrNotFound) {
		return errAccessLost
	}
	if err != nil {
		return err
	}
	who, err := s.store.ActorFor(ctx, session.Issuer, session.Subject)
	if errors.Is(err, store.ErrNotFound) || err == nil && who.ID != id {
		return errAccessLost
	}
	if err != nil {
		return err
	}
	can, err := s.checker(ctx, id, scope, uid)
	if err != nil {
		return err
	}
	if !can(p) {
		return errAccessLost
	}
	return nil
}

// endReason 은 화면에 알릴 이유다. 권한 때문이면 감사 기록도 남긴다.
func (s *Server) endReason(ctx context.Context, t *logTarget, err error) string {
	switch {
	case err == nil:
		return "ended"
	case errors.Is(err, errAccessLost), apierrors.IsForbidden(err):
		actx, cancel := context.WithTimeout(context.WithoutCancel(ctx), recheckLimit)
		defer cancel()
		if err := t.record(actx, "access_lost"); err != nil {
			s.log.Error("감사 기록 실패", "error", err)
		}
		return "denied"
	case apierrors.IsNotFound(err), errors.Is(err, errReplaced):
		return "gone"
	case apierrors.IsBadRequest(err):
		return "logs_unavailable"
	}
	s.log.Error("로그 이어보기 실패", "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
	return "unavailable"
}
