package manage

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type talkFixes struct {
	fixesAPI
	calls []string
	err   error
}

func (f *talkFixes) note(s string, a ...any) error {
	f.calls = append(f.calls, fmt.Sprintf(s, a...))
	return f.err
}
func (f *talkFixes) InviteFix(_ context.Context, _ store.Actor, id, user string) error {
	return f.note("invite %s %s", id, user)
}
func (f *talkFixes) UninviteFix(_ context.Context, _ store.Actor, id, user string) error {
	return f.note("uninvite %s %s", id, user)
}
func (f *talkFixes) CommentFix(_ context.Context, _ store.Actor, id string, in store.NewFixComment) error {
	return f.note("comment %s %s %d", id, in.Body, *in.Line)
}
func (f *talkFixes) ResolveFixComment(_ context.Context, _ store.Actor, id string, c int64, on bool) error {
	return f.note("resolve %s %d %v", id, c, on)
}
func (f *talkFixes) DeleteFixComment(_ context.Context, _ store.Actor, id string, c int64) error {
	return f.note("delete %s %d", id, c)
}
func (f *talkFixes) ReviseFix(_ context.Context, _ store.Actor, id string, c []int64) error {
	return f.note("revise %s %v", id, c)
}

func (f *talkFixes) SeeFix(_ context.Context, _ store.Actor, id string, c int64, round int) error {
	return f.note("see %s %d %d", id, c, round)
}

func TestFixTalkRoutes(t *testing.T) {
	f := &talkFixes{}
	mux := http.NewServeMux()
	s := New(nil, true, slog.New(slog.NewTextHandler(io.Discard, nil)))
	for pattern, h := range fixTalkHandlers(f) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			out, err := h(r, store.Actor{ID: "u"})
			s.answer(w, r, out, err)
		})
	}
	call := func(method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/v1/fixes/f1"+path, strings.NewReader(body))
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	for _, c := range [][4]string{
		{"PUT", "/members/u1", "", "invite f1 u1"}, {"DELETE", "/members/u1", "", "uninvite f1 u1"},
		{"POST", "/comments", `{"body":"x","line":2,"draft":"d"}`, "comment f1 x 2"},
		{"PUT", "/comments/7/resolved", `{"resolved":false}`, "resolve f1 7 false"},
		{"DELETE", "/comments/7", "", "delete f1 7"}, {"POST", "/revise", `{"comments":[3,1]}`, "revise f1 [3 1]"},
		{"PUT", "/seen", `{"comment":7,"round":2}`, "see f1 7 2"},
	} {
		f.calls = nil
		if w := call(c[0], c[1], c[2]); w.Code != http.StatusNoContent || len(f.calls) != 1 || f.calls[0] != c[3] {
			t.Errorf("%s %s: %d %v", c[0], c[1], w.Code, f.calls)
		}
	}
	f.calls = nil
	for _, c := range [][3]string{{"PUT", "/comments/x/resolved", `{"resolved":true}`}, {"PUT", "/comments/7/resolved", `{}`}, {"DELETE", "/comments/x", ""}, {"POST", "/revise", `{"all":true}`}} {
		if w := call(c[0], c[1], c[2]); w.Code != http.StatusBadRequest || len(f.calls) != 0 {
			t.Errorf("틀린 요청 %v: %d %v", c, w.Code, f.calls)
		}
	}
	for err, code := range map[error]string{store.ErrDraftChanged: "draft_changed", store.ErrTalkClosed: "talk_closed", store.ErrPickChanged: "pick_changed"} {
		f.err = err
		if w := call("POST", "/revise", `{"comments":[1]}`); w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), code) {
			t.Errorf("%v: %d %s", err, w.Code, w.Body)
		}
	}
}
