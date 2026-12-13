package manage

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// ChatLinks 는 대화 도구(Slack 등) 계정 연결이 쓰는 저장소다.
type ChatLinks interface {
	HookFor(ctx context.Context, token string, now time.Time) (store.Hook, error)
	NamespaceNames(ctx context.Context, cluster string) ([]string, error)
	CreateChatCode(ctx context.Context, c store.ChatAccount, now time.Time) (string, time.Time, error)
	ChatCodeInfo(ctx context.Context, code string, now time.Time) (store.ChatCode, error)
	ClaimChatLink(ctx context.Context, who store.Actor, code string, now time.Time) (store.ChatLink, error)
	ChatLinks(ctx context.Context, who store.Actor) ([]store.ChatLink, error)
	RemoveChatLink(ctx context.Context, who store.Actor, id string) error
	UnlinkChat(ctx context.Context, hook string, c store.ChatAccount) (bool, error)
	ChatUser(ctx context.Context, c store.ChatAccount) (store.Actor, error)
	ChatToken(ctx context.Context, who store.Actor, c store.ChatAccount, question string, now time.Time) (string, error)
	AuditChatDelegation(ctx context.Context, who store.Actor, c store.ChatAccount, question string) error
}

// chatLinkPath 는 연결 링크가 여는 화면이다.
const chatLinkPath = "/link/chat"

// ChatRoutes 는 대화 도구 계정 연결의 엔드포인트를 단다. 화면용은 로그인 세션, /hooks/ 는 채널에 묶이지 않은 받는 토큰(챗봇)으로 들어온다.
func (s *Server) ChatRoutes(mux *http.ServeMux, c ChatLinks) {
	for pattern, h := range map[string]handler{
		"GET /api/v1/chat-links":         func(r *http.Request, who store.Actor) (any, error) { return list(c.ChatLinks(r.Context(), who)) },
		"GET /api/v1/chat-links/code":    s.chatCode(c),
		"POST /api/v1/chat-links/claim":  s.claimChatLink(c),
		"DELETE /api/v1/chat-links/{id}": s.remove(c.RemoveChatLink),
	} {
		mux.Handle(pattern, s.wrap(h))
	}
	mux.Handle("POST "+auth.HookPath+"chat-links", s.chatHook(c, s.chatLinkCode))
	mux.Handle("POST "+auth.HookPath+"chat-links/remove", s.chatHook(c, s.chatUnlink))
	mux.Handle("POST "+auth.HookPath+"chat-links/status", s.chatHook(c, s.chatStatus))
	mux.Handle("POST "+auth.HookPath+"delegations", s.chatHook(c, s.chatDelegate))
}

func (s *Server) chatCode(c ChatLinks) handler {
	return func(r *http.Request, _ store.Actor) (any, error) {
		return c.ChatCodeInfo(r.Context(), r.URL.Query().Get("code"), time.Now())
	}
}

func (s *Server) claimChatLink(c ChatLinks) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct{ Code string }
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return c.ClaimChatLink(r.Context(), who, in.Code, time.Now())
	}
}

// chatRequest 는 챗봇이 보내는 본문이다. Question 은 /hooks/delegations 에서만 받는다.
type chatRequest struct {
	Provider string  `json:"provider"`
	Team     string  `json:"team"`
	User     string  `json:"user"`
	Question *string `json:"question"`
}

func (in chatRequest) account() store.ChatAccount {
	return store.ChatAccount{Provider: in.Provider, Team: in.Team, User: in.User}
}

type chatHandler func(ctx context.Context, c ChatLinks, h store.Hook, in chatRequest) (any, error)

// chatHookBodyMax 는 챗봇 본문의 크기다 (질문 글이 들어가도 넉넉하게).
const chatHookBodyMax = 64 << 10

// chatHook 은 챗봇의 요청을 받는다. 채널에 묶인 받는 토큰은 쓰지 못한다 (/hooks/questions 와 같다).
func (s *Server) chatHook(c ChatLinks, do chatHandler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		h, ok := s.hookFor(ctx, w, r, c)
		if !ok {
			return
		}
		if h.Channel != "" {
			reply(w, http.StatusForbidden, problem("forbidden", "채널에 묶인 토큰으로는 계정 연결을 쓸 수 없습니다"))
			return
		}
		raw, err := io.ReadAll(io.LimitReader(r.Body, chatHookBodyMax+1))
		if err != nil || len(raw) > chatHookBodyMax {
			reply(w, http.StatusRequestEntityTooLarge, problem("too_large", "너무 큽니다"))
			return
		}
		var in chatRequest
		if err := strictJSON(raw, &in); err != nil || !in.account().Valid() {
			reply(w, http.StatusBadRequest, problem("bad_request", "provider, team, user 가 필요합니다 (64자까지 영문·숫자·_.-)"))
			return
		}
		out, err := do(ctx, c, h, in)
		switch {
		case errors.Is(err, access.ErrInvalid):
			reply(w, http.StatusBadRequest, problem("bad_request", "형식이 맞지 않습니다"))
		case errors.Is(err, errNoPublicURL):
			reply(w, http.StatusServiceUnavailable, problem("unavailable", "PUBLIC_URL 이 설정되지 않아 링크를 만들 수 없습니다"))
		case err != nil:
			s.log.Error("계정 연결 요청 실패", "hook", h.ID, "path", r.URL.Path, "error", err)
			reply(w, http.StatusServiceUnavailable, problem("unavailable", "처리하지 못했습니다"))
		default:
			reply(w, http.StatusOK, out)
		}
	})
}

// strictJSON 은 decode 처럼 모르는 필드와 뒤에 붙은 내용을 거부한다.
func strictJSON(raw []byte, v any) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err := d.Decode(v); err != nil {
		return access.ErrInvalid
	}
	if _, err := d.Token(); !errors.Is(err, io.EOF) {
		return access.ErrInvalid
	}
	return nil
}

var errNoPublicURL = errors.New("PUBLIC_URL 없음")

// chatLinkCode 는 연결 링크를 만든다. 챗봇은 이 링크를 요청한 사람에게만(DM) 보내야 한다.
func (s *Server) chatLinkCode(ctx context.Context, c ChatLinks, _ store.Hook, in chatRequest) (any, error) {
	if in.Question != nil {
		return nil, access.ErrInvalid
	}
	if s.PublicURL == "" {
		return nil, errNoPublicURL
	}
	code, _, err := c.CreateChatCode(ctx, in.account(), time.Now())
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"url":       s.PublicURL + chatLinkPath + "?code=" + url.QueryEscape(code),
		"expiresIn": int(store.ChatCodeTTL.Seconds()),
	}, nil
}

func (s *Server) chatUnlink(ctx context.Context, c ChatLinks, h store.Hook, in chatRequest) (any, error) {
	if in.Question != nil {
		return nil, access.ErrInvalid
	}
	removed, err := c.UnlinkChat(ctx, h.ID, in.account())
	if err != nil {
		return nil, err
	}
	return map[string]bool{"removed": removed}, nil
}

// chatStatus 는 대화 도구 계정이 누구에게 이어져 있고 어느 범위를 보는지 알려 준다 (챗봇의 권한 확인 명령).
// 토큰을 만들지 않고 감사 기록도 남기지 않는다. 범위를 정하지 못하면 scope 없이 linked·user 만 준다.
func (s *Server) chatStatus(ctx context.Context, c ChatLinks, _ store.Hook, in chatRequest) (any, error) {
	if in.Question != nil {
		return nil, access.ErrInvalid
	}
	who, err := c.ChatUser(ctx, in.account())
	if errors.Is(err, store.ErrNotFound) {
		return chatDelegation{Linked: false}, nil
	}
	if err != nil {
		return nil, err
	}
	out := chatDelegation{Linked: true, User: who.Name}
	if scope, ok := s.chatScope(ctx, c, who.ID); ok {
		out.Scope = &scope
	}
	return out, nil
}

// chatDelegation 은 /hooks/delegations 의 답이다. 이어져 있지 않으면 linked 만 false.
type chatDelegation struct {
	Linked bool              `json:"linked"`
	User   string            `json:"user,omitempty"`
	Token  string            `json:"token,omitempty"`
	Scope  *store.AgentScope `json:"scope,omitempty"`
}

// chatDelegate 는 대화 도구에서 이어진 사람이 물을 때 챗봇이 쓸 권한을 준다: 그 사람 이름의 짧은 토큰과 다른 도구에서 지킬 범위.
// 채널 질문(delegate)과 같은 규칙이고 네임스페이스로 줄이지 않는다. 무엇이든 실패하면 토큰 없이 빈 범위만 준다 (더 넓게 주지 않는다).
func (s *Server) chatDelegate(ctx context.Context, c ChatLinks, _ store.Hook, in chatRequest) (any, error) {
	if in.Question == nil {
		return nil, access.ErrInvalid
	}
	account := in.account()
	who, err := c.ChatUser(ctx, account)
	if errors.Is(err, store.ErrNotFound) {
		return chatDelegation{Linked: false}, nil
	}
	if err != nil {
		return nil, err
	}
	empty := store.AgentScope{Namespaces: []string{}, Logs: []string{}, Metrics: []string{}}
	out := chatDelegation{Linked: true, User: who.Name, Scope: &empty}
	scope, ok := s.chatScope(ctx, c, who.ID)
	if ok {
		token, err := c.ChatToken(ctx, who, account, *in.Question, time.Now())
		if err == nil {
			out.Token, out.Scope = token, &scope
			return out, nil
		}
		s.log.Warn("대화 도구 질문 토큰을 만들지 못했다", "provider", account.Provider, "error", err)
	}
	if err := c.AuditChatDelegation(ctx, who, account, *in.Question); err != nil {
		s.log.Warn("대화 도구 질문을 감사 기록에 남기지 못했다", "provider", account.Provider, "error", err)
	}
	return out, nil
}

// chatScope 는 user 의 범위로 챗봇이 볼 수 있는 네임스페이스를 고른다. 정하지 못하면 false.
func (s *Server) chatScope(ctx context.Context, c ChatLinks, user string) (store.AgentScope, bool) {
	if s.Scopes == nil {
		return store.AgentScope{}, false
	}
	sc, err := s.Scopes.ScopeFor(ctx, user, "")
	if err != nil {
		s.log.Warn("대화 도구 질문의 범위를 정하지 못했다", "error", err)
		return store.AgentScope{}, false
	}
	names, err := c.NamespaceNames(ctx, s.Cluster)
	if err != nil {
		s.log.Warn("네임스페이스를 읽지 못했다", "error", err)
		return store.AgentScope{}, false
	}
	return store.NewAgentScope(sc, names, ""), true
}
