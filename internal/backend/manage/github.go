package manage

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"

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
	GitHubApps(ctx context.Context) ([]store.GitHubApp, error)
	NewGitHubState(ctx context.Context, who store.Actor, org string) (string, error)
	ClaimGitHubState(ctx context.Context, who store.Actor, state string) (string, error)
	SaveGitHubApp(ctx context.Context, who store.Actor, a store.GitHubApp) error
	DeleteGitHubApp(ctx context.Context, who store.Actor, appID int64) error
}

// GitHubLink 는 GitHub 연결에 필요한 것들이다. Box 가 없으면(SECRET_KEY 미설정) 연결할 수 없고 화면이 그 이유를 보여 준다.
type GitHubLink struct {
	Store     GitHubStore
	Users     GitHubUserStore // 사람마다 GitHub 계정 잇기. 없으면 그 경로를 달지 않는다.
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
	PermissionsURL string `json:"permissionsUrl"`
	// Problem 은 앱은 있는데 GitHub 에 물을 수 없는 이유다.
	Problem       string                `json:"problem,omitempty"`
	Installations []github.Installation `json:"installations"`
	// Missing 은 설치가 아직 받지 못한 권한 이름이다.
	Missing   []string  `json:"missing"`
	CreatedAt time.Time `json:"createdAt"`
	CreatedBy string    `json:"createdBy"`
	// UserLink 는 사람마다 GitHub 계정을 이을 수 있는가 (client secret 이 있나).
	UserLink bool `json:"userLink"`
	// Checking 이면 GitHub 에 묻는 중이다. 설치 목록은 앞서 받은 것이거나(있으면) 비어 있다. 화면이 곧 다시 묻는다.
	Checking bool `json:"checking,omitempty"`
}

// githubStatus 는 연결 상태다: 앱, 설치된 계정, 읽을 수 있는 저장소. GitHub 의 답은 기다리지 않는다 (fresh=1 이면 새로 묻고 기다린다). 개인 키는 어떤 모양으로도 내보내지 않는다.
func (s *Server) githubStatus(r *http.Request, who store.Actor) (any, error) {
	if err := s.needTop(r, who, access.SettingGitHub); err != nil {
		return nil, err
	}
	g := s.GitHub
	out := map[string]any{"available": g.unavailable() == "", "reason": g.unavailable(), "apps": []any{}, "permissions": github.Permissions}
	if g == nil || g.Store == nil {
		return out, nil
	}
	apps, err := g.Store.GitHubApps(r.Context())
	if err != nil {
		return nil, err
	}
	views := make([]githubAppJSON, len(apps))
	fresh := r.URL.Query().Get("fresh") == "1"
	var wg sync.WaitGroup
	for i, app := range apps {
		wg.Add(1)
		go func() {
			defer wg.Done()
			views[i] = s.githubAppView(r.Context(), app, fresh)
		}()
	}
	wg.Wait()
	out["apps"] = views
	return out, nil
}

// githubAppView 는 앱 하나의 상태다: 설치된 곳, 읽을 수 있는 저장소, 빠진 권한.
// 앱은 있는데 GitHub 에 물을 수 없는 경우(열쇠가 바뀜, 앱이 지워짐, GitHub 장애)는 오류가 아니라 상태다: 화면이 이유를 보여 주고 끊기를 권한다.
func (s *Server) githubAppView(ctx context.Context, app store.GitHubApp, fresh bool) githubAppJSON {
	g := s.GitHub
	view := githubAppJSON{ID: app.AppID, Slug: app.Slug, Name: app.Name, Owner: app.Owner, URL: app.HTMLURL, CreatedAt: app.CreatedAt, CreatedBy: app.CreatedBy,
		Installations: []github.Installation{}, Missing: []string{}, UserLink: app.ClientID != "" && len(app.ClientSecret) > 0}
	if g.Client != nil {
		view.InstallURL = g.Client.InstallURL(app.Slug)
	}
	if g.unavailable() != "" {
		return view
	}
	key, err := g.Box.Open(app.PrivateKey, githubPurpose)
	if err != nil {
		view.Problem = "저장된 개인 키를 풀 수 없습니다. SECRET_KEY 가 바뀌었다면 연결을 끊고 다시 연결하세요"
		return view
	}
	found, checking := s.installs.get(ctx, app.AppID, fresh, func(ctx context.Context) ([]github.Installation, error) {
		list, err := g.Client.Installations(ctx, app.AppID, string(key))
		if err != nil {
			s.log.Warn("GitHub 설치 목록", "app", app.Slug, "error", err)
		}
		return list, err
	})
	view.Checking = checking
	if found == nil {
		return view
	}
	list := found.list
	if found.err != nil {
		view.Problem = "GitHub 에서 설치 목록을 읽지 못했습니다. 앱이 지워졌거나 키가 폐기됐거나 GitHub 에 닿지 못합니다"
		return view
	}
	view.Installations = list
	// 예전에 만든 앱은 나중에 더해진 권한(이슈 읽기)이 없다. 무엇이 빠졌는지 알려 화면이 더하는 길을 안내한다.
	for _, in := range list {
		if in.Suspended {
			continue
		}
		for name := range github.Permissions {
			if !github.Enough(in.Permissions[name], github.Permissions[name]) && !slices.Contains(view.Missing, name) {
				view.Missing = append(view.Missing, name)
			}
		}
	}
	slices.Sort(view.Missing)
	// 앱의 설정 화면은 소유자가 조직이면 조직 아래에 있다. 소유자 자신에게 설치돼 있으면 거기서 종류를 안다.
	org := slices.ContainsFunc(list, func(in github.Installation) bool { return in.Org && in.Account == app.Owner })
	view.PermissionsURL = g.Client.PermissionsURL(app.Owner, app.Slug, org)
	return view
}

const (
	// installsKeep 동안은 다시 묻지 않는다. 그 뒤에는 앞서 받은 것을 주고 뒤에서 새로 묻는다.
	installsKeep = 20 * time.Second
	installsWait = 20 * time.Second
)

type installed struct {
	at   time.Time
	list []github.Installation
	err  error
}

// installCache 는 앱마다 GitHub 에서 읽은 설치 목록이다. 설치마다 GitHub 를 세 번 불러 1초가 넘게 걸리므로 화면이 기다리지 않게 둔다.
// 최고 관리자 권한을 확인한 요청만 읽는다.
type installCache struct {
	mu     sync.Mutex
	byApp  map[int64]*installed
	flight singleflight.Group
}

// get 은 앞서 받은 목록(없으면 nil)과 지금 묻는 중인지를 준다. wait 면 새로 물어 그 답을 준다.
func (c *installCache) get(ctx context.Context, app int64, wait bool, read func(context.Context) ([]github.Installation, error)) (*installed, bool) {
	c.mu.Lock()
	cur := c.byApp[app]
	c.mu.Unlock()
	if !wait && cur != nil && time.Since(cur.at) < installsKeep {
		return cur, false
	}
	shared := context.WithoutCancel(ctx) // 화면을 떠나도 끝까지 물어 다음에 쓴다
	done := c.flight.DoChan(strconv.FormatInt(app, 10), func() (any, error) {
		ctx, cancel := context.WithTimeout(shared, installsWait)
		defer cancel()
		next := &installed{}
		next.list, next.err = read(ctx)
		next.at = time.Now()
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.byApp == nil {
			c.byApp = map[int64]*installed{}
		}
		c.byApp[app] = next
		return next, nil
	})
	if !wait {
		return cur, true
	}
	select {
	case r := <-done:
		return r.Val.(*installed), false
	case <-ctx.Done():
		return cur, true
	}
}

// githubManifest 는 앱 만들기를 시작한다: 화면이 GitHub 로 보낼 주소와 매니페스트를 준다.
func (s *Server) githubManifest(r *http.Request, who store.Actor) (any, error) {
	if err := s.needTop(r, who, access.SettingGitHub); err != nil {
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
	// GitHub 는 없는 조직(오타)이나 내가 관리하지 않는 조직이면 오류 없이 내 계정에 앱을 만든다. 떠나기 전에 조직이 있는지 본다.
	if in.Org != "" {
		switch found, err := g.Client.OrgExists(r.Context(), in.Org); {
		case err != nil:
			s.log.Warn("GitHub 조직 확인", "org", in.Org, "error", err) // 확인하지 못했다: 막지 않고, 돌아왔을 때 소유자를 견준다
		case !found:
			return nil, errGitHubNoOrg
		}
	}
	state, err := g.Store.NewGitHubState(r.Context(), who, in.Org)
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
	if err != nil || s.needTop(r.WithContext(ctx), who, access.SettingGitHub) != nil {
		back("forbidden")
		return
	}
	q := r.URL.Query()
	org, err := g.Store.ClaimGitHubState(ctx, who, q.Get("state"))
	if err != nil {
		back("expired")
		return
	}
	app, err := g.Client.Convert(ctx, q.Get("code"))
	if err != nil {
		s.log.Warn("GitHub App 만들기", "error", err)
		back("refused")
		return
	}
	// 조직에 만들려 했는데 다른 계정에 만들어졌다 (그 조직의 앱을 만들 권한이 없으면 GitHub 가 내 계정으로 돌린다).
	// 바란 것이 아니므로 연결하지 않고, 어디에 생겼는지 알려 지우게 한다.
	if org != "" && !strings.EqualFold(org, app.Owner.Login) {
		s.log.Warn("GitHub App 이 다른 계정에 만들어졌다", "wanted", org, "owner", app.Owner.Login, "slug", app.Slug)
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		http.Redirect(w, r, GitHubPage+"?view=github&result=wrongowner&wanted="+url.QueryEscape(org)+"&owner="+url.QueryEscape(app.Owner.Login)+"&app="+url.QueryEscape(app.Slug), http.StatusSeeOther)
		return
	}
	sealed, err := g.Box.Seal([]byte(app.PEM), githubPurpose)
	var secret []byte
	if err == nil && app.ClientSecret != "" {
		secret, err = g.Box.Seal([]byte(app.ClientSecret), githubClientPurpose)
	}
	if err == nil {
		err = g.Store.SaveGitHubApp(ctx, who, store.GitHubApp{AppID: app.ID, Slug: app.Slug, Name: app.Name, Owner: app.Owner.Login, HTMLURL: app.HTMLURL, PrivateKey: sealed,
			ClientID: app.ClientID, ClientSecret: secret})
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
	if err := s.needTop(r, who, access.SettingGitHub); err != nil {
		return nil, err
	}
	if s.GitHub == nil || s.GitHub.Store == nil {
		return nil, access.ErrNotFound
	}
	appID, err := strconv.ParseInt(r.PathValue("app"), 10, 64)
	if err != nil || appID <= 0 {
		return nil, access.ErrInvalid
	}
	if err := s.GitHub.Store.DeleteGitHubApp(r.Context(), who, appID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, access.ErrNotFound
		}
		return nil, err
	}
	return nil, nil
}

var (
	errGitHubOff   = errors.New("GitHub 연결을 쓸 수 없다")
	errGitHubNoOrg = errors.New("GitHub 에 그 조직이 없다")
)
