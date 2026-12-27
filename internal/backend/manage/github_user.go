package manage

// 사람마다 GitHub 계정 잇기 (12-17).
//
// KubeScope 가 만든 GitHub App 의 사용자 인증(user-to-server 토큰)을 쓴다. 이은 사람은 수정안 화면에서 자기 이름으로 PR 에
// 리뷰·댓글을 단다. 토큰의 권한은 앱의 권한과 그 사람의 저장소 권한의 교집합이라 GitHub 에서 못 하는 것은 여기서도 못 한다.
// 토큰은 잠가(secretbox) DB 에 두고 브라우저로는 보내지 않는다.
//
//	1. 화면이 POST /api/v1/access/me/github/{app}/link → GitHub 의 허락 주소를 받아 그리로 간다.
//	2. GitHub 가 /api/v1/access/me/github/callback 으로 돌려보낸다 (code, state).
//	3. code 를 토큰으로 바꾸고 계정 이름을 읽어 둔 뒤, 시작한 화면으로 돌려보낸다.

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/github"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	githubClientPurpose = "github_app.client_secret"
	githubUserPurpose   = "github_user.token"
	// githubRefreshEarly 만큼 남았으면 미리 갱신한다.
	githubRefreshEarly = 5 * time.Minute
)

// GitHubUserStore 는 사람마다 이은 GitHub 계정을 둔다.
type GitHubUserStore interface {
	SetGitHubClient(ctx context.Context, who store.Actor, appID int64, clientID string, secret []byte) error
	NewGitHubUserState(ctx context.Context, who store.Actor, appID int64, returnTo string) (string, error)
	ClaimGitHubUserState(ctx context.Context, who store.Actor, state string) (int64, string, error)
	SaveGitHubUser(ctx context.Context, who store.Actor, u store.GitHubUser) error
	GitHubUsers(ctx context.Context, userID string) ([]store.GitHubUser, error)
	UpdateGitHubUserTokens(ctx context.Context, u store.GitHubUser) error
	DeleteGitHubUser(ctx context.Context, who store.Actor, appID int64) (store.GitHubUser, error)
}

// githubUserRoutes 는 사용자 연결 경로를 단다. Users 가 없으면 달지 않는다.
func (s *Server) githubUserRoutes(mux *http.ServeMux) {
	if s.GitHub == nil || s.GitHub.Users == nil {
		return
	}
	mux.Handle("GET /api/v1/access/me/github", s.wrap(s.githubMe))
	mux.Handle("POST /api/v1/access/me/github/{app}/link", s.wrap(s.githubUserLink))
	mux.Handle("DELETE /api/v1/access/me/github/{app}", s.wrap(s.githubUserUnlink))
	mux.Handle("PUT /api/v1/access/github/{app}/client", s.wrap(s.githubSetClient))
	mux.HandleFunc("GET "+github.UserCallbackPath, s.githubUserCallback)
}

type githubMeApp struct {
	ID    int64  `json:"id"`
	Slug  string `json:"slug"`
	Owner string `json:"owner"`
	// Ready 는 이 앱으로 계정을 이을 수 있는가 (관리자가 client secret 을 넣었나).
	Ready     bool       `json:"ready"`
	Login     string     `json:"login,omitempty"`
	LinkedAt  *time.Time `json:"linkedAt,omitempty"`
	ExpiresAt *time.Time `json:"expiresAt,omitempty"` // 갱신 토큰이 끝나는 때 (다시 이어야 한다)
}

// githubMe 는 내가 이을 수 있는 앱과 이은 계정이다. 토큰은 내보내지 않는다.
func (s *Server) githubMe(r *http.Request, who store.Actor) (any, error) {
	g := s.GitHub
	out := map[string]any{"available": g.unavailable() == "", "apps": []githubMeApp{}, "callback": g.PublicURL + github.UserCallbackPath}
	if g.unavailable() != "" {
		return out, nil
	}
	apps, err := g.Store.GitHubApps(r.Context())
	if err != nil {
		return nil, err
	}
	links, err := g.Users.GitHubUsers(r.Context(), who.ID)
	if err != nil {
		return nil, err
	}
	views := make([]githubMeApp, 0, len(apps))
	for _, a := range apps {
		v := githubMeApp{ID: a.AppID, Slug: a.Slug, Owner: a.Owner, Ready: a.ClientID != "" && len(a.ClientSecret) > 0}
		for _, l := range links {
			if l.AppID == a.AppID {
				at := l.CreatedAt
				v.Login, v.LinkedAt, v.ExpiresAt = l.Login, &at, l.RefreshExpires
			}
		}
		views = append(views, v)
	}
	out["apps"] = views
	return out, nil
}

// safeReturn 은 돌아갈 곳으로 이 사이트 안의 경로만 받는다.
func safeReturn(p string) string {
	if !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.ContainsAny(p, "\\\r\n") || len(p) > 300 {
		return GitHubPage + "?view=mine"
	}
	return p
}

func (s *Server) githubUserLink(r *http.Request, who store.Actor) (any, error) {
	g := s.GitHub
	if g.unavailable() != "" {
		return nil, errGitHubOff
	}
	var in struct {
		ReturnTo string `json:"returnTo"`
	}
	if r.ContentLength != 0 {
		if err := decode(r, &in); err != nil {
			return nil, err
		}
	}
	app, err := s.githubApp(r.Context(), r.PathValue("app"))
	if err != nil {
		return nil, err
	}
	if app.ClientID == "" || len(app.ClientSecret) == 0 {
		return nil, access.ErrInvalid
	}
	state, err := g.Users.NewGitHubUserState(r.Context(), who, app.AppID, safeReturn(in.ReturnTo))
	if err != nil {
		return nil, err
	}
	return map[string]string{"url": g.Client.UserAuthorizeURL(app.ClientID, state, g.PublicURL+github.UserCallbackPath)}, nil
}

// githubApp 는 경로의 앱 ID 로 연결한 앱을 찾는다.
func (s *Server) githubApp(ctx context.Context, raw string) (store.GitHubApp, error) {
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		return store.GitHubApp{}, access.ErrInvalid
	}
	apps, err := s.GitHub.Store.GitHubApps(ctx)
	if err != nil {
		return store.GitHubApp{}, err
	}
	for _, a := range apps {
		if a.AppID == id {
			return a, nil
		}
	}
	return store.GitHubApp{}, access.ErrNotFound
}

// githubUserCallback 은 GitHub 에서 돌아온 브라우저를 받는다. 결과를 붙여 시작한 화면으로 돌려보낸다.
func (s *Server) githubUserCallback(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	back := func(to, result string) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer") // 주소의 code 가 다음 화면의 Referer 로 새지 않게
		sep := "?"
		if strings.Contains(to, "?") {
			sep = "&"
		}
		http.Redirect(w, r, to+sep+"github="+url.QueryEscape(result), http.StatusSeeOther)
	}
	g := s.GitHub
	session, ok := auth.UserFrom(ctx)
	if !ok || g.unavailable() != "" {
		back(GitHubPage+"?view=mine", "unavailable")
		return
	}
	who, err := s.store.ActorFor(ctx, session.Issuer, session.Subject)
	if err != nil {
		back(GitHubPage+"?view=mine", "forbidden")
		return
	}
	q := r.URL.Query()
	appID, to, err := g.Users.ClaimGitHubUserState(ctx, who, q.Get("state"))
	if err != nil {
		back(GitHubPage+"?view=mine", "expired")
		return
	}
	to = safeReturn(to)
	if q.Get("error") != "" { // 사람이 허락하지 않았다
		back(to, "denied")
		return
	}
	app, err := s.githubApp(ctx, strconv.FormatInt(appID, 10))
	if err != nil {
		back(to, "failed")
		return
	}
	secret, err := g.Box.Open(app.ClientSecret, githubClientPurpose)
	if err != nil {
		back(to, "failed")
		return
	}
	tok, err := g.Client.ExchangeUserCode(ctx, app.ClientID, string(secret), q.Get("code"), g.PublicURL+github.UserCallbackPath)
	if err != nil {
		s.log.Warn("GitHub 사용자 토큰", "app", app.Slug, "error", err)
		back(to, "refused")
		return
	}
	login, err := g.Client.UserLogin(ctx, tok.Access)
	if err != nil {
		s.log.Warn("GitHub 사용자 이름", "app", app.Slug, "error", err)
		back(to, "refused")
		return
	}
	u, err := s.sealUser(store.GitHubUser{UserID: who.ID, AppID: app.AppID, Login: login}, tok)
	if err == nil {
		err = g.Users.SaveGitHubUser(ctx, who, u)
	}
	if err != nil {
		s.log.Error("GitHub 사용자 저장", "error", err)
		back(to, "failed")
		return
	}
	back(to, "linked")
}

func (s *Server) sealUser(u store.GitHubUser, tok github.UserToken) (store.GitHubUser, error) {
	sealed, err := s.GitHub.Box.Seal([]byte(tok.Access), githubUserPurpose)
	if err != nil {
		return u, err
	}
	u.Access, u.AccessExpires, u.Refresh, u.RefreshExpires = sealed, tok.AccessExpires, nil, tok.RefreshExpires
	if tok.Refresh != "" {
		if u.Refresh, err = s.GitHub.Box.Seal([]byte(tok.Refresh), githubUserPurpose); err != nil {
			return u, err
		}
	}
	return u, nil
}

// githubUserUnlink 는 이은 계정을 끊고 GitHub 에서도 허락을 거둔다 (거두지 못해도 끊는다).
func (s *Server) githubUserUnlink(r *http.Request, who store.Actor) (any, error) {
	g := s.GitHub
	if g.unavailable() != "" {
		return nil, errGitHubOff
	}
	appID, err := strconv.ParseInt(r.PathValue("app"), 10, 64)
	if err != nil || appID <= 0 {
		return nil, access.ErrInvalid
	}
	u, err := g.Users.DeleteGitHubUser(r.Context(), who, appID)
	if errors.Is(err, store.ErrNotFound) {
		return nil, access.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if app, err := s.githubApp(r.Context(), r.PathValue("app")); err == nil && app.ClientID != "" {
		secret, err1 := g.Box.Open(app.ClientSecret, githubClientPurpose)
		token, err2 := g.Box.Open(u.Access, githubUserPurpose)
		if err1 == nil && err2 == nil {
			if err := g.Client.RevokeUserGrant(r.Context(), app.ClientID, string(secret), string(token)); err != nil {
				s.log.Warn("GitHub 허락 거두기", "app", app.Slug, "error", err)
			}
		}
	}
	return nil, nil
}

// githubSetClient 는 관리자가 앱의 client secret 을 넣는다. client id 는 GitHub 에 물어 받는다 (앱 JWT).
func (s *Server) githubSetClient(r *http.Request, who store.Actor) (any, error) {
	if err := s.needTop(r, who, access.SettingGitHub); err != nil {
		return nil, err
	}
	g := s.GitHub
	if g.unavailable() != "" {
		return nil, errGitHubOff
	}
	var in struct {
		Secret string `json:"secret"`
	}
	if err := decode(r, &in); err != nil {
		return nil, err
	}
	in.Secret = strings.TrimSpace(in.Secret)
	if len(in.Secret) < 20 || len(in.Secret) > 100 || strings.ContainsAny(in.Secret, " \t\r\n") {
		return nil, access.ErrInvalid
	}
	app, err := s.githubApp(r.Context(), r.PathValue("app"))
	if err != nil {
		return nil, err
	}
	key, err := g.Box.Open(app.PrivateKey, githubPurpose)
	if err != nil {
		return nil, errGitHubOff
	}
	clientID, err := g.Client.AppClientID(r.Context(), app.AppID, string(key))
	if err != nil {
		s.log.Warn("GitHub App client id", "app", app.Slug, "error", err)
		return nil, errGitHubOff
	}
	sealed, err := g.Box.Seal([]byte(in.Secret), githubClientPurpose)
	if err != nil {
		return nil, err
	}
	if err := g.Users.SetGitHubClient(r.Context(), who, app.AppID, clientID, sealed); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, access.ErrNotFound
		}
		return nil, err
	}
	return map[string]string{"clientId": clientID}, nil
}

// UserToken 은 그 사람이 그 앱으로 이은 계정의 토큰이다. 곧 끝나면 갱신해 둔다. 잇지 않았거나 갱신이 끝났으면 ("", "", nil).
// 수정안 리뷰(다음 단계)가 쓴다.
func (s *Server) UserToken(ctx context.Context, userID string, appID int64) (token, login string, err error) {
	g := s.GitHub
	if g == nil || g.Users == nil || g.unavailable() != "" {
		return "", "", nil
	}
	links, err := g.Users.GitHubUsers(ctx, userID)
	if err != nil {
		return "", "", err
	}
	for _, u := range links {
		if u.AppID != appID {
			continue
		}
		now := g.Client.Now()
		if u.AccessExpires == nil || u.AccessExpires.Sub(now) > githubRefreshEarly {
			raw, err := g.Box.Open(u.Access, githubUserPurpose)
			if err != nil {
				return "", "", nil
			}
			return string(raw), u.Login, nil
		}
		if len(u.Refresh) == 0 || (u.RefreshExpires != nil && !u.RefreshExpires.After(now)) {
			return "", "", nil // 다시 이어야 한다
		}
		app, err := s.githubApp(ctx, strconv.FormatInt(appID, 10))
		if err != nil {
			return "", "", err
		}
		secret, err1 := g.Box.Open(app.ClientSecret, githubClientPurpose)
		refresh, err2 := g.Box.Open(u.Refresh, githubUserPurpose)
		if err1 != nil || err2 != nil {
			return "", "", nil
		}
		tok, err := g.Client.RefreshUserToken(ctx, app.ClientID, string(secret), string(refresh))
		if errors.Is(err, github.ErrRefused) {
			return "", "", nil // 사람이 GitHub 에서 허락을 거뒀다
		}
		if err != nil {
			return "", "", err
		}
		next, err := s.sealUser(u, tok)
		if err != nil {
			return "", "", err
		}
		if err := g.Users.UpdateGitHubUserTokens(ctx, next); err != nil {
			return "", "", err
		}
		return tok.Access, u.Login, nil
	}
	return "", "", nil
}
