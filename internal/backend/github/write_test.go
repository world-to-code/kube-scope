package github

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWrites(t *testing.T) {
	type call struct {
		method, path, auth string
		body               map[string]any
	}
	var calls []call
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		calls = append(calls, call{r.Method, r.URL.Path, r.Header.Get("Authorization"), body})
		switch {
		case r.URL.Path == "/graphql":
			if strings.Contains(body["query"].(string), "unresolve") {
				w.Write([]byte(`{"errors":[{"type":"FORBIDDEN","message":"Resource not accessible by integration"}]}`)) //nolint:errcheck
				return
			}
			w.Write([]byte(`{"data":{"resolveReviewThread":{"thread":{"id":"T1","isResolved":true}}}}`)) //nolint:errcheck
		case strings.HasSuffix(r.URL.Path, "/reviews") && body["event"] == "REQUEST_CHANGES":
			w.WriteHeader(http.StatusUnprocessableEntity)
			w.Write([]byte(`{"message":"Unprocessable Entity","errors":["Can not request changes on your own pull request"]}`)) //nolint:errcheck
		default:
			w.WriteHeader(http.StatusCreated)
			w.Write([]byte(`{"id":1}`)) //nolint:errcheck
		}
	}))
	defer srv.Close()
	c := New(srv.URL, srv.URL)
	ctx := context.Background()
	head := "0123456789abcdef0123456789abcdef01234567"

	if err := c.CommentLine(ctx, "ghu_x", "o/r", 7, head, NewComment{Path: "a.yaml", Line: 12, StartLine: 10, Side: "RIGHT", Body: "여기"}); err != nil {
		t.Fatal(err)
	}
	got := calls[0]
	if got.method != "POST" || got.path != "/repos/o/r/pulls/7/comments" || got.auth != "Bearer ghu_x" || got.body["commit_id"] != head ||
		got.body["line"] != 12.0 || got.body["start_line"] != 10.0 || got.body["start_side"] != "RIGHT" || got.body["side"] != "RIGHT" {
		t.Errorf("줄 댓글: %+v", got)
	}
	if err := c.Reply(ctx, "ghu_x", "o/r", 7, 99, "네"); err != nil || calls[1].path != "/repos/o/r/pulls/7/comments/99/replies" || calls[1].body["body"] != "네" {
		t.Errorf("답글: %v %+v", err, calls[1])
	}
	if err := c.CommentPR(ctx, "ghu_x", "o/r", 7, "전체"); err != nil || calls[2].path != "/repos/o/r/issues/7/comments" {
		t.Errorf("전체 댓글: %v %+v", err, calls[2])
	}
	err := c.SubmitReview(ctx, "ghu_x", "o/r", 7, head, "COMMENT", "", []NewComment{{Path: "a.yaml", Line: 3, Side: "LEFT", Body: "지운 줄"}})
	if err != nil || calls[3].path != "/repos/o/r/pulls/7/reviews" || calls[3].body["event"] != "COMMENT" || calls[3].body["body"] != nil ||
		calls[3].body["comments"].([]any)[0].(map[string]any)["side"] != "LEFT" {
		t.Errorf("리뷰: %v %+v", err, calls[3])
	}
	if err := c.SubmitReview(ctx, "ghu_x", "o/r", 7, head, "APPROVE", "", nil); err != nil {
		t.Errorf("빈 승인: %v", err)
	}
	err = c.SubmitReview(ctx, "ghu_x", "o/r", 7, head, "REQUEST_CHANGES", "고쳐 주세요", nil)
	var he *HTTPError
	if !errors.As(err, &he) || he.Status != 422 || !strings.Contains(he.Message, "own pull request") || !errors.Is(err, ErrRefused) {
		t.Errorf("422: %v", err)
	}
	if err := c.ResolveThread(ctx, "ghu_x", "T1", true); err != nil {
		t.Errorf("해결: %v", err)
	}
	if err := c.ResolveThread(ctx, "ghu_x", "T1", false); !errors.As(err, &he) || he.Status != 403 {
		t.Errorf("GraphQL 거절: %v", err)
	}

	// 보낼 수 없는 모양은 GitHub 에 가지 않는다
	before := len(calls)
	for name, err := range map[string]error{
		"빈 글":      c.CommentLine(ctx, "t", "o/r", 7, head, NewComment{Path: "a", Line: 1, Side: "RIGHT"}),
		"틀린 쪽":     c.CommentLine(ctx, "t", "o/r", 7, head, NewComment{Path: "a", Line: 1, Side: "UP", Body: "x"}),
		"거꾸로 된 범위": c.CommentLine(ctx, "t", "o/r", 7, head, NewComment{Path: "a", Line: 3, StartLine: 5, Side: "RIGHT", Body: "x"}),
		"틀린 커밋":    c.CommentLine(ctx, "t", "o/r", 7, "nope", NewComment{Path: "a", Line: 1, Side: "RIGHT", Body: "x"}),
		"너무 긴 글":   c.Reply(ctx, "t", "o/r", 7, 1, strings.Repeat("가", BodyMax+1)),
		"틀린 저장소":   c.Reply(ctx, "t", "../x", 7, 1, "x"),
		"모르는 판정":   c.SubmitReview(ctx, "t", "o/r", 7, head, "MERGE", "x", nil),
		"빈 수정 요청":  c.SubmitReview(ctx, "t", "o/r", 7, head, "REQUEST_CHANGES", "", nil),
		"빈 스레드":    c.ResolveThread(ctx, "t", "", true),
	} {
		if !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if len(calls) != before {
		t.Errorf("모양이 틀린 것을 보냈다: %v", calls[before:])
	}
}
