// Package auth 는 로그인과 세션을 맡는다. OIDC 나 자체 로그인 중 하나만 쓴다.
//
// 브라우저에는 무작위 세션 값만 주고 DB 에는 그 해시만 둔다. IdP 토큰은 로그인할 때 확인만 하고 버린다.
package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	// __Host- 쿠키는 다른 *.도메인 서비스가 심거나 덮어쓸 수 없다 (Secure, Path=/, Domain 없음이 강제된다).
	sessionCookie = "__Host-kubescope"
	loginCookie   = "__Host-kubescope-login"

	sessionTTL = 8 * time.Hour
	loginTTL   = 10 * time.Minute

	callbackPath = "/api/v1/auth/callback"
)

// Config 는 로그인 설정이다. 모두 비어 있으면 로그인을 쓰지 않는다. 자체 로그인이면 Issuer 가 store.LocalIssuer 다.
type Config struct {
	Issuer       string
	ClientID     string
	ClientSecret string
	PublicURL    string // 브라우저가 여는 주소 (https://scope.example.com)
	AllowedGroup string // 이 그룹에 있어야 들어올 수 있다
}

// LoadConfig 는 환경 변수를 읽는다. 일부만 있으면 오류다 — 로그인 없이 열리지 않게 한다.
// OIDC 를 설정하면 AUTH_LOCAL 이 있어도 자체 로그인은 꺼진다. OIDC 설정이 일부만 있을 때도 자체 로그인으로 대신하지 않는다.
func LoadConfig(getenv func(string) string) (Config, error) {
	c := Config{
		Issuer:       getenv("OIDC_ISSUER"),
		ClientID:     getenv("OIDC_CLIENT_ID"),
		ClientSecret: getenv("OIDC_CLIENT_SECRET"),
		PublicURL:    strings.TrimRight(getenv("PUBLIC_URL"), "/"),
		AllowedGroup: getenv("OIDC_ALLOWED_GROUP"),
	}
	local := false
	switch v := getenv("AUTH_LOCAL"); v {
	case "", "false":
	case "true":
		local = true
	default:
		return c, fmt.Errorf("AUTH_LOCAL 은 true 나 false 여야 한다: %q", v)
	}
	if local && c == (Config{PublicURL: c.PublicURL}) {
		c.Issuer = store.LocalIssuer
		return c, checkPublicURL(c.PublicURL)
	}
	if c == (Config{}) {
		return c, nil
	}
	for _, v := range []struct{ name, value string }{
		{"OIDC_ISSUER", c.Issuer}, {"OIDC_CLIENT_ID", c.ClientID}, {"OIDC_CLIENT_SECRET", c.ClientSecret},
		{"PUBLIC_URL", c.PublicURL}, {"OIDC_ALLOWED_GROUP", c.AllowedGroup},
	} {
		if v.value == "" {
			return c, fmt.Errorf("로그인 설정이 빠졌다: %s (자체 로그인을 쓰려면 AUTH_LOCAL=true)", v.name)
		}
	}
	if !strings.Contains(c.Issuer, "://") { // 자체 로그인의 발급자와 겹치지 않게 한다
		return c, fmt.Errorf("OIDC_ISSUER 는 주소여야 한다: %q", c.Issuer)
	}
	return c, checkPublicURL(c.PublicURL)
}

// checkPublicURL 은 https 만 받는다. 시험 삼아 port-forward 로 띄울 때를 위해 http://localhost 와
// http://127.0.0.1 은 받는다: 브라우저는 이 둘을 안전한 출처로 보고 Secure 쿠키를 보낸다.
func checkPublicURL(v string) error {
	u, err := url.Parse(v)
	local := err == nil && u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1")
	if err != nil || (u.Scheme != "https" && !local) || u.Host == "" || u.Path != "" || u.RawQuery != "" || u.User != nil {
		return fmt.Errorf("PUBLIC_URL 은 경로 없는 https 주소여야 한다 (시험용으로 http://localhost 도 된다): %q", v)
	}
	return nil
}

// Local 은 자체 로그인을 쓰는지 알려 준다.
func (c Config) Local() bool { return c.Issuer == store.LocalIssuer }

// Method 는 화면에 알려 줄 로그인 방식이다: "", "oidc", "local".
func (c Config) Method() string {
	switch {
	case !c.Enabled():
		return ""
	case c.Local():
		return "local"
	}
	return "oidc"
}

// Enabled 는 로그인을 쓰는지 알려 준다.
func (c Config) Enabled() bool { return c.Issuer != "" }

// Sessions 는 세션 저장소다.
type Sessions interface {
	CreateSession(ctx context.Context, idHash []byte, v store.Session) error
	GetSession(ctx context.Context, idHash []byte, now time.Time) (store.Session, error)
	DeleteSession(ctx context.Context, idHash []byte) error
	// AuditLogin 은 로그인 기록을 남긴다. action 은 login, logout 중 하나다.
	AuditLogin(ctx context.Context, v store.Session, action string, allowed bool) error
}

// Auth 는 로그인 엔드포인트와 API 보호를 맡는다.
type Auth struct {
	cfg      Config
	sessions Sessions
	client   *http.Client
	log      *slog.Logger
	now      func() time.Time
	local    *local // 자체 로그인을 쓸 때만 있다
	tokens   Tokens // API 토큰을 받을 때만 있다 (MCPPath 에서만)
	touch    func(ctx context.Context, idHash []byte, now time.Time) error

	mu       sync.Mutex
	provider *oidc.Provider
}

// New 는 Auth 를 만든다. IdP 에는 처음 로그인할 때 연결하므로, IdP 가 멈춰 있어도 백엔드는 시작한다.
func New(cfg Config, sessions Sessions, log *slog.Logger) *Auth {
	return &Auth{cfg: cfg, sessions: sessions, client: &http.Client{Timeout: 10 * time.Second}, log: log, now: time.Now}
}

// TrackActivity 는 요청마다 세션의 마지막 요청 때를 적게 한다 (관리 화면의 '접속 중'). 백엔드만 쓴다:
// live 의 DB 계정은 세션을 읽기만 한다.
func (a *Auth) TrackActivity(touch func(ctx context.Context, idHash []byte, now time.Time) error) *Auth {
	a.touch = touch
	return a
}

// MCPPath 는 API 토큰으로만 쓰는 경로다. 토큰은 이 경로에서만 받고, 이 경로는 세션 쿠키를 받지 않는다.
const MCPPath = "/mcp"

// HookPath 아래는 Alertmanager 나 챗봇이 채널에 글을 넣는 곳이다. 세션 대신 받는 토큰을 처리기가 확인한다.
// /api 밖에 두어 공개 주소(/api 만 backend 로)로는 닿지 않는다. 클러스터 안에서만 부른다.
const HookPath = "/hooks/"

// Tokens 는 API 토큰의 주인을 찾는다. 없거나 만료됐거나 주인이 사용 중지됐으면 store.ErrNotFound.
type Tokens interface {
	TokenActor(ctx context.Context, token string, now time.Time) (store.Actor, error)
}

// UseTokens 는 MCPPath 에서 API 토큰을 받게 한다.
func (a *Auth) UseTokens(t Tokens) *Auth {
	a.tokens = t
	return a
}

type tokenKey struct{}

// TokenActorFrom 은 API 토큰으로 들어온 요청의 주인을 준다.
func TokenActorFrom(ctx context.Context) (store.Actor, bool) {
	v, ok := ctx.Value(tokenKey{}).(store.Actor)
	return v, ok
}

// WithTokenActor 는 시험과 내부 호출에서 토큰 주인을 넣는다.
func WithTokenActor(ctx context.Context, who store.Actor) context.Context {
	return context.WithValue(ctx, tokenKey{}, who)
}

func (a *Auth) token(w http.ResponseWriter, r *http.Request, next http.Handler) {
	// 브라우저가 보낸 요청이면 이 사이트에서 온 것만 받는다 (DNS rebinding 막기). 프로그램은 Origin 을 보내지 않는다.
	if o := r.Header.Get("Origin"); o != "" && o != a.cfg.PublicURL {
		writeJSON(w, http.StatusForbidden, errorBody("bad_origin", "다른 사이트에서 온 요청입니다"))
		return
	}
	raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if a.tokens == nil || !ok || raw == "" {
		w.Header().Set("WWW-Authenticate", `Bearer realm="kubescope"`)
		writeJSON(w, http.StatusUnauthorized, errorBody("unauthenticated", "API 토큰이 필요합니다"))
		return
	}
	who, err := a.tokens.TokenActor(r.Context(), strings.TrimSpace(raw), a.now())
	switch {
	case err == nil:
		next.ServeHTTP(w, r.WithContext(WithTokenActor(r.Context(), who)))
	case errors.Is(err, store.ErrNotFound):
		w.Header().Set("WWW-Authenticate", `Bearer realm="kubescope", error="invalid_token"`)
		writeJSON(w, http.StatusUnauthorized, errorBody("unauthenticated", "토큰이 없거나 만료됐습니다"))
	default:
		a.log.Error("토큰 확인 실패", "error", err)
		writeJSON(w, http.StatusServiceUnavailable, errorBody("auth_unavailable", "토큰을 확인하지 못했습니다"))
	}
}

// Routes 는 로그인 엔드포인트를 단다.
func (a *Auth) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/auth/me", a.me)
	if !a.cfg.Enabled() {
		return
	}
	mux.HandleFunc("POST /api/v1/auth/logout", a.logout)
	if a.cfg.Local() {
		mux.HandleFunc("POST "+localPath+"login", a.localHandler(a.localLogin))
		mux.HandleFunc("POST "+localPath+"setup", a.localHandler(a.localSetup))
		mux.HandleFunc("POST "+localPath+"password", a.localHandler(a.localPassword))
		return
	}
	mux.HandleFunc("GET /api/v1/auth/login", a.login)
	mux.HandleFunc("GET "+callbackPath, a.callback)
}

// open 은 로그인 없이 쓰는 경로다. 여기 없는 경로는 모두 세션이 필요하다.
var open = map[string]bool{
	"/healthz": true, "/readyz": true, "/metrics": true,
	"/api/v1/auth/me": true, "/api/v1/auth/login": true, callbackPath: true, "/api/v1/auth/logout": true,
	localPath + "login": true, localPath + "setup": true, // 자체 로그인을 쓰지 않으면 없는 경로다
	// API 서버의 감사 웹훅. 사람의 세션이 아니라 클러스터 키로 처리기가 확인한다 (ingest.K8sAuditPath).
	"/api/v1/ingest/k8s-audit": true,
}

type userKey struct{}

// UserFrom 은 요청한 사용자를 준다. 로그인을 쓰지 않으면 false.
func UserFrom(ctx context.Context) (store.Session, bool) {
	v, ok := ctx.Value(userKey{}).(store.Session)
	return v, ok
}

type recheckKey struct{}

// Recheck 는 이 요청의 세션이 아직 유효한지 다시 확인한다. 오래 열어 두는 연결이 쓴다.
// 로그아웃했거나 만료됐으면 store.ErrNotFound 다. Protect 를 거치지 않은 요청도 그렇다.
func Recheck(ctx context.Context) (store.Session, error) {
	f, ok := ctx.Value(recheckKey{}).(func(context.Context) (store.Session, error))
	if !ok {
		return store.Session{}, store.ErrNotFound
	}
	return f(ctx)
}

// Protect 는 open 에 없는 모든 경로에 세션을 요구한다.
func (a *Auth) Protect(next http.Handler) http.Handler {
	if !a.cfg.Enabled() {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if open[r.URL.Path] {
			next.ServeHTTP(w, r)
			return
		}
		if r.URL.Path == MCPPath {
			a.token(w, r, next)
			return
		}
		if strings.HasPrefix(r.URL.Path, HookPath) {
			next.ServeHTTP(w, r) // 받는 토큰은 처리기가 확인한다. 사람의 세션은 쓰지 않는다
			return
		}
		// 쿠키는 같은 상위 도메인의 다른 서비스가 보낸 요청에도 실린다. 바꾸는 요청은 이 사이트에서 온 것만 받는다.
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Header.Get("Origin") != a.cfg.PublicURL {
			writeJSON(w, http.StatusForbidden, errorBody("bad_origin", "다른 사이트에서 온 요청입니다"))
			return
		}
		v, err := a.session(r)
		switch {
		case err == nil:
			ctx := context.WithValue(r.Context(), userKey{}, v)
			ctx = context.WithValue(ctx, recheckKey{}, func(ctx context.Context) (store.Session, error) {
				now, err := a.session(r.WithContext(ctx))
				if err == nil && (now.Issuer != v.Issuer || now.Subject != v.Subject) {
					return store.Session{}, store.ErrNotFound
				}
				return now, err
			})
			next.ServeHTTP(w, r.WithContext(ctx))
		case errors.Is(err, store.ErrNotFound):
			writeJSON(w, http.StatusUnauthorized, errorBody("unauthenticated", "로그인이 필요합니다"))
		default:
			a.log.Error("세션 확인 실패", "error", err)
			writeJSON(w, http.StatusServiceUnavailable, errorBody("auth_unavailable", "로그인 상태를 확인하지 못했습니다"))
		}
	})
}

// session 은 쿠키의 세션을 찾는다. 설정이 바뀌어 발급자나 허용 그룹이 달라진 세션은 쓰지 않는다.
func (a *Auth) session(r *http.Request) (store.Session, error) {
	c, err := r.Cookie(sessionCookie)
	if err != nil || c.Value == "" {
		return store.Session{}, store.ErrNotFound
	}
	v, err := a.sessions.GetSession(r.Context(), hash(c.Value), a.now())
	if err != nil {
		return store.Session{}, err
	}
	if v.Issuer != a.cfg.Issuer || !a.cfg.Local() && !slices.Contains(v.Groups, a.cfg.AllowedGroup) {
		return store.Session{}, store.ErrNotFound
	}
	if a.touch != nil {
		if err := a.touch(r.Context(), hash(c.Value), a.now()); err != nil {
			a.log.Warn("세션 활동을 적지 못함", "error", err) // 표시만 늦어진다
		}
	}
	return v, nil
}

func (a *Auth) me(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{"enabled": a.cfg.Enabled(), "method": a.cfg.Method(), "user": nil}
	if a.cfg.Enabled() {
		v, err := a.session(r)
		if err != nil && !errors.Is(err, store.ErrNotFound) {
			a.log.Error("세션 확인 실패", "error", err)
			writeJSON(w, http.StatusServiceUnavailable, errorBody("auth_unavailable", "로그인 상태를 확인하지 못했습니다"))
			return
		}
		if err == nil {
			out["user"] = map[string]any{"name": v.Username, "groups": append([]string{}, v.Groups...), "expiresAt": v.ExpiresAt.UTC()}
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// attempt 는 로그인 한 번의 상태다. 로그인을 시작한 브라우저의 쿠키에만 둔다.
type attempt struct {
	State    string `json:"s"`
	Nonce    string `json:"n"`
	Verifier string `json:"v"`
	Next     string `json:"r"`
}

func (a *Auth) login(w http.ResponseWriter, r *http.Request) {
	p, err := a.getProvider()
	if err != nil {
		a.log.Error("IdP 연결 실패", "error", err)
		a.fail(w, r, "unavailable")
		return
	}
	t := attempt{State: random(), Nonce: random(), Verifier: oauth2.GenerateVerifier(), Next: safeNext(r.URL.Query().Get("next"))}
	raw, err := json.Marshal(t)
	if err != nil {
		a.log.Error("로그인 상태 만들기 실패", "error", err)
		a.fail(w, r, "failed")
		return
	}
	setCookie(w, loginCookie, base64.RawURLEncoding.EncodeToString(raw), loginTTL)
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, a.oauth(p).AuthCodeURL(t.State, oidc.Nonce(t.Nonce), oauth2.S256ChallengeOption(t.Verifier)), http.StatusFound)
}

func (a *Auth) callback(w http.ResponseWriter, r *http.Request) {
	t, ok := readAttempt(r)
	// 성공하든 실패하든 한 번만 쓴다.
	setCookie(w, loginCookie, "", -1)
	if !ok || subtle.ConstantTimeCompare([]byte(t.State), []byte(r.URL.Query().Get("state"))) != 1 {
		a.fail(w, r, "expired")
		return
	}
	v, err := a.exchange(r, t)
	if err != nil {
		// 오류 본문에 토큰 응답이 들어갈 수 있어 종류만 남긴다.
		var re *oauth2.RetrieveError
		if errors.As(err, &re) {
			a.log.Warn("로그인 실패", "step", "token", "code", re.ErrorCode)
		} else {
			a.log.Warn("로그인 실패", "error", err)
		}
		a.fail(w, r, "failed")
		return
	}
	if !slices.Contains(v.Groups, a.cfg.AllowedGroup) {
		a.log.Warn("허용 그룹이 아닌 로그인", "subject", v.Subject)
		if err := a.sessions.AuditLogin(r.Context(), v, "login", false); err != nil {
			a.log.Error("거부한 로그인을 기록하지 못했다", "error", err)
		}
		a.fail(w, r, "denied")
		return
	}
	// 기록하지 못하면 들여보내지 않는다.
	if err := a.sessions.AuditLogin(r.Context(), v, "login", true); err != nil {
		a.log.Error("로그인을 기록하지 못했다", "error", err)
		a.fail(w, r, "unavailable")
		return
	}
	token := random()
	if err := a.sessions.CreateSession(r.Context(), hash(token), v); err != nil {
		a.log.Error("세션 저장 실패", "error", err)
		a.fail(w, r, "unavailable")
		return
	}
	a.endPrevious(r)
	a.log.Info("로그인", "subject", v.Subject)
	setCookie(w, sessionCookie, token, sessionTTL)
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, safeNext(t.Next), http.StatusFound)
}

// endPrevious 는 다시 로그인했을 때 그 브라우저가 전에 쓰던 세션을 끝낸다.
func (a *Auth) endPrevious(r *http.Request) {
	if c, err := r.Cookie(sessionCookie); err == nil && c.Value != "" {
		if err := a.sessions.DeleteSession(r.Context(), hash(c.Value)); err != nil {
			a.log.Warn("이전 세션 삭제 실패", "error", err)
		}
	}
}

// exchange 는 코드를 토큰으로 바꾸고, ID 토큰의 서명·발급자·대상·만료·nonce 를 확인한다.
func (a *Auth) exchange(r *http.Request, t attempt) (store.Session, error) {
	code := r.URL.Query().Get("code")
	if code == "" {
		return store.Session{}, errors.New("IdP 가 코드를 주지 않았다")
	}
	p, err := a.getProvider()
	if err != nil {
		return store.Session{}, err
	}
	ctx := oidc.ClientContext(r.Context(), a.client)
	tok, err := a.oauth(p).Exchange(ctx, code, oauth2.VerifierOption(t.Verifier))
	if err != nil {
		return store.Session{}, err
	}
	raw, _ := tok.Extra("id_token").(string)
	if raw == "" {
		return store.Session{}, errors.New("ID 토큰이 없다")
	}
	id, err := p.Verifier(&oidc.Config{ClientID: a.cfg.ClientID, Now: a.now}).Verify(ctx, raw)
	if err != nil {
		return store.Session{}, fmt.Errorf("ID 토큰 확인: %w", err)
	}
	if subtle.ConstantTimeCompare([]byte(id.Nonce), []byte(t.Nonce)) != 1 {
		return store.Session{}, errors.New("nonce 가 다르다")
	}
	var claims struct {
		Username string   `json:"preferred_username"`
		Groups   []string `json:"groups"`
	}
	if err := id.Claims(&claims); err != nil {
		return store.Session{}, errors.New("ID 토큰의 사용자 정보를 해석하지 못했다")
	}
	if id.Subject == "" || claims.Username == "" {
		return store.Session{}, errors.New("ID 토큰에 사용자 이름이 없다")
	}
	return store.Session{
		Issuer: a.cfg.Issuer, Subject: id.Subject, Username: claims.Username, Groups: claims.Groups,
		ExpiresAt: a.now().Add(sessionTTL),
	}, nil
}

func (a *Auth) logout(w http.ResponseWriter, r *http.Request) {
	// 같은 상위 도메인의 다른 서비스는 SameSite 로 막히지 않으므로 Origin 을 확인한다.
	if r.Header.Get("Origin") != a.cfg.PublicURL {
		writeJSON(w, http.StatusForbidden, errorBody("bad_origin", "다른 사이트에서 온 요청입니다"))
		return
	}
	if c, err := r.Cookie(sessionCookie); err == nil && c.Value != "" {
		v, getErr := a.sessions.GetSession(r.Context(), hash(c.Value), a.now())
		if err := a.sessions.DeleteSession(r.Context(), hash(c.Value)); err != nil {
			// 서버에 세션이 남았는데 로그아웃됐다고 알리지 않는다.
			a.log.Error("로그아웃 실패", "error", err)
			writeJSON(w, http.StatusServiceUnavailable, errorBody("auth_unavailable", "로그아웃하지 못했습니다. 다시 시도하세요"))
			return
		}
		if getErr == nil { // 기록하지 못해도 로그아웃은 한다
			if err := a.sessions.AuditLogin(r.Context(), v, "logout", true); err != nil {
				a.log.Error("로그아웃을 기록하지 못했다", "error", err)
			}
		}
	}
	setCookie(w, sessionCookie, "", -1)
	w.WriteHeader(http.StatusNoContent)
}

func (a *Auth) getProvider() (*oidc.Provider, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.provider != nil {
		return a.provider, nil
	}
	// 서명 키를 나중에 다시 받을 때도 쓰이므로 요청의 context 를 넘기지 않는다. 시간 제한은 client 가 건다.
	p, err := oidc.NewProvider(oidc.ClientContext(context.Background(), a.client), a.cfg.Issuer)
	if err != nil {
		return nil, fmt.Errorf("OIDC 설정 조회: %w", err)
	}
	a.provider = p
	return p, nil
}

func (a *Auth) oauth(p *oidc.Provider) *oauth2.Config {
	return &oauth2.Config{
		ClientID: a.cfg.ClientID, ClientSecret: a.cfg.ClientSecret, Endpoint: p.Endpoint(),
		RedirectURL: a.cfg.PublicURL + callbackPath, Scopes: []string{oidc.ScopeOpenID, "profile"},
	}
}

func (a *Auth) fail(w http.ResponseWriter, r *http.Request, reason string) {
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, "/?login="+reason, http.StatusFound)
}

// safeNext 는 로그인 뒤 돌아갈 곳을 이 사이트의 화면 경로로만 제한한다.
func safeNext(v string) string {
	if len(v) > 1024 || !strings.HasPrefix(v, "/") || strings.HasPrefix(v, "//") || strings.ContainsAny(v, "\\\r\n\t") {
		return "/"
	}
	u, err := url.Parse(v)
	if err != nil || u.Scheme != "" || u.Host != "" || strings.HasPrefix(u.Path, "//") || strings.HasPrefix(u.Path, "/api/") {
		return "/"
	}
	return v
}

func readAttempt(r *http.Request) (attempt, bool) {
	var t attempt
	c, err := r.Cookie(loginCookie)
	if err != nil {
		return t, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(c.Value)
	if err != nil || json.Unmarshal(raw, &t) != nil {
		return t, false
	}
	return t, t.State != "" && t.Nonce != "" && t.Verifier != ""
}

func setCookie(w http.ResponseWriter, name, value string, ttl time.Duration) {
	age := int(ttl.Seconds())
	if ttl < 0 {
		age = -1
	}
	// Lax: IdP 에서 돌아오는 이동에는 쿠키가 실려야 한다.
	http.SetCookie(w, &http.Cookie{Name: name, Value: value, Path: "/", MaxAge: age, Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode})
}

func random() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err) // 난수를 못 만들면 안전한 로그인을 만들 수 없다
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func hash(token string) []byte {
	h := sha256.Sum256([]byte(token))
	return h[:]
}

func errorBody(code, msg string) map[string]any {
	return map[string]any{"error": map[string]string{"code": code, "message": msg}}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v) //nolint:errcheck
}
