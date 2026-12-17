package manage

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/github"
	"github.com/world-to-code/kube-scope/internal/backend/secretbox"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// reviewFixes 는 수정안 하나만 보이는 저장소다. 감사 기록을 모은다.
type reviewFixes struct {
	fixesAPI
	fix     store.Fix
	audited []map[string]any
	reasons []string
}

func (f *reviewFixes) FixDetail(_ context.Context, _ store.Actor, id string) (store.Fix, error) {
	if id != f.fix.ID {
		return store.Fix{}, access.ErrNotFound
	}
	return f.fix, nil
}

func (f *reviewFixes) AuditFixReview(_ context.Context, _ store.Actor, _ string, detail map[string]any, reason string) error {
	f.audited, f.reasons = append(f.audited, detail), append(f.reasons, reason)
	return nil
}

// reviewWriter 는 저장소마다 앱이 정해진 연결기다.
type reviewWriter struct {
	client    *github.Client
	apps      map[string]int64
	forgotten []string
}

func (w *reviewWriter) AppFor(_ context.Context, repo string) (int64, error) {
	return w.apps[repo], nil
}
func (w *reviewWriter) Forget(repo string, n int) { w.forgotten = append(w.forgotten, repo) }
func (w *reviewWriter) Client() *github.Client    { return w.client }

// oneUser 는 한 사람이 앱 77 로 이은 계정만 아는 저장소다.
type oneUser struct {
	GitHubUserStore
	user store.GitHubUser
}

func (o *oneUser) GitHubUsers(_ context.Context, id string) ([]store.GitHubUser, error) {
	if id != o.user.UserID {
		return nil, nil
	}
	return []store.GitHubUser{o.user}, nil
}

func TestFixReviewWrite(t *testing.T) {
	var sent []string
	gh := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		sent = append(sent, r.Method+" "+r.URL.Path+" "+r.Header.Get("Authorization")+" "+string(raw))
		switch {
		case strings.HasSuffix(r.URL.Path, "/comments/404/replies"):
			http.Error(w, `{"message":"Not Found"}`, http.StatusNotFound)
		case strings.HasSuffix(r.URL.Path, "/reviews"):
			w.WriteHeader(http.StatusUnprocessableEntity)
			w.Write([]byte(`{"message":"Unprocessable Entity","errors":["Can not approve your own pull request"]}`)) //nolint:errcheck
		default:
			w.WriteHeader(http.StatusCreated)
			w.Write([]byte(`{}`)) //nolint:errcheck
		}
	}))
	defer gh.Close()
	box, _ := secretbox.New(base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	sealed, _ := box.Seal([]byte("ghu_lead"), githubUserPurpose)
	pr := 7
	fixes := &reviewFixes{fix: store.Fix{ID: "f1", Repo: "o/r", PR: &pr}}
	writer := &reviewWriter{client: github.New(gh.URL, gh.URL), apps: map[string]int64{"o/r": 77}}
	s := New(nil, true, slog.New(slog.NewTextHandler(io.Discard, nil)))
	s.GitHub = &GitHubLink{Box: box, Client: github.New(gh.URL, gh.URL), PublicURL: site, Users: &oneUser{user: store.GitHubUser{UserID: "lead", AppID: 77, Login: "octo", Access: sealed}}}
	s.Reviews = fakeReviews{"o/r#7": {Number: 7, HeadSHA: "0123456789abcdef0123456789abcdef01234567"}}
	s.ReviewWrite = writer
	h := s.fixReviewWrite(fixes)

	call := func(who, fix, action, body string) (int, string) {
		t.Helper()
		r := httptest.NewRequest("POST", "/api/v1/fixes/"+fix+"/review/"+action, strings.NewReader(body))
		r.SetPathValue("id", fix)
		r.SetPathValue("action", action)
		_, err := h(r, store.Actor{ID: who, Name: who})
		if err == nil {
			return 204, ""
		}
		var ce *clientError
		switch {
		case errors.As(err, &ce):
			return ce.status, ce.code
		case errors.Is(err, access.ErrNotFound):
			return 404, "not_found"
		case errors.Is(err, access.ErrInvalid):
			return 400, "bad_request"
		}
		t.Fatalf("%s: %v", action, err)
		return 0, ""
	}

	if code, _ := call("lead", "f1", "merge", `{}`); code != 404 {
		t.Errorf("모르는 일: %d", code)
	}
	if code, _ := call("lead", "nope", "note", `{"body":"x"}`); code != 404 {
		t.Errorf("볼 수 없는 수정안: %d", code)
	}
	if code, why := call("stranger", "f1", "note", `{"body":"x"}`); code != 409 || why != "github_not_linked" {
		t.Errorf("잇지 않은 사람: %d %s", code, why)
	}
	// 줄 댓글: head 를 주지 않으면 읽어 둔 PR 의 head 로. 내 토큰으로 간다. 쓴 뒤 기억을 버린다.
	if code, why := call("lead", "f1", "comment", `{"comment":{"path":"a.yaml","line":3,"side":"RIGHT","body":"여기"}}`); code != 204 {
		t.Fatalf("줄 댓글: %d %s", code, why)
	}
	if !strings.HasPrefix(sent[0], "POST /repos/o/r/pulls/7/comments Bearer ghu_lead ") || !strings.Contains(sent[0], `"commit_id":"0123456789abcdef0123456789abcdef01234567"`) {
		t.Errorf("보낸 것: %s", sent[0])
	}
	if code, _ := call("lead", "f1", "reply", `{"replyTo":5,"body":"네"}`); code != 204 || len(writer.forgotten) != 2 {
		t.Errorf("답글: %d %v", code, writer.forgotten)
	}
	if code, why := call("lead", "f1", "reply", `{"replyTo":404,"body":"네"}`); code != 403 || why != "github_forbidden" {
		t.Errorf("권한 없는 저장소: %d %s", code, why)
	}
	if code, why := call("lead", "f1", "submit", `{"event":"APPROVE"}`); code != 400 || why != "github_rejected" {
		t.Errorf("GitHub 의 거절: %d %s", code, why)
	}
	if code, why := call("lead", "f1", "note", `{"body":""}`); code != 400 || why != "bad_request" {
		t.Errorf("빈 글: %d %s", code, why)
	}
	if code, _ := call("lead", "f1", "note", `{"body":"x","extra":1}`); code != 400 {
		t.Errorf("모르는 칸: %d", code)
	}
	// 앱이 설치되지 않은 저장소, PR 없는 수정안
	writer.apps = map[string]int64{}
	if code, why := call("lead", "f1", "note", `{"body":"x"}`); code != 409 || why != "unreadable" {
		t.Errorf("설치 안 됨: %d %s", code, why)
	}
	fixes.fix.PR = nil
	if code, why := call("lead", "f1", "note", `{"body":"x"}`); code != 409 || why != "no_pr" {
		t.Errorf("PR 없음: %d %s", code, why)
	}

	// 감사: 쓴 것과 GitHub 가 거절한 것만 (모양이 틀려 보내지 않은 것은 남기지 않는다). 글 내용은 없다.
	raw, _ := json.Marshal(fixes.audited)
	if len(fixes.audited) != 4 || strings.Join(fixes.reasons, ",") != ",,github_forbidden,github_rejected" || strings.Contains(string(raw), "여기") {
		t.Errorf("감사: %s %v", raw, fixes.reasons)
	}
	if fixes.audited[0]["github"] != "octo" || fixes.audited[0]["path"] != "a.yaml" {
		t.Errorf("감사 내용: %v", fixes.audited[0])
	}
}
