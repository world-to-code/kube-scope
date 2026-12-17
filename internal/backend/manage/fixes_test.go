package manage

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/github"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 필드 이름이 메서드 Fixes 와 겹치지 않게 다른 이름으로 품는다
type fixesAPI = Fixes

type fakeFixes struct {
	fixesAPI
	saved []store.FixIncoming
}

func (f *fakeFixes) HookFor(ctx context.Context, token string, now time.Time) (store.Hook, error) {
	return (&fakeChannels{}).HookFor(ctx, token, now)
}

func (f *fakeFixes) SaveFix(_ context.Context, h store.Hook, in store.FixIncoming) error {
	if h.Channel != "" {
		return access.ErrDenied
	}
	if err := in.Clean(); err != nil {
		return err
	}
	f.saved = append(f.saved, in)
	return nil
}

func TestFixHook(t *testing.T) {
	f := &fakeFixes{}
	mux := http.NewServeMux()
	New(nil, true, slog.New(slog.NewTextHandler(io.Discard, nil))).FixRoutes(mux, f)
	call := func(token, body string) int {
		r := httptest.NewRequest(http.MethodPost, "/hooks/fixes", strings.NewReader(body))
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w.Code
	}
	ok := `{"id":"f3a9c1aa00bb","state":"ready","kind":"config","place":"200.5","diff":"+a","targets":[{"kind":"StatefulSet","namespace":"demo","name":"loki"}]}`
	if c := call("", ok); c != http.StatusUnauthorized {
		t.Errorf("토큰 없이: %d", c)
	}
	if c := call("ksh_bound", ok); c != http.StatusForbidden {
		t.Errorf("채널에 묶인 토큰: %d", c)
	}
	if c := call("ksh_free", `{"id":"f3a9c1aa00bb","state":"ready","kind":"config","extra":1}`); c != http.StatusBadRequest {
		t.Errorf("모르는 필드: %d", c)
	}
	if c := call("ksh_free", `{"id":"nothex","state":"ready","kind":"config"}`); c != http.StatusBadRequest {
		t.Errorf("틀린 id: %d", c)
	}
	if c := call("ksh_free", strings.Repeat("x", fixHookBodyMax+10)); c != http.StatusRequestEntityTooLarge {
		t.Errorf("너무 큰 본문: %d", c)
	}
	if c := call("ksh_free", ok); c != http.StatusOK || len(f.saved) != 1 || f.saved[0].Place != "200.5" {
		t.Errorf("넣기: %d %+v", c, f.saved)
	}
	// 수정안 버튼과 진행 글의 Slack 채널: 이 수정안의 버튼만 남는다
	withActions := `{"id":"f3a9c1aa00bb","state":"ready","kind":"config","place":"200.5","slack":"C0123ABCD",` +
		`"actions":[{"id":"act_fix_pr","value":"f3a9c1aa00bb","label":"PR 올리기","style":"primary","confirm":{"title":"PR 올리기","text":"PR 로 올립니다.","ok":"확인"}},` +
		`{"id":"act_fix_pr","value":"000000000000","label":"남의 것"}]}`
	if c := call("ksh_free", withActions); c != http.StatusOK || len(f.saved) != 2 || f.saved[1].Slack != "C0123ABCD" || len(f.saved[1].Actions) != 1 {
		t.Errorf("버튼과 넣기: %d %+v", c, f.saved)
	}
}

type fakePulls map[string]*github.PullStatus

func (f fakePulls) Pull(_ context.Context, repo string, n int) *github.PullStatus {
	return f[repo+"#"+strconv.Itoa(n)]
}

func TestFixPull(t *testing.T) {
	s := New(nil, true, slog.New(slog.NewTextHandler(io.Discard, nil)))
	ctx, seven := context.Background(), 7
	if got := s.pullOf(ctx, store.Fix{Repo: "me/deploy"}); got.Reason != "no_pr" {
		t.Errorf("PR 없음: %+v", got)
	}
	if got := s.pullOf(ctx, store.Fix{Repo: "me/deploy", PR: &seven}); got.Reason != "not_linked" {
		t.Errorf("앱 없음: %+v", got)
	}
	s.Pulls = fakePulls{"me/deploy#7": {Number: 7, State: "open"}}
	if got := s.pullOf(ctx, store.Fix{Repo: "me/deploy", PR: &seven}); got.Pull == nil || got.Pull.Number != 7 || got.Reason != "" {
		t.Errorf("읽음: %+v", got)
	}
	if got := s.pullOf(ctx, store.Fix{Repo: "other/repo", PR: &seven}); got.Reason != "unreadable" {
		t.Errorf("못 읽음: %+v", got)
	}
}

type fakeReviews map[string]*github.PullReview

func (f fakeReviews) Review(_ context.Context, repo string, n int) *github.PullReview {
	return f[repo+"#"+strconv.Itoa(n)]
}

func TestFixReview(t *testing.T) {
	s := New(nil, true, slog.New(slog.NewTextHandler(io.Discard, nil)))
	ctx, seven := context.Background(), 7
	if got := s.reviewOf(ctx, store.Fix{Repo: "me/deploy"}); got.Reason != "no_pr" {
		t.Errorf("PR 없음: %+v", got)
	}
	if got := s.reviewOf(ctx, store.Fix{Repo: "me/deploy", PR: &seven}); got.Reason != "not_linked" {
		t.Errorf("앱 없음: %+v", got)
	}
	s.Reviews = fakeReviews{"me/deploy#7": {Number: 7, HeadSHA: "abc1234"}}
	if got := s.reviewOf(ctx, store.Fix{Repo: "me/deploy", PR: &seven}); got.Review == nil || got.Review.HeadSHA != "abc1234" || got.Reason != "" {
		t.Errorf("읽음: %+v", got)
	}
	if got := s.reviewOf(ctx, store.Fix{Repo: "other/repo", PR: &seven}); got.Reason != "unreadable" {
		t.Errorf("못 읽음: %+v", got)
	}
}
