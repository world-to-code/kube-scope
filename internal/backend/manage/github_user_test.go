package manage

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/github"
	"github.com/world-to-code/kube-scope/internal/backend/secretbox"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// fakeGitHubUsers 는 앱 만들기와 사용자 인증을 아는 GitHub 다. refreshes 는 갱신을 몇 번 받았나.
func fakeGitHubUsers(t *testing.T) (*httptest.Server, *atomic.Int32, *[]string) {
	t.Helper()
	gh, pemKey := fakeGitHub(t)
	var refreshes atomic.Int32
	var revoked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "POST /app-manifests/withclient/conversions":
			json.NewEncoder(w).Encode(map[string]any{"id": 77, "slug": "kubescope-t", "name": "KubeScope t", "html_url": "https://github.com/apps/kubescope-t", "pem": pemKey, //nolint:errcheck
				"owner": map[string]string{"login": "me"}, "client_id": "Iv23liCLIENT", "client_secret": "secret-from-manifest-0123456789"})
		case "GET /app":
			w.Write([]byte(`{"client_id":"Iv23liCLIENT"}`)) //nolint:errcheck
		case "POST /login/oauth/access_token":
			_ = r.ParseForm()
			if r.Form.Get("client_secret") != "secret-from-manifest-0123456789" || r.Form.Get("client_id") != "Iv23liCLIENT" {
				w.Write([]byte(`{"error":"incorrect_client_credentials"}`)) //nolint:errcheck
				return
			}
			switch {
			case r.Form.Get("code") == "usercode" && r.Form.Get("redirect_uri") == site+github.UserCallbackPath:
				w.Write([]byte(`{"access_token":"ghu_first","expires_in":28800,"refresh_token":"ghr_first","refresh_token_expires_in":15897600}`)) //nolint:errcheck
			case r.Form.Get("refresh_token") == "ghr_first":
				refreshes.Add(1)
				w.Write([]byte(`{"access_token":"ghu_second","expires_in":28800,"refresh_token":"ghr_second","refresh_token_expires_in":15897600}`)) //nolint:errcheck
			default:
				w.Write([]byte(`{"error":"bad_verification_code"}`)) //nolint:errcheck
			}
		case "GET /user":
			if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ghu_") {
				http.Error(w, "", http.StatusUnauthorized)
				return
			}
			w.Write([]byte(`{"login":"octo"}`)) //nolint:errcheck
		case "DELETE /applications/Iv23liCLIENT/grant":
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			revoked = append(revoked, body["access_token"])
			w.WriteHeader(http.StatusNoContent)
		default: // 앱 만들기의 나머지(설치 목록 등)는 원래 가짜에게
			req, _ := http.NewRequestWithContext(r.Context(), r.Method, gh.URL+r.URL.RequestURI(), r.Body)
			req.Header = r.Header
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadGateway)
				return
			}
			defer res.Body.Close()
			w.WriteHeader(res.StatusCode)
			var buf bytes.Buffer
			buf.ReadFrom(res.Body) //nolint:errcheck
			w.Write(buf.Bytes())   //nolint:errcheck
		}
	}))
	t.Cleanup(srv.Close)
	return srv, &refreshes, &revoked
}

// userCallback 은 GitHub 에서 돌아온 브라우저다. 돌아간 곳의 경로와 결과를 준다.
func (c client) userCallback(who, query string) (string, string) {
	c.t.Helper()
	r := httptest.NewRequest("GET", github.UserCallbackPath+"?"+query, nil)
	r.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: who})
	w := httptest.NewRecorder()
	c.h.ServeHTTP(w, r)
	if w.Code != http.StatusSeeOther || w.Header().Get("Referrer-Policy") != "no-referrer" {
		c.t.Fatalf("callback %s: %d %s", query, w.Code, w.Body)
	}
	loc, _ := url.Parse(w.Header().Get("Location"))
	if loc.Host != "" || strings.Contains(w.Header().Get("Location"), "ghu_") {
		c.t.Fatalf("돌아갈 곳: %s", w.Header().Get("Location"))
	}
	return loc.Path, loc.Query().Get("github")
}

func TestGitHubUserLink(t *testing.T) {
	gh, refreshes, revoked := fakeGitHubUsers(t)
	box, _ := secretbox.New(base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	var srv *Server
	c := setupWith(t, func(s *Server, st *store.Store) {
		srv = s
		s.GitHub = &GitHubLink{Store: st, Users: st, Box: box, Client: github.New(gh.URL, gh.URL), PublicURL: site}
	})
	ctx := context.Background()
	top := c.want(200, "root", "GET", "/directory", "")["units"].([]any)[0].(map[string]any)["id"].(string)
	lead := c.want(200, "root", "POST", "/users", `{"unit":"`+top+`","name":"lead"}`)["id"].(string)
	c.want(204, "lead", "POST", "/accept", `{"token":"`+c.want(200, "root", "POST", "/users/"+lead+"/invite", "")["token"].(string)+`"}`)

	// 앱이 없으면 이을 곳이 없다.
	me := c.want(200, "lead", "GET", "/me/github", "")
	if me["available"] != true || len(me["apps"].([]any)) != 0 || me["callback"] != site+github.UserCallbackPath {
		t.Fatalf("처음: %v", me)
	}

	// 매니페스트로 만든 앱은 client id·secret 을 함께 받아 잠가 둔다.
	start := c.want(200, "root", "POST", "/github/manifest", `{"name":"KubeScope t"}`)
	action, _ := url.Parse(start["action"].(string))
	if got := c.callback("root", "code=withclient&state="+action.Query().Get("state")); got != "connected" {
		t.Fatalf("앱 연결: %s", got)
	}
	var sealed []byte
	var clientID string
	if err := c.conn.QueryRow(ctx, `select client_id, client_secret from github_app`).Scan(&clientID, &sealed); err != nil || clientID != "Iv23liCLIENT" || bytes.Contains(sealed, []byte("secret-from")) {
		t.Fatalf("client: %s %v", clientID, err)
	}
	apps := c.want(200, "lead", "GET", "/me/github", "")["apps"].([]any)
	if len(apps) != 1 || apps[0].(map[string]any)["ready"] != true || apps[0].(map[string]any)["login"] != nil {
		t.Fatalf("이을 수 있는 앱: %v", apps)
	}

	// 잇기: 돌아갈 곳은 이 사이트 안의 경로만 받는다.
	link := c.want(200, "lead", "POST", "/me/github/77/link", `{"returnTo":"https://evil.example/x"}`)
	au, _ := url.Parse(link["url"].(string))
	if au.Path != "/login/oauth/authorize" || au.Query().Get("client_id") != "Iv23liCLIENT" || au.Query().Get("redirect_uri") != site+github.UserCallbackPath {
		t.Fatalf("허락 주소: %s", au)
	}
	if path, got := c.userCallback("lead", "code=usercode&state="+au.Query().Get("state")); path != "/access" || got != "linked" {
		t.Fatalf("잇기: %s %s", path, got)
	}
	link = c.want(200, "lead", "POST", "/me/github/77/link", `{"returnTo":"/fixes/abc?tab=files"}`)
	au, _ = url.Parse(link["url"].(string))
	state := au.Query().Get("state")
	// 남의 state, 틀린 state, 사람이 거절한 경우
	if _, got := c.userCallback("root", "code=usercode&state="+state); got != "expired" {
		t.Errorf("남의 state: %s", got)
	}
	if path, got := c.userCallback("lead", "error=access_denied&state="+state); path != "/fixes/abc" || got != "denied" {
		t.Errorf("거절: %s %s", path, got)
	}
	c.want(404, "lead", "POST", "/me/github/999/link", "")
	c.want(400, "lead", "POST", "/me/github/x/link", "")

	me = c.want(200, "lead", "GET", "/me/github", "")
	raw, _ := json.Marshal(me)
	if strings.Contains(string(raw), "ghu_") || strings.Contains(string(raw), "ghr_") {
		t.Fatal("토큰이 나간다")
	}
	app := me["apps"].([]any)[0].(map[string]any)
	if app["login"] != "octo" || app["expiresAt"] == nil {
		t.Fatalf("이은 뒤: %v", app)
	}
	if other := c.want(200, "root", "GET", "/me/github", "")["apps"].([]any)[0].(map[string]any); other["login"] != nil {
		t.Errorf("남의 연결이 보인다: %v", other)
	}

	// 토큰은 잠가 두고, 곧 끝나면 갱신한다.
	leadID := lead
	if tok, login, err := srv.UserToken(ctx, leadID, 77); err != nil || tok != "ghu_first" || login != "octo" || refreshes.Load() != 0 {
		t.Fatalf("토큰: %s %s %v", tok, login, err)
	}
	if _, err := c.conn.Exec(ctx, `update github_user set access_expires = now() + interval '1 minute'`); err != nil {
		t.Fatal(err)
	}
	if tok, _, err := srv.UserToken(ctx, leadID, 77); err != nil || tok != "ghu_second" || refreshes.Load() != 1 {
		t.Fatalf("갱신: %s %v %d", tok, err, refreshes.Load())
	}
	if tok, _, _ := srv.UserToken(ctx, leadID, 77); tok != "ghu_second" || refreshes.Load() != 1 {
		t.Errorf("갱신한 토큰을 두지 않았다: %s", tok)
	}
	if _, err := c.conn.Exec(ctx, `update github_user set access_expires = now() - interval '1 minute', refresh_expires = now() - interval '1 minute'`); err != nil {
		t.Fatal(err)
	}
	if tok, _, err := srv.UserToken(ctx, leadID, 77); err != nil || tok != "" {
		t.Errorf("갱신도 끝났으면 다시 이어야 한다: %s %v", tok, err)
	}
	if tok, _, _ := srv.UserToken(ctx, "nobody", 77); tok != "" {
		t.Error("잇지 않은 사람의 토큰")
	}

	// 관리자가 client secret 을 다시 넣는다 (예전 앱). client id 는 GitHub 에 묻는다.
	c.want(403, "lead", "PUT", "/github/77/client", `{"secret":"secret-from-manifest-0123456789"}`)
	c.want(400, "root", "PUT", "/github/77/client", `{"secret":"short"}`)
	c.want(404, "root", "PUT", "/github/78/client", `{"secret":"secret-from-manifest-0123456789"}`)
	if out := c.want(200, "root", "PUT", "/github/77/client", `{"secret":"secret-from-manifest-0123456789"}`); out["clientId"] != "Iv23liCLIENT" {
		t.Errorf("client: %v", out)
	}

	// 끊기: GitHub 에서도 허락을 거둔다. 감사 기록이 남는다.
	c.want(204, "lead", "DELETE", "/me/github/77", "")
	c.want(404, "lead", "DELETE", "/me/github/77", "")
	if strings.Join(*revoked, ",") != "ghu_second" {
		t.Errorf("거둔 것: %v", *revoked)
	}
	var n int
	if err := c.conn.QueryRow(ctx, `select count(*) from audit_log where action in ('github.user.link', 'github.user.unlink', 'github.client')`).Scan(&n); err != nil || n != 3 {
		t.Errorf("감사 기록 %d %v", n, err)
	}
	if me := c.want(200, "lead", "GET", "/me/github", ""); me["apps"].([]any)[0].(map[string]any)["login"] != nil {
		t.Errorf("끊은 뒤: %v", me)
	}
}

func TestSafeReturn(t *testing.T) {
	for in, want := range map[string]string{
		"/fixes/a?tab=files": "/fixes/a?tab=files", "": "/access?view=mine", "//evil.example": "/access?view=mine",
		"https://evil.example": "/access?view=mine", "/a\\b": "/access?view=mine", "/a\r\nLocation: x": "/access?view=mine",
	} {
		if got := safeReturn(in); got != want {
			t.Errorf("%q → %q", in, got)
		}
	}
}
