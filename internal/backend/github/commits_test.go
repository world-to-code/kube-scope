package github

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestRepoOf(t *testing.T) {
	c := New("", "")
	for in, want := range map[string]string{
		"https://github.com/me/app":           "me/app",
		"https://github.com/me/app.git":       "me/app",
		"https://GitHub.com/me/app/":          "me/app",
		"git@github.com:me/app.git":           "me/app",
		"ssh://git@github.com/me/app.git":     "me/app",
		"https://gitlab.com/me/app":           "",
		"https://github.com.evil.io/me/app":   "",
		"https://github.com/me":               "",
		"https://github.com/me/app/tree/main": "",
		"https://git/x.git":                   "",
		"":                                    "",
	} {
		if got := c.RepoOf(in); got != want {
			t.Errorf("%q → %q, 기대 %q", in, got, want)
		}
	}
	if got := New("https://ghe.example", "").RepoOf("https://ghe.example/o/r.git"); got != "o/r" {
		t.Error(got)
	}
}

type fakeHub struct {
	mu    sync.Mutex
	calls []string
	pulls string
	down  bool
}

func (f *fakeHub) count(prefix string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, c := range f.calls {
		if strings.HasPrefix(c, prefix) {
			n++
		}
	}
	return n
}

func (f *fakeHub) serve(t *testing.T) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.calls = append(f.calls, r.Method+" "+r.URL.Path)
		pulls, down := f.pulls, f.down
		f.mu.Unlock()
		if down {
			http.Error(w, "boom", http.StatusBadGateway)
			return
		}
		switch r.Method + " " + r.URL.Path {
		case "GET /repos/me/deploy/installation":
			w.Write([]byte(`{"id":5}`))
		case "POST /app/installations/5/access_tokens":
			w.Write([]byte(`{"token":"ghs_x"}`))
		case "GET /repos/me/deploy/commits/abc1234":
			if r.Header.Get("Authorization") != "Bearer ghs_x" {
				t.Errorf("설치 토큰이 아니다")
			}
			w.Write([]byte(`{"sha":"abc1234def","html_url":"https://github.com/me/deploy/commit/abc1234def","author":{"login":"dev"},
			  "commit":{"message":"이미지 갱신 a2b1ea0\n\n본문은 보여 주지 않는다","author":{"name":"Dev Name","date":"2026-12-04T10:00:00Z"}}}`))
		case "GET /repos/me/deploy/commits/abc1234/pulls":
			w.Write([]byte(pulls))
		case "GET /repos/me/deploy/commits":
			if r.URL.Query().Get("path") != "apps/shop" || r.URL.Query().Get("sha") != "abc1234" || r.URL.Query().Get("per_page") != "1" {
				t.Errorf("경로 조회: %s", r.URL.RawQuery)
			}
			w.Write([]byte(`[{"sha":"0ld0ld0"}]`))
		default:
			http.Error(w, `{"message":"Not Found"}`, http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestLinkerCommit(t *testing.T) {
	_, pemKey := testKey(t)
	hub := &fakeHub{pulls: `[]`}
	c := New("", hub.serve(t).URL)
	now := time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC)
	c.Now = func() time.Time { return now }
	connected := true
	l := NewLinker(c, func(context.Context) []AppKey {
		if !connected {
			return nil
		}
		return []AppKey{{ID: 7, PEM: pemKey}}
	})
	ctx := context.Background()

	got := l.Commit(ctx, "https://github.com/me/deploy.git", "abc1234")
	if got == nil || got.Title != "이미지 갱신 a2b1ea0" || got.Author != "dev" || got.Repo != "me/deploy" || len(got.Pulls) != 0 || got.At.IsZero() {
		t.Fatalf("%+v", got)
	}
	// 기억한다: 다시 물어도 GitHub 에 가지 않는다
	l.Commit(ctx, "git@github.com:me/deploy.git", "abc1234")
	if n := hub.count("GET /repos/me/deploy/commits/abc1234"); n != 2 { // 커밋 1 + pulls 1
		t.Errorf("호출 %d번", n)
	}
	// PR 이 없던 커밋은 5분 뒤 다시 본다 (머지 직후에는 PR 연결이 늦게 붙는다). 토큰과 설치는 다시 받지 않는다
	hub.mu.Lock()
	hub.pulls = `[{"number":12,"title":"런북 추가","html_url":"https://github.com/me/deploy/pull/12","merged_at":"2026-12-04T09:59:00Z","user":{"login":"dev"}}]`
	hub.mu.Unlock()
	now = now.Add(6 * time.Minute)
	got = l.Commit(ctx, "https://github.com/me/deploy", "abc1234")
	if got == nil || len(got.Pulls) != 1 || got.Pulls[0].Number != 12 || got.Pulls[0].MergedAt == nil {
		t.Fatalf("%+v", got)
	}
	if hub.count("POST /app/installations") != 1 || hub.count("GET /repos/me/deploy/installation") != 1 {
		t.Errorf("토큰·설치를 다시 받았다: %v", hub.calls)
	}
	// PR 까지 찾은 커밋은 오래 기억한다
	now = now.Add(time.Hour)
	before := len(hub.calls)
	l.Commit(ctx, "https://github.com/me/deploy", "abc1234")
	if len(hub.calls) != before {
		t.Errorf("다시 물었다: %v", hub.calls[before:])
	}

	// 설치되지 않은 저장소, 이 GitHub 가 아닌 주소, 커밋이 아닌 값: nil. 뒤의 둘은 GitHub 에 묻지도 않는다
	before = len(hub.calls)
	if l.Commit(ctx, "https://gitlab.com/me/deploy", "abc1234") != nil || l.Commit(ctx, "https://github.com/me/deploy", "main") != nil || l.Commit(ctx, "https://github.com/me/deploy", "../x") != nil {
		t.Error("읽으면 안 되는 것을 읽었다")
	}
	if len(hub.calls) != before {
		t.Errorf("묻지 않아야 한다: %v", hub.calls[before:])
	}
	if l.Commit(ctx, "https://github.com/other/repo", "abc1234") != nil {
		t.Error("설치되지 않은 저장소")
	}
	l.Commit(ctx, "https://github.com/other/repo", "abc1234")
	if n := hub.count("GET /repos/other/repo/installation"); n != 1 {
		t.Errorf("설치 없음도 기억해야 한다: %d번", n)
	}
	// 연결을 끊으면 기억한 것도 주지 않는다
	connected = false
	if l.Commit(ctx, "https://github.com/me/deploy", "abc1234") != nil {
		t.Error("끊었는데 준다")
	}
	var none *Linker
	if none.Commit(ctx, "https://github.com/me/deploy", "abc1234") != nil {
		t.Error("nil Linker")
	}
}

func TestLinkerDoesNotRememberOutages(t *testing.T) {
	_, pemKey := testKey(t)
	hub := &fakeHub{pulls: `[]`, down: true}
	c := New("", hub.serve(t).URL)
	c.HTTP = &http.Client{Timeout: time.Second}
	l := NewLinker(c, func(context.Context) []AppKey { return []AppKey{{ID: 7, PEM: pemKey}} })
	// GitHub 장애(5xx)는 "설치 없음" 으로 기억하지 않는다: 돌아오면 바로 다시 읽는다.
	if l.Commit(context.Background(), "https://github.com/me/deploy", "abc1234") != nil {
		t.Fatal("장애인데 값을 줬다")
	}
	hub.mu.Lock()
	hub.down = false
	hub.mu.Unlock()
	if got := l.Commit(context.Background(), "https://github.com/me/deploy", "abc1234"); got == nil {
		t.Error("장애가 끝난 뒤에도 못 읽는다")
	}
}

// 배포 저장소의 "이미지 갱신 <sha>" 커밋에서 앱 저장소의 커밋과 PR 로 따라간다.
func TestLinkerFollowsTheSourceCommit(t *testing.T) {
	_, pemKey := testKey(t)
	var calls []string
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls = append(calls, r.Method+" "+r.URL.Path)
		mu.Unlock()
		switch r.Method + " " + r.URL.Path {
		case "GET /repos/me/deploy/installation", "GET /repos/me/app/installation":
			w.Write([]byte(`{"id":5}`))
		case "POST /app/installations/5/access_tokens":
			w.Write([]byte(`{"token":"ghs_x"}`))
		case "GET /app/installations":
			w.Write([]byte(`[{"id":5,"repository_selection":"selected","account":{"login":"me"}}]`))
		case "GET /installation/repositories":
			w.Write([]byte(`{"repositories":[{"full_name":"me/deploy"},{"full_name":"me/app"}]}`))
		case "GET /repos/me/deploy/commits/dddd111":
			w.Write([]byte(`{"sha":"dddd111000","html_url":"u1","commit":{"message":"chore(web): 이미지 갱신 a2b1ea0","author":{"name":"ci","date":"2026-12-04T10:00:00Z"}}}`))
		case "GET /repos/me/deploy/commits/dddd111/pulls", "GET /repos/me/deploy/commits/eeee222/pulls":
			w.Write([]byte(`[]`))
		case "GET /repos/me/app/commits/a2b1ea0":
			w.Write([]byte(`{"sha":"a2b1ea0fff","html_url":"u2","author":{"login":"dev"},"commit":{"message":"런북 추가 (abc9999 참고)","author":{"name":"dev","date":"2026-12-04T09:50:00Z"}}}`))
		case "GET /repos/me/app/commits/a2b1ea0/pulls":
			w.Write([]byte(`[{"number":31,"title":"런북: RuntimeGuardBlocked","html_url":"u3","user":{"login":"dev"}}]`))
		case "GET /repos/me/deploy/commits/ffff333":
			w.Write([]byte(`{"sha":"ffff333000","html_url":"u5","commit":{"message":"chore: bump images","author":{"name":"ci","date":"2026-12-04T12:00:00Z"}},"files":[{"patch":"-    newTag: 1111aaa\n+    newTag: a2b1ea0"}]}`))
		case "GET /repos/me/deploy/commits/ffff333/pulls":
			w.Write([]byte(`[]`))
		case "GET /repos/me/deploy/commits/eeee222":
			w.Write([]byte(`{"sha":"eeee222000","html_url":"u4","commit":{"message":"문서 고침 (오타 1234567 아님)","author":{"name":"me","date":"2026-12-04T11:00:00Z"}}}`))
		default:
			http.Error(w, `{"message":"No commit found"}`, http.StatusUnprocessableEntity)
		}
	}))
	defer srv.Close()
	l := NewLinker(New("", srv.URL), func(context.Context) []AppKey { return []AppKey{{ID: 7, PEM: pemKey}} })
	ctx := context.Background()

	c := l.Commit(ctx, "https://github.com/me/deploy", "dddd111")
	if c == nil || c.Source == nil || c.Source.Repo != "me/app" || c.Source.Title != "런북 추가 (abc9999 참고)" || len(c.Source.Pulls) != 1 || c.Source.Pulls[0].Number != 31 {
		t.Fatalf("%+v", c)
	}
	// 제목에 번호가 없으면 새로 넣은 이미지 태그로
	if c := l.Commit(ctx, "https://github.com/me/deploy", "ffff333"); c == nil || c.Source == nil || c.Source.SHA != "a2b1ea0fff" {
		t.Fatalf("태그로 원본: %+v", c)
	}
	// 한 단계만 따라간다 (원본의 제목에 또 번호가 있어도)
	if c.Source.Source != nil {
		t.Errorf("두 단계를 따라갔다: %+v", c.Source.Source)
	}
	// 원본에서 PR 을 찾았으면 오래 기억한다
	before := len(calls)
	l.Commit(ctx, "https://github.com/me/deploy", "dddd111")
	if len(calls) != before {
		t.Errorf("다시 물었다: %v", calls[before:])
	}
	// 제목의 번호가 어느 저장소의 커밋도 아니면 원본 없이 그대로
	if c := l.Commit(ctx, "https://github.com/me/deploy", "eeee222"); c == nil || c.Source != nil {
		t.Errorf("%+v", c)
	}
}

// 커밋 메시지의 #번호와 PR 이 닫는 이슈를 붙인다. PR 자신의 번호와 읽을 수 없는 번호는 뺀다.
func TestLinkerIssues(t *testing.T) {
	_, pemKey := testKey(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /repos/me/app/installation":
			w.Write([]byte(`{"id":5}`))
		case "POST /app/installations/5/access_tokens":
			w.Write([]byte(`{"token":"ghs_x"}`))
		case "GET /repos/me/app/commits/abc1234":
			w.Write([]byte(`{"sha":"abc1234000","html_url":"u","commit":{"message":"결제 재시도 고침 (#12)\n\nRefs #7, #404 색상 #fff 은 번호가 아니다","author":{"name":"dev","date":"2026-12-04T10:00:00Z"}}}`))
		case "GET /repos/me/app/commits/abc1234/pulls":
			w.Write([]byte(`[{"number":12,"title":"결제 재시도","html_url":"p12","body":"Closes #9\nsee #3","user":{"login":"dev"}}]`))
		case "GET /repos/me/app/issues/7":
			w.Write([]byte(`{"number":7,"title":"재시도가 두 번 나간다","html_url":"i7","state":"closed","user":{"login":"ops"}}`))
		case "GET /repos/me/app/issues/9":
			w.Write([]byte(`{"number":9,"title":"결제 실패","html_url":"i9","state":"open","user":{"login":"ops"}}`))
		default:
			http.Error(w, `{"message":"Not Found"}`, http.StatusNotFound)
		}
	}))
	defer srv.Close()
	l := NewLinker(New("", srv.URL), func(context.Context) []AppKey { return []AppKey{{ID: 7, PEM: pemKey}} })
	c := l.Commit(context.Background(), "https://github.com/me/app", "abc1234")
	if c == nil || len(c.Pulls) != 1 || len(c.Issues) != 2 || c.Issues[0].Number != 7 || c.Issues[0].State != "closed" || c.Issues[1].Number != 9 {
		t.Fatalf("%+v", c)
	}
}

// 앱이 여럿이면 저장소마다 그 저장소에 설치된 앱으로 읽는다 (개인 계정의 앱과 조직의 앱).
func TestLinkerPicksTheAppInstalledOnTheRepo(t *testing.T) {
	_, pemKey := testKey(t)
	var mu sync.Mutex
	asked := map[string]int{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked[r.Method+" "+r.URL.Path]++
		mu.Unlock()
		switch r.Method + " " + r.URL.Path {
		case "GET /repos/me/app/installation":
			w.Write([]byte(`{"id":5}`)) // 첫 앱이 가진 설치
		case "GET /repos/org/tool/installation":
			// 첫 앱(iss 7)은 모른다. 둘째 앱(iss 8)의 것이다.
			if issuerOf(r) == "8" {
				w.Write([]byte(`{"id":9}`))
				return
			}
			http.Error(w, `{"message":"Not Found"}`, http.StatusNotFound)
		case "POST /app/installations/5/access_tokens":
			w.Write([]byte(`{"token":"ghs_me"}`))
		case "POST /app/installations/9/access_tokens":
			if issuerOf(r) != "8" {
				http.Error(w, `{"message":"Not Found"}`, http.StatusNotFound)
				return
			}
			w.Write([]byte(`{"token":"ghs_org"}`))
		case "GET /repos/org/tool/commits/abc1234":
			if r.Header.Get("Authorization") != "Bearer ghs_org" && r.Header.Get("Authorization") != "token ghs_org" {
				http.Error(w, `{"message":"Not Found"}`, http.StatusNotFound)
				return
			}
			w.Write([]byte(`{"sha":"abc1234000","html_url":"u","commit":{"message":"조직의 커밋","author":{"name":"dev","date":"2026-12-04T10:00:00Z"}}}`))
		case "GET /repos/me/app/commits/abc1234":
			w.Write([]byte(`{"sha":"abc1234000","html_url":"u","commit":{"message":"내 커밋","author":{"name":"dev","date":"2026-12-04T10:00:00Z"}}}`))
		case "GET /repos/org/tool/commits/abc1234/pulls", "GET /repos/me/app/commits/abc1234/pulls":
			w.Write([]byte(`[]`))
		default:
			http.Error(w, `{"message":"Not Found"}`, http.StatusNotFound)
		}
	}))
	defer srv.Close()
	l := NewLinker(New("", srv.URL), func(context.Context) []AppKey { return []AppKey{{ID: 7, PEM: pemKey}, {ID: 8, PEM: pemKey}} })
	ctx := context.Background()
	if c := l.Commit(ctx, "https://github.com/org/tool", "abc1234"); c == nil || c.Title != "조직의 커밋" {
		t.Fatalf("조직 저장소: %+v", c)
	}
	if c := l.Commit(ctx, "https://github.com/me/app", "abc1234"); c == nil || c.Title != "내 커밋" {
		t.Fatalf("내 저장소: %+v", c)
	}
	if c := l.Commit(ctx, "https://github.com/nobody/x", "abc1234"); c != nil {
		t.Errorf("어느 앱도 설치되지 않은 저장소: %+v", c)
	}
}

// issuerOf 는 App JWT 의 iss(앱 ID)다. 서명은 보지 않는다 (시험 서버).
func issuerOf(r *http.Request) string {
	parts := strings.Split(strings.TrimPrefix(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), "token "), ".")
	if len(parts) != 3 {
		return ""
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return ""
	}
	var claims struct {
		Iss any `json:"iss"`
	}
	json.Unmarshal(raw, &claims)
	return fmt.Sprint(claims.Iss)
}

// 앱 경로를 마지막으로 바꾼 커밋: 한 번 물으면 기억한다 (그 시점의 답은 바뀌지 않는다).
func TestLinkerChanged(t *testing.T) {
	_, pemKey := testKey(t)
	hub := &fakeHub{pulls: `[]`}
	l := NewLinker(New("", hub.serve(t).URL), func(context.Context) []AppKey { return []AppKey{{ID: 7, PEM: pemKey}} })
	ctx := context.Background()
	if got := l.Changed(ctx, "https://github.com/me/deploy.git", "/apps/shop/", "abc1234"); got != "0ld0ld0" {
		t.Fatalf("%q", got)
	}
	l.Changed(ctx, "https://github.com/me/deploy.git", "apps/shop", "abc1234")
	if n := hub.count("GET /repos/me/deploy/commits"); n != 1 {
		t.Errorf("호출 %d번", n)
	}
	if got := l.Changed(ctx, "https://github.com/me/deploy.git", ".", "abc1234"); got != "" {
		t.Errorf("저장소 전체 경로는 묻지 않는다: %q", got)
	}
}

func TestAddedTags(t *testing.T) {
	files := []patchFile{{Patch: "@@ -30 +30 @@\n-          image: ghcr.io/me/app:1111aaa\n+          image: ghcr.io/me/app:a2b1ea0ffff\n+    newTag: a2b1ea0\n+  port: 8080\n+  digest: sha256:" + strings.Repeat("ab12", 16) + "\n"},
		{Patch: "+tag: \"deadbeef\"\n+++ b/x\n+ self: dddd111"}}
	if got := addedTags("dddd111000", files); len(got) != 1 || got[0] != "a2b1ea0ffff" {
		t.Fatalf("%v", got)
	}
	if got := addedTags("x", []patchFile{{Patch: "+image: a:1a2b3c4\n+image: b:9f8e7d6"}}); len(got) != 2 {
		t.Fatalf("두 태그: %v", got)
	}
}
