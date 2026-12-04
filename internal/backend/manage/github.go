package manage

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/github"
	"github.com/world-to-code/kube-scope/internal/backend/secretbox"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// GitHub 연결: 최고 관리자가 화면에서 GitHub App 을 만들어 잇는다. 토큰을 손으로 넣지 않는다.
//
//	1. POST manifest   → 일회용 state 와 매니페스트. 화면이 이것을 GitHub 로 보낸다(폼 제출).
//	2. GitHub 에서 앱 이름을 확인하면 브라우저가 callback 으로 돌아온다 (code, state).
//	3. callback 이 code 를 앱 ID 와 개인 키로 바꿔, 키를 잠가(secretbox) DB 에 둔다. 키는 응답에도 로그에도 나가지 않는다.
//	4. 화면이 앱 설치 주소를 보여 주고, GET 이 설치된 계정과 저장소를 GitHub 에서 읽어 보여 준다.

// githubPurpose 는 개인 키가 놓이는 자리다. 다른 자리의 잠근 값은 여기서 풀리지 않는다.
const githubPurpose = GitHubKeyPurpose

// GitHubKeyPurpose 는 개인 키를 잠글 때 묶는 용도다. 키를 푸는 다른 곳(커밋 조회)도 같은 값을 쓴다.
const GitHubKeyPurpose = "github_app.private_key"

// GitHubPage 는 연결 화면의 경로다. callback 이 결과를 달고 여기로 돌려보낸다.
const GitHubPage = "/access"

// GitHubStore 는 연결이 쓰는 저장소다.
type GitHubStore interface {
	GitHubApp(ctx context.Context) (store.GitHubApp, error)
	NewGitHubState(ctx context.Context, who store.Actor) (string, error)
	ClaimGitHubState(ctx context.Context, who store.Actor, state string) error
	SaveGitHubApp(ctx context.Context, who store.Actor, a store.GitHubApp) error
	DeleteGitHubApp(ctx context.Context, who store.Actor) error
}

// GitHubLink 는 GitHub 연결에 필요한 것들이다. Box 가 없으면(SECRET_KEY 미설정) 연결할 수 없고 화면이 그 이유를 보여 준다.
type GitHubLink struct {
	Store     GitHubStore
	Box       *secretbox.Box
	Client    *github.Client
	PublicURL string // 이 KubeScope 의 주소. GitHub 가 여기로 돌려보낸다.
}

func (g *GitHubLink) unavailable() string {
	switch {
	case g == nil || g.Client == nil:
		return "GitHub 연결이 꺼져 있습니다"
	case g.Box == nil:
		return "SECRET_KEY 가 설정되지 않았습니다. 개인 키를 암호화해 둘 열쇠가 필요합니다 (openssl rand -base64 32)"
	case g.PublicURL == "":
		return "PUBLIC_URL 이 설정되지 않았습니다. GitHub 가 돌아올 주소가 필요합니다"
	}
	return ""
}

type githubAppJSON struct {
	ID         int64  `json:"id"`
	Slug       string `json:"slug"`
	Name       string `json:"name"`
	Owner      string `json:"owner"`
	URL        string `json:"url"`
	InstallURL string `json:"installUrl"`
	// PermissionsURL 은 앱의 권한을 바꾸는 GitHub 화면이다. 예전에 만든 앱에 새 권한(이슈 읽기)을 더할 때 쓴다.
	PermissionsURL string    `json:"permissionsUrl"`
	CreatedAt      time.Time `json:"createdAt"`
	CreatedBy      string    `json:"createdBy"`
}

// githubStatus 는 연결 상태다: 앱, 설치된 계정, 읽을 수 있는 저장소. 개인 키는 어떤 모양으로도 내보내지 않는다.
func (s *Server) githubStatus(r *http.Request, who store.Actor) (any, error) {
	if err := s.root(r, who); err != nil {
		return nil, err
	}
	g := s.GitHub
	out := map[string]any{"available": g.unavailable() == "", "reason": g.unavailable(), "app": nil, "installations": []any{}, "permissions": github.Permissions}
	if g == nil || g.Store == nil {
		return out, nil
	}
	app, err := g.Store.GitHubApp(r.Context())
	if errors.Is(err, store.ErrNotFound) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	view := githubAppJSON{ID: app.AppID, Slug: app.Slug, Name: app.Name, Owner: app.Owner, URL: app.HTMLURL, CreatedAt: app.CreatedAt, CreatedBy: app.CreatedBy}
	if g.Client != nil {
		view.InstallURL = g.Client.InstallURL(app.Slug)
	}
	out["app"] = view
	if g.unavailable() != "" {
		return out, nil
	}
	// 앱은 있는데 GitHub 에 물을 수 없는 경우(열쇠가 바뀜, 앱이 지워짐, GitHub 장애)는 오류가 아니라 상태다: 화면이 이유를 보여 주고 끊기를 권한다.
	key, err := g.Box.Open(app.PrivateKey, githubPurpose)
	if err != nil {
		out["problem"] = "저장된 개인 키를 풀 수 없습니다. SECRET_KEY 가 바뀌었다면 연결을 끊고 다시 연결하세요"
		return out, nil
	}
	list, err := g.Client.Installations(r.Context(), app.AppID, string(key))
	if err != nil {
		s.log.Warn("GitHub 설치 목록", "error", err)
		out["problem"] = "GitHub 에서 설치 목록을 읽지 못했습니다. 앱이 지워졌거나 키가 폐기됐거나 GitHub 에 닿지 못합니다"
		return out, nil
	}
	out["installations"] = list
	// 예전에 만든 앱은 나중에 더해진 권한(이슈 읽기)이 없다. 무엇이 빠졌는지 알려 화면이 더하는 길을 안내한다.
	missing := []string{}
	for _, in := range list {
		if in.Suspended {
			continue
		}
		for name := range github.Permissions {
			if in.Permissions[name] == "" && !slices.Contains(missing, name) {
				missing = append(missing, name)
			}
		}
	}
	slices.Sort(missing)
	out["missing"] = missing
	if len(list) > 0 {
		view.PermissionsURL = g.Client.PermissionsURL(app.Owner, app.Slug, app.Owner != "" && slices.ContainsFunc(list, func(in github.Installation) bool { return in.Org && in.Account == app.Owner }))
		out["app"] = view
	}
	return out, nil
}

// githubManifest 는 앱 만들기를 시작한다: 화면이 GitHub 로 보낼 주소와 매니페스트를 준다.
func (s *Server) githubManifest(r *http.Request, who store.Actor) (any, error) {
	if err := s.root(r, who); err != nil {
		return nil, err
	}
	g := s.GitHub
	if g.unavailable() != "" {
		return nil, errGitHubOff
	}
	var in struct {
		Name string `json:"name"`
		Org  string `json:"org"`
	}
	if err := decode(r, &in); err != nil {
		return nil, err
	}
	if !github.ValidName(in.Name) || (in.Org != "" && !github.ValidOrg(in.Org)) {
		return nil, access.ErrInvalid
	}
	if _, err := g.Store.GitHubApp(r.Context()); err == nil {
		return nil, errGitHubConnected
	} else if !errors.Is(err, store.ErrNotFound) {
		return nil, err
	}
	state, err := g.Store.NewGitHubState(r.Context(), who)
	if err != nil {
		return nil, err
	}
	manifest, err := json.Marshal(github.Manifest(in.Name, g.PublicURL, g.PublicURL+"/api/v1/access/github/callback"))
	if err != nil {
		return nil, err
	}
	return map[string]any{"action": g.Client.NewAppURL(in.Org, state), "manifest": string(manifest)}, nil
}

// githubCallback 은 GitHub 에서 돌아온 브라우저를 받는다. JSON 이 아니라 연결 화면으로 돌려보낸다.
// 시작한 사람의 세션과 state 가 모두 맞아야 한다 (세션 쿠키는 SameSite=Lax 라 이 이동에 실린다).
func (s *Server) githubCallback(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	back := func(result string) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer") // 주소의 code 가 다음 화면의 Referer 로 새지 않게
		http.Redirect(w, r, GitHubPage+"?view=github&result="+url.QueryEscape(result), http.StatusSeeOther)
	}
	g := s.GitHub
	session, ok := auth.UserFrom(ctx)
	if !ok || g.unavailable() != "" {
		back("unavailable")
		return
	}
	who, err := s.store.ActorFor(ctx, session.Issuer, session.Subject)
	if err != nil || s.root(r.WithContext(ctx), who) != nil {
		back("forbidden")
		return
	}
	q := r.URL.Query()
	if err := g.Store.ClaimGitHubState(ctx, who, q.Get("state")); err != nil {
		back("expired")
		return
	}
	app, err := g.Client.Convert(ctx, q.Get("code"))
	if err != nil {
		s.log.Warn("GitHub App 만들기", "error", err)
		back("refused")
		return
	}
	sealed, err := g.Box.Seal([]byte(app.PEM), githubPurpose)
	if err == nil {
		err = g.Store.SaveGitHubApp(ctx, who, store.GitHubApp{AppID: app.ID, Slug: app.Slug, Name: app.Name, Owner: app.Owner.Login, HTMLURL: app.HTMLURL, PrivateKey: sealed})
	}
	if err != nil {
		s.log.Error("GitHub App 저장", "error", err)
		back("failed")
		return
	}
	back("connected")
}

// githubDisconnect 는 개인 키를 지운다. GitHub 의 앱은 남으므로 화면이 지우는 곳을 알려 준다.
func (s *Server) githubDisconnect(r *http.Request, who store.Actor) (any, error) {
	if err := s.root(r, who); err != nil {
		return nil, err
	}
	if s.GitHub == nil || s.GitHub.Store == nil {
		return nil, access.ErrNotFound
	}
	if err := s.GitHub.Store.DeleteGitHubApp(r.Context(), who); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, access.ErrNotFound
		}
		return nil, err
	}
	return nil, nil
}

var (
	errGitHubOff       = errors.New("GitHub 연결을 쓸 수 없다")
	errGitHubConnected = errors.New("이미 연결된 앱이 있다")
)
