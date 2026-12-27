package manage

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/github"
	"github.com/world-to-code/kube-scope/internal/backend/secretbox"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// fakeGitHub 는 앱 만들기와 설치 목록만 아는 GitHub 다.
func fakeGitHub(t *testing.T) (*httptest.Server, string) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	pemKey := string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)}))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "POST /app-manifests/goodcode/conversions":
			json.NewEncoder(w).Encode(map[string]any{"id": 77, "slug": "kubescope-t", "name": "KubeScope t", "html_url": "https://github.com/apps/kubescope-t", "pem": pemKey, "owner": map[string]string{"login": "me"}}) //nolint:errcheck
		case "GET /orgs/my-org":
			w.Write([]byte(`{"login":"my-org"}`)) //nolint:errcheck
		case "GET /app/installations":
			w.Write([]byte(`[{"id":5,"html_url":"https://github.com/settings/installations/5","repository_selection":"selected","account":{"login":"me"}}]`)) //nolint:errcheck
		case "POST /app/installations/5/access_tokens":
			w.Write([]byte(`{"token":"ghs_x"}`)) //nolint:errcheck
		case "GET /installation/repositories":
			w.Write([]byte(`{"repositories":[{"full_name":"me/deploy"}]}`)) //nolint:errcheck
		default:
			http.Error(w, `{"message":"Not Found"}`, http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, pemKey
}

// callback 은 GitHub 에서 돌아온 브라우저다: Origin 없는 GET 이고 쿠키만 실린다.
func (c client) callback(who, query string) string {
	c.t.Helper()
	r := httptest.NewRequest("GET", "/api/v1/access/github/callback?"+query, nil)
	r.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: who})
	w := httptest.NewRecorder()
	c.h.ServeHTTP(w, r)
	if w.Code != http.StatusSeeOther {
		c.t.Fatalf("callback %s: %d %s", query, w.Code, w.Body)
	}
	loc, _ := url.Parse(w.Header().Get("Location"))
	if loc.Path != GitHubPage || strings.Contains(w.Body.String()+w.Header().Get("Location"), "PRIVATE KEY") {
		c.t.Fatalf("돌아갈 곳: %s", w.Header().Get("Location"))
	}
	return loc.Query().Get("result")
}

func TestGitHubConnect(t *testing.T) {
	gh, pemKey := fakeGitHub(t)
	box, _ := secretbox.New(base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	c := setupWith(t, func(s *Server, st *store.Store) {
		s.GitHub = &GitHubLink{Store: st, Box: box, Client: github.New("https://github.example", gh.URL), PublicURL: site}
	})
	ctx := context.Background()

	// 최고 관리자만. 연결 전에는 앱이 없다.
	c.want(403, "lead", "GET", "/github", "")
	c.want(403, "lead", "POST", "/github/manifest", `{"name":"KubeScope t"}`)
	c.want(403, "lead", "DELETE", "/github/1", "")
	st := c.want(200, "root", "GET", "/github", "")
	if st["available"] != true || len(st["apps"].([]any)) != 0 {
		t.Fatalf("처음: %v", st)
	}
	c.want(404, "root", "DELETE", "/github/1", "")
	c.want(400, "root", "DELETE", "/github/x", "")
	for _, bad := range []string{`{"name":""}`, `{"name":"<b>"}`, `{"name":"ok","org":"a/b"}`, `{"name":"ok","x":1}`} {
		c.want(400, "root", "POST", "/github/manifest", bad)
	}

	start := c.want(200, "root", "POST", "/github/manifest", `{"name":"KubeScope t","org":"my-org"}`)
	action, _ := url.Parse(start["action"].(string))
	state := action.Query().Get("state")
	if action.Host != "github.example" || action.Path != "/organizations/my-org/settings/apps/new" || len(state) < 40 {
		t.Fatalf("action: %v", start["action"])
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(start["manifest"].(string)), &m); err != nil || m["redirect_url"] != site+"/api/v1/access/github/callback" || m["public"] != false {
		t.Fatalf("manifest: %v %v", m, err)
	}

	// GitHub 에 없는 조직(오타)이면 떠나기 전에 막는다.
	if out := c.want(400, "root", "POST", "/github/manifest", `{"name":"ok","org":"nope"}`); !strings.Contains(out["error"].(map[string]any)["message"].(string), "조직이 없습니다") {
		t.Errorf("없는 조직: %v", out)
	}
	// 조직에 만들려 했는데 GitHub 가 내 계정에 만들어 돌려보냈다 (그 조직의 앱을 만들 권한이 없는 경우): 연결하지 않는다.
	if got := c.callback("root", "code=goodcode&state="+state); got != "wrongowner" {
		t.Fatalf("다른 계정에 만들어진 앱: %s", got)
	}
	if st := c.want(200, "root", "GET", "/github", ""); len(st["apps"].([]any)) != 0 {
		t.Fatalf("바라지 않은 앱이 저장됐다: %v", st)
	}
	start = c.want(200, "root", "POST", "/github/manifest", `{"name":"KubeScope t"}`)
	action, _ = url.Parse(start["action"].(string))
	state = action.Query().Get("state")

	// 남이 그 state 로 돌아오거나, state 가 틀리면 저장하지 않는다. 틀린 시도가 맞는 state 를 태우지도 않는다.
	if got := c.callback("lead", "code=goodcode&state="+state); got != "forbidden" {
		t.Errorf("다른 사람: %s", got)
	}
	if got := c.callback("root", "code=goodcode&state=nope"); got != "expired" {
		t.Errorf("틀린 state: %s", got)
	}
	if got := c.callback("root", "code=goodcode&state="+state); got != "connected" {
		t.Fatalf("연결: %s", got)
	}
	if got := c.callback("root", "code=goodcode&state="+state); got != "expired" {
		t.Errorf("state 는 한 번만: %s", got)
	}

	// DB 에는 잠근 값만 있고, 같은 열쇠로만 풀린다.
	var sealed []byte
	if err := c.conn.QueryRow(ctx, `select private_key from github_app`).Scan(&sealed); err != nil || bytes.Contains(sealed, []byte("PRIVATE KEY")) {
		t.Fatalf("원문이 저장됐다: %v", err)
	}
	if plain, err := box.Open(sealed, githubPurpose); err != nil || string(plain) != pemKey {
		t.Fatalf("풀기: %v", err)
	}

	// 처음에는 GitHub 를 기다리지 않고 앱만 준다. 새로 물으면 설치 목록까지 준다.
	st = c.want(200, "root", "GET", "/github", "")
	if first := st["apps"].([]any)[0].(map[string]any); first["checking"] != true || len(first["installations"].([]any)) != 0 {
		t.Errorf("기다리지 않는 첫 답: %v", first)
	}
	st = c.want(200, "root", "GET", "/github?fresh=1", "")
	raw, _ := json.Marshal(st)
	if strings.Contains(string(raw), "PRIVATE KEY") || strings.Contains(string(raw), "privateKey") {
		t.Fatal("상태에 키가 나온다")
	}
	apps := st["apps"].([]any)
	if len(apps) != 1 {
		t.Fatalf("apps: %v", apps)
	}
	app := apps[0].(map[string]any)
	if app["slug"] != "kubescope-t" || app["owner"] != "me" || app["installUrl"] != "https://github.example/apps/kubescope-t/installations/new" || app["createdBy"] != "최고 관리자" {
		t.Errorf("app: %v", app)
	}
	inst := app["installations"].([]any)
	if len(inst) != 1 || inst[0].(map[string]any)["account"] != "me" || inst[0].(map[string]any)["repos"].([]any)[0] != "me/deploy" {
		t.Errorf("installations: %v", inst)
	}

	// 연결된 동안에도 앱을 더 만들 수 있다 (조직마다 하나씩). 끊을 때는 앱을 짚는다. GitHub 가 코드를 거절하면 저장하지 않는다.
	c.want(200, "root", "POST", "/github/manifest", `{"name":"another","org":"my-org"}`)
	c.want(404, "root", "DELETE", "/github/999999", "")
	c.want(204, "root", "DELETE", fmt.Sprintf("/github/%d", int64(app["id"].(float64))), "")
	again := c.want(200, "root", "POST", "/github/manifest", `{"name":"again"}`)
	u, _ := url.Parse(again["action"].(string))
	if u.Path != "/settings/apps/new" {
		t.Errorf("개인 계정: %s", u.Path)
	}
	if got := c.callback("root", "code=expiredcode&state="+u.Query().Get("state")); got != "refused" {
		t.Errorf("거절된 코드: %s", got)
	}
	if st := c.want(200, "root", "GET", "/github", ""); len(st["apps"].([]any)) != 0 {
		t.Errorf("거절됐는데 저장됐다: %v", st)
	}
}

func TestGitHubUnavailableAndBrokenKey(t *testing.T) {
	gh, _ := fakeGitHub(t)
	box, _ := secretbox.New(base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	link := &GitHubLink{Client: github.New("", gh.URL), PublicURL: site}
	c := setupWith(t, func(s *Server, st *store.Store) { link.Store = st; s.GitHub = link })

	// 열쇠가 없으면 시작할 수 없고 이유를 알려 준다.
	st := c.want(200, "root", "GET", "/github", "")
	if st["available"] != false || !strings.Contains(st["reason"].(string), "SECRET_KEY") {
		t.Fatalf("%v", st)
	}
	if out := c.want(409, "root", "POST", "/github/manifest", `{"name":"x"}`); !strings.Contains(out["error"].(map[string]any)["message"].(string), "SECRET_KEY") {
		t.Errorf("%v", out)
	}
	if got := c.callback("root", "code=goodcode&state=x"); got != "unavailable" {
		t.Errorf("%s", got)
	}

	// 다른 열쇠로 잠근 키가 남아 있으면: 오류가 아니라 "풀 수 없다" 는 상태. 끊을 수는 있다.
	link.Box = box
	other, _ := secretbox.New(base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{8}, 32)))
	sealed, _ := other.Seal([]byte("pem"), githubPurpose)
	if err := c.st.SaveGitHubApp(context.Background(), store.Actor{ID: "r", Name: "root"}, store.GitHubApp{AppID: 1, Slug: "s", Name: "n", Owner: "o", HTMLURL: "u", PrivateKey: sealed}); err != nil {
		t.Fatal(err)
	}
	st = c.want(200, "root", "GET", "/github", "")
	broken := st["apps"].([]any)[0].(map[string]any)
	if !strings.Contains(broken["problem"].(string), "SECRET_KEY") || len(broken["installations"].([]any)) != 0 {
		t.Errorf("%v", st)
	}
	c.want(204, "root", "DELETE", "/github/1", "")
}
