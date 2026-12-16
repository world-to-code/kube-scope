package github

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

func TestLinkerPull(t *testing.T) {
	_, pemKey := testKey(t)
	var mu sync.Mutex
	calls := map[string]int{}
	checks := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls[r.URL.Path]++
		status := checks
		mu.Unlock()
		switch r.URL.Path {
		case "/repos/me/deploy/installation":
			w.Write([]byte(`{"id":5}`))
		case "/app/installations/5/access_tokens":
			w.Write([]byte(`{"token":"ghs_x"}`))
		case "/repos/me/deploy/pulls/7":
			w.Write([]byte(`{"number":7,"title":"메모리 한도 올리기","html_url":"https://github.com/me/deploy/pull/7","state":"open","draft":false,
			  "merged":false,"user":{"login":"bot"},"head":{"sha":"abc1234def"}}`))
		case "/repos/me/deploy/pulls/7/reviews":
			w.Write([]byte(`[{"state":"CHANGES_REQUESTED","user":{"login":"kim"}},{"state":"COMMENTED","user":{"login":"kim"}},
			  {"state":"COMMENTED","user":{"login":"lee"}},{"state":"APPROVED","user":{"login":"kim"}},{"state":"PENDING","user":{"login":"park"}}]`))
		case "/repos/me/deploy/commits/abc1234def/check-runs":
			if status != http.StatusOK {
				http.Error(w, `{"message":"Resource not accessible by integration"}`, status)
				return
			}
			w.Write([]byte(`{"check_runs":[{"name":"test","status":"completed","conclusion":"success","html_url":"https://github.com/me/deploy/runs/1"},
			  {"name":"web","status":"in_progress","conclusion":null,"html_url":"https://github.com/me/deploy/runs/2"}]}`))
		case "/repos/me/deploy/pulls/8":
			w.Write([]byte(`{"number":8,"title":"x","html_url":"u","state":"closed","merged":true,"merged_at":"2026-12-16T01:00:00Z","merged_by":{"login":"kim"},"user":{"login":"bot"},"head":{"sha":"abc1234def"}}`))
		case "/repos/me/deploy/pulls/8/reviews":
			w.Write([]byte(`[]`))
		default:
			http.Error(w, `{"message":"Not Found"}`, http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	c := New("", srv.URL)
	now := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	c.Now = func() time.Time { return now }
	l := NewLinker(c, func(context.Context) []AppKey { return []AppKey{{ID: 7, PEM: pemKey}} })
	ctx := context.Background()

	p := l.Pull(ctx, "me/deploy", 7)
	if p == nil || p.State != "open" || p.Author != "bot" || p.Title != "메모리 한도 올리기" || p.NoChecks {
		t.Fatalf("%+v", p)
	}
	// 사람마다 마지막 판정. 판정 뒤의 코멘트는 판정을 덮지 않고, 작성 중(PENDING)은 뺀다
	if len(p.Reviews) != 2 || p.Reviews[0] != (Review{"kim", "APPROVED"}) || p.Reviews[1] != (Review{"lee", "COMMENTED"}) {
		t.Errorf("리뷰 %+v", p.Reviews)
	}
	if len(p.Checks) != 2 || p.Checks[0].Conclusion != "success" || p.Checks[1].Status != "in_progress" {
		t.Errorf("검사 %+v", p.Checks)
	}
	// 1분 동안은 기억한다
	l.Pull(ctx, "me/deploy", 7)
	if calls["/repos/me/deploy/pulls/7"] != 1 {
		t.Errorf("다시 읽었다 %v", calls)
	}
	// Checks 권한이 없으면 검사 없이, 그렇다고 표시
	mu.Lock()
	checks = http.StatusForbidden
	mu.Unlock()
	now = now.Add(2 * time.Minute)
	p = l.Pull(ctx, "me/deploy", 7)
	if p == nil || !p.NoChecks || len(p.Checks) != 0 || len(p.Reviews) != 2 {
		t.Fatalf("%+v", p)
	}
	// 병합된 PR
	p = l.Pull(ctx, "me/deploy", 8)
	if p == nil || p.State != "merged" || p.MergedBy != "kim" || p.MergedAt == nil {
		t.Fatalf("%+v", p)
	}
	// 설치되지 않은 저장소, 모양이 틀린 입력
	if l.Pull(ctx, "other/repo", 1) != nil || l.Pull(ctx, "../x", 1) != nil || l.Pull(ctx, "me/deploy", 0) != nil {
		t.Error("nil 이어야 한다")
	}
	var none *Linker
	if none.Pull(ctx, "me/deploy", 7) != nil {
		t.Error("nil Linker")
	}
}
