package github

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestLinkerReview(t *testing.T) {
	_, pemKey := testKey(t)
	var mu sync.Mutex
	calls := map[string]int{}
	graphql := http.StatusOK
	var query map[string]any
	big := strings.Repeat("+x\n", reviewPatchMax/3+10)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls[r.URL.Path]++
		gq := graphql
		mu.Unlock()
		switch r.URL.Path {
		case "/repos/me/deploy/installation":
			w.Write([]byte(`{"id":5}`))
		case "/app/installations/5/access_tokens":
			w.Write([]byte(`{"token":"ghs_x"}`))
		case "/repos/me/deploy/pulls/7":
			w.Write([]byte(`{"number":7,"created_at":"2026-12-16T01:00:00Z","html_url":"https://github.com/me/deploy/pull/7","body":"메모리 올리기","user":{"login":"bot"},"head":{"sha":"abc1234def"}}`))
		case "/repos/me/deploy/pulls/7/files":
			b, _ := json.Marshal([]map[string]any{
				{"filename": "apps/web/values.yaml", "status": "modified", "additions": 1, "deletions": 1, "patch": "@@ -10,3 +10,3 @@\n resources:\n-  memory: 128Mi\n+  memory: 256Mi"},
				{"filename": "big.yaml", "status": "added", "additions": 9000, "deletions": 0, "patch": big},
				{"filename": "logo.png", "status": "added", "additions": 0, "deletions": 0},
				{"filename": "new.yaml", "previous_filename": "old.yaml", "status": "renamed", "additions": 2, "deletions": 0},
			})
			w.Write(b)
		case "/graphql":
			if gq != http.StatusOK {
				w.Write([]byte(`{"errors":[{"message":"Resource not accessible by integration"}]}`))
				return
			}
			raw, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(raw, &query)
			w.Write([]byte(`{"data":{"repository":{"pullRequest":{"reviewThreads":{"nodes":[
			 {"id":"T1","isResolved":false,"isOutdated":false,"path":"apps/web/values.yaml","line":12,"startLine":11,"diffSide":"RIGHT",
			  "comments":{"nodes":[{"databaseId":101,"author":{"login":"kim"},"body":"limits 도 같이?","createdAt":"2026-12-16T02:00:00Z","url":"https://github.com/c/101"},
			                       {"databaseId":102,"author":null,"body":"네","createdAt":"2026-12-16T02:05:00Z","url":"u"}]}},
			 {"id":"T2","isResolved":true,"isOutdated":true,"path":"apps/web/values.yaml","line":null,"startLine":null,"diffSide":"LEFT","comments":{"nodes":[]}}]}}}}}`))
		case "/repos/me/deploy/issues/7/timeline":
			w.Write([]byte(`[
			 {"event":"review_requested","actor":{"login":"bot"},"created_at":"2026-12-16T01:01:00Z","requested_reviewer":{"login":"kim"}},
			 {"event":"committed","sha":"abc1234def","message":"memory 올리기\n\n자세히","author":{"name":"kube-chatops","date":"2026-12-16T00:59:00Z"}},
			 {"event":"reviewed","user":{"login":"kim"},"state":"changes_requested","body":"limits 도","submitted_at":"2026-12-16T02:00:00Z","html_url":"https://github.com/r/1"},
			 {"event":"commented","actor":{"login":"lee"},"body":"좋아요","created_at":"2026-12-16T02:10:00Z","html_url":"https://github.com/i/1"},
			 {"event":"labeled","actor":{"login":"bot"},"created_at":"2026-12-16T02:11:00Z"},
			 {"event":"merged","actor":{"login":"kim"},"commit_id":"fff1234aaa","created_at":"2026-12-16T03:00:00Z"}]`))
		default:
			http.Error(w, `{"message":"Not Found"}`, http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	c := New("", srv.URL)
	now := time.Date(2026, 12, 16, 4, 0, 0, 0, time.UTC)
	c.Now = func() time.Time { return now }
	l := NewLinker(c, func(context.Context) []AppKey { return []AppKey{{ID: 7, PEM: pemKey}} })
	ctx := context.Background()

	r := l.Review(ctx, "me/deploy", 7)
	if r == nil || r.HeadSHA != "abc1234def" || r.NoThreads {
		t.Fatalf("%+v", r)
	}
	if len(r.Files) != 4 || r.Files[0].Patch == "" || r.Files[0].Truncated {
		t.Fatalf("파일 %+v", r.Files)
	}
	if f := r.Files[1]; f.Patch != "" || !f.Truncated {
		t.Errorf("너무 큰 patch 는 빼고 표시: %+v", f)
	}
	if f := r.Files[2]; f.Truncated {
		t.Errorf("바뀐 줄이 없는 이진 파일은 잘린 것이 아니다: %+v", f)
	}
	if f := r.Files[3]; f.PrevPath != "old.yaml" || !f.Truncated {
		t.Errorf("이름 바꿈: %+v", f)
	}
	if v, _ := query["variables"].(map[string]any); v["o"] != "me" || v["r"] != "deploy" || v["n"] != float64(7) {
		t.Errorf("GraphQL 변수 %v", query["variables"])
	}
	if len(r.Threads) != 2 {
		t.Fatalf("스레드 %+v", r.Threads)
	}
	if th := r.Threads[0]; th.Line != 12 || th.StartLine != 11 || th.Side != "RIGHT" || len(th.Comments) != 2 || th.Comments[0].Author != "kim" || th.Comments[1].Author != "" {
		t.Errorf("스레드 1 %+v", th)
	}
	if th := r.Threads[1]; th.Line != 0 || !th.Outdated || !th.Resolved || th.Side != "LEFT" {
		t.Errorf("낡은 스레드 %+v", th)
	}
	kinds := []string{}
	for _, e := range r.Events {
		kinds = append(kinds, e.Kind)
	}
	if got := strings.Join(kinds, ","); got != "committed,opened,review_requested,reviewed,commented,merged" {
		t.Errorf("시각 순, 모르는 일은 뺀다: %s", got)
	}
	for _, e := range r.Events {
		switch e.Kind {
		case "committed":
			if e.Text != "memory 올리기" || e.Actor != "kube-chatops" || e.SHA != "abc1234def" {
				t.Errorf("커밋 %+v", e)
			}
		case "reviewed":
			if e.State != "CHANGES_REQUESTED" || e.Actor != "kim" {
				t.Errorf("리뷰 %+v", e)
			}
		case "review_requested":
			if e.Target != "kim" {
				t.Errorf("리뷰 요청 %+v", e)
			}
		case "opened":
			if e.Actor != "bot" || e.Text != "메모리 올리기" {
				t.Errorf("열림 %+v", e)
			}
		}
	}

	// 1분 동안 기억한다
	l.Review(ctx, "me/deploy", 7)
	if calls["/repos/me/deploy/pulls/7/files"] != 1 {
		t.Errorf("다시 읽었다 %v", calls)
	}
	// 스레드를 못 읽어도 파일과 차례는 보인다
	mu.Lock()
	graphql = http.StatusForbidden
	mu.Unlock()
	now = now.Add(2 * time.Minute)
	r = l.Review(ctx, "me/deploy", 7)
	if r == nil || !r.NoThreads || len(r.Threads) != 0 || len(r.Files) != 4 {
		t.Fatalf("%+v", r)
	}
	// 없는 PR 은 nil, 이상한 저장소 이름은 묻지 않는다
	if l.Review(ctx, "me/deploy", 9) != nil || l.Review(ctx, "../x", 7) != nil || l.Review(ctx, "me/deploy", 0) != nil {
		t.Error("읽을 수 없는 PR")
	}
}
