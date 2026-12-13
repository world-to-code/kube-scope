package manage

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type chatLinksAPI = ChatLinks

type fakeChatLinks struct {
	chatLinksAPI
	codes    []store.ChatAccount
	linked   map[store.ChatAccount]store.Actor
	unlinked []string
	tokens   []string
	audited  []string
	tokenErr error
}

func (f *fakeChatLinks) HookFor(ctx context.Context, token string, now time.Time) (store.Hook, error) {
	return (&fakeChannels{}).HookFor(ctx, token, now)
}

func (f *fakeChatLinks) NamespaceNames(context.Context, string) ([]string, error) {
	return []string{"demo", "shop"}, nil
}

func (f *fakeChatLinks) CreateChatCode(_ context.Context, c store.ChatAccount, now time.Time) (string, time.Time, error) {
	f.codes = append(f.codes, c)
	return "abc_-123", now.Add(store.ChatCodeTTL), nil
}

func (f *fakeChatLinks) UnlinkChat(_ context.Context, hook string, c store.ChatAccount) (bool, error) {
	f.unlinked = append(f.unlinked, hook+":"+c.User)
	_, ok := f.linked[c]
	delete(f.linked, c)
	return ok, nil
}

func (f *fakeChatLinks) ChatUser(_ context.Context, c store.ChatAccount) (store.Actor, error) {
	a, ok := f.linked[c]
	if !ok {
		return store.Actor{}, store.ErrNotFound
	}
	a.Login = c.Login()
	return a, nil
}

func (f *fakeChatLinks) ChatToken(_ context.Context, who store.Actor, c store.ChatAccount, question string, _ time.Time) (string, error) {
	if f.tokenErr != nil {
		return "", f.tokenErr
	}
	f.tokens = append(f.tokens, who.ID+"/"+c.User+"/"+question)
	return "kst_chat", nil
}

func (f *fakeChatLinks) AuditChatDelegation(_ context.Context, who store.Actor, c store.ChatAccount, question string) error {
	f.audited = append(f.audited, who.ID+"/"+c.User+"/"+question)
	return nil
}

func TestChatHooks(t *testing.T) {
	slack := store.ChatAccount{Provider: "slack", Team: "T123", User: "U456"}
	f := &fakeChatLinks{linked: map[store.ChatAccount]store.Actor{slack: {ID: "u1", Name: "김개발"}}}
	srv := New(nil, true, slog.New(slog.NewTextHandler(io.Discard, nil)))
	srv.PublicURL = "https://scope.example.com"
	mux := http.NewServeMux()
	srv.ChatRoutes(mux, f)
	call := func(path, token, body string) (int, string) {
		r := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w.Code, strings.TrimSpace(w.Body.String())
	}
	account := `{"provider":"slack","team":"T123","user":"U456"}`

	// 받는 토큰이 없거나 채널에 묶였으면 못 쓴다
	for _, path := range []string{"/hooks/chat-links", "/hooks/chat-links/remove", "/hooks/chat-links/status", "/hooks/delegations"} {
		if c, _ := call(path, "", account); c != http.StatusUnauthorized {
			t.Errorf("%s 토큰 없음: %d", path, c)
		}
		if c, _ := call(path, "ksh_bound", account); c != http.StatusForbidden {
			t.Errorf("%s 채널 토큰: %d", path, c)
		}
	}
	// 모양이 틀린 본문
	for _, bad := range []string{`{}`, `{"provider":"slack","team":"T123"}`, `{"provider":"slack","team":"T 1","user":"U"}`,
		`{"provider":"slack","team":"T123","user":"U456","extra":1}`, `{"provider":"slack","team":"T123","user":"U456","question":"x"}`, `nope`} {
		if c, _ := call("/hooks/chat-links", "ksh_free", bad); c != http.StatusBadRequest {
			t.Errorf("잘못된 본문 %s: %d", bad, c)
		}
	}

	// 링크
	c, b := call("/hooks/chat-links", "ksh_free", account)
	if c != http.StatusOK || b != `{"expiresIn":600,"url":"https://scope.example.com/link/chat?code=abc_-123"}` || len(f.codes) != 1 || f.codes[0] != slack {
		t.Fatalf("링크: %d %s %+v", c, b, f.codes)
	}

	// 위임: 이어진 사람은 그 사람의 범위 (네임스페이스로 줄이지 않음). Scopes 가 없으면 토큰 없이 빈 범위
	ask := `{"provider":"slack","team":"T123","user":"U456","question":"loki 가 왜 재시작해?"}`
	c, b = call("/hooks/delegations", "ksh_free", ask)
	if c != http.StatusOK || b != `{"linked":true,"user":"김개발","scope":{"namespaces":[],"logs":[],"metrics":[],"cluster":false}}` || len(f.tokens) != 0 || len(f.audited) != 1 {
		t.Fatalf("범위 없는 위임: %d %s", c, b)
	}
	srv.Scopes = fakeScopes{}
	c, b = call("/hooks/delegations", "ksh_free", ask)
	var got struct {
		Linked bool
		User   string
		Token  string
		Scope  store.AgentScope
	}
	if err := json.Unmarshal([]byte(b), &got); c != http.StatusOK || err != nil || !got.Linked || got.Token != "kst_chat" || got.User != "김개발" ||
		!strings.Contains(b, `"scope":{"namespaces":["demo"],"logs":[],"metrics":[],"cluster":false}`) || f.tokens[0] != "u1/U456/loki 가 왜 재시작해?" {
		t.Fatalf("위임: %d %s %v", c, b, f.tokens)
	}
	// 토큰을 만들지 못하면 토큰 없이 빈 범위 (더 넓게 주지 않는다)
	f.tokenErr = errors.New("db")
	c, b = call("/hooks/delegations", "ksh_free", ask)
	if c != http.StatusOK || strings.Contains(b, `"token"`) || !strings.Contains(b, `"namespaces":[]`) || len(f.audited) != 2 {
		t.Fatalf("토큰 실패: %d %s", c, b)
	}
	f.tokenErr = nil
	// 상태: 토큰도 감사 기록도 만들지 않고 이어진 사람과 범위만
	tokens, audited := len(f.tokens), len(f.audited)
	c, b = call("/hooks/chat-links/status", "ksh_free", account)
	if c != http.StatusOK || b != `{"linked":true,"user":"김개발","scope":{"namespaces":["demo"],"logs":[],"metrics":[],"cluster":false}}` ||
		len(f.tokens) != tokens || len(f.audited) != audited {
		t.Fatalf("상태: %d %s", c, b)
	}
	if c, _ := call("/hooks/chat-links/status", "ksh_free", ask); c != http.StatusBadRequest {
		t.Errorf("질문이 붙은 상태: %d", c)
	}
	if c, b := call("/hooks/chat-links/status", "ksh_free", `{"provider":"slack","team":"T123","user":"U999"}`); c != http.StatusOK || b != `{"linked":false}` {
		t.Errorf("이어지지 않은 계정 상태: %d %s", c, b)
	}
	// 질문이 없으면 받지 않는다
	if c, _ := call("/hooks/delegations", "ksh_free", account); c != http.StatusBadRequest {
		t.Errorf("질문 없는 위임: %d", c)
	}
	// 이어지지 않은 계정
	if c, b := call("/hooks/delegations", "ksh_free", `{"provider":"slack","team":"T123","user":"U999","question":"x"}`); c != http.StatusOK || b != `{"linked":false}` {
		t.Errorf("이어지지 않은 계정: %d %s", c, b)
	}

	// 끊기
	if c, b := call("/hooks/chat-links/remove", "ksh_free", account); c != http.StatusOK || b != `{"removed":true}` {
		t.Errorf("끊기: %d %s", c, b)
	}
	if c, b := call("/hooks/chat-links/remove", "ksh_free", account); c != http.StatusOK || b != `{"removed":false}` || f.unlinked[1] != "h1:U456" {
		t.Errorf("다시 끊기: %d %s %v", c, b, f.unlinked)
	}

	// PUBLIC_URL 이 없으면 링크를 만들지 않는다
	srv.PublicURL = ""
	if c, _ := call("/hooks/chat-links", "ksh_free", account); c != http.StatusServiceUnavailable {
		t.Errorf("PUBLIC_URL 없음: %d", c)
	}
}
