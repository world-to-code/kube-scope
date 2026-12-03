package auth

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type memory struct {
	m        map[string]store.Session
	err      error
	audit    []string
	auditErr error
}

func (f *memory) AuditLogin(_ context.Context, v store.Session, action string, allowed bool) error {
	f.audit = append(f.audit, fmt.Sprintf("%s %s %v", action, v.Username, allowed))
	return f.auditErr
}

func (f *memory) CreateSession(_ context.Context, h []byte, v store.Session) error {
	f.m[string(h)] = v
	return f.err
}
func (f *memory) GetSession(_ context.Context, h []byte, now time.Time) (store.Session, error) {
	if f.err != nil {
		return store.Session{}, f.err
	}
	v, ok := f.m[string(h)]
	if !ok || !v.ExpiresAt.After(now) {
		return store.Session{}, store.ErrNotFound
	}
	return v, nil
}
func (f *memory) DeleteSession(_ context.Context, h []byte) error {
	if f.err != nil {
		return f.err
	}
	delete(f.m, string(h))
	return nil
}

// idp 는 코드를 ID 토큰으로 바꿔 주는 가짜 Keycloak 이다.
type idp struct {
	*httptest.Server
	key    *rsa.PrivateKey
	signer *rsa.PrivateKey
	claims map[string]any
	form   url.Values
}

func newIDP(t *testing.T) *idp {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	p := &idp{key: key, signer: key}
	b64 := base64.RawURLEncoding.EncodeToString
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, map[string]any{"issuer": p.URL, "authorization_endpoint": p.URL + "/auth", "token_endpoint": p.URL + "/token",
			"jwks_uri": p.URL + "/keys", "id_token_signing_alg_values_supported": []string{"RS256"}})
	})
	mux.HandleFunc("/keys", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, map[string]any{"keys": []any{map[string]string{"kty": "RSA", "alg": "RS256", "use": "sig", "kid": "k",
			"n": b64(p.key.N.Bytes()), "e": b64(big.NewInt(int64(p.key.E)).Bytes())}}})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		p.form = r.PostForm
		body, _ := json.Marshal(p.claims)
		in := b64([]byte(`{"alg":"RS256","kid":"k"}`)) + "." + b64(body)
		sum := sha256.Sum256([]byte(in))
		sig, _ := rsa.SignPKCS1v15(rand.Reader, p.signer, crypto.SHA256, sum[:])
		writeJSON(w, 200, map[string]any{"access_token": "a", "token_type": "Bearer", "id_token": in + "." + b64(sig)})
	})
	p.Server = httptest.NewServer(mux)
	t.Cleanup(p.Close)
	return p
}

const site = "https://scope.test"

func setup(t *testing.T) (*idp, *memory, http.Handler) {
	t.Helper()
	p := newIDP(t)
	mem := &memory{m: map[string]store.Session{}}
	a := New(Config{Issuer: p.URL, ClientID: "kubescope", ClientSecret: "x", PublicURL: site, AllowedGroup: "ops"}, mem, slog.New(slog.NewTextHandler(io.Discard, nil)))
	mux := http.NewServeMux()
	a.Routes(mux)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		u, _ := UserFrom(r.Context())
		_, _ = io.WriteString(w, "user="+u.Username)
	})
	return p, mem, a.Protect(mux)
}

func do(h http.Handler, method, target string, cookies []*http.Cookie, origin string) *http.Response {
	r := httptest.NewRequest(method, target, nil)
	for _, c := range cookies {
		r.AddCookie(c)
	}
	if origin != "" {
		r.Header.Set("Origin", origin)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w.Result()
}

func cookie(res *http.Response, name string) *http.Cookie {
	for _, c := range res.Cookies() {
		if c.Name == name {
			return c
		}
	}
	return nil
}

// start 는 로그인을 시작하고, IdP 가 줄 정상 ID 토큰을 준비한다.
func start(t *testing.T, p *idp, h http.Handler, next string) (url.Values, *http.Cookie) {
	t.Helper()
	res := do(h, "GET", "/api/v1/auth/login?next="+url.QueryEscape(next), nil, "")
	u, err := url.Parse(res.Header.Get("Location"))
	if err != nil || !strings.HasPrefix(u.String(), p.URL+"/auth") {
		t.Fatalf("IdP 로 가지 않았다: %v %v", u, err)
	}
	q := u.Query()
	p.claims = map[string]any{"iss": p.URL, "aud": "kubescope", "sub": "u-1", "nonce": q.Get("nonce"), "preferred_username": "kim",
		"groups": []string{"ops"}, "iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix()}
	return q, cookie(res, loginCookie)
}

func TestLoginFlow(t *testing.T) {
	p, mem, h := setup(t)
	q, lc := start(t, p, h, "/browse?q=web")
	if q.Get("code_challenge_method") != "S256" || q.Get("redirect_uri") != site+callbackPath {
		t.Fatalf("로그인 요청이 다르다: %v", q)
	}
	res := do(h, "GET", callbackPath+"?code=c&state="+q.Get("state"), []*http.Cookie{lc}, "")
	if got := res.Header.Get("Location"); got != "/browse?q=web" {
		t.Fatalf("돌아간 곳이 다르다: %s", got)
	}
	sum := sha256.Sum256([]byte(p.form.Get("code_verifier")))
	if base64.RawURLEncoding.EncodeToString(sum[:]) != q.Get("code_challenge") {
		t.Fatal("PKCE 값이 맞지 않는다")
	}
	sc := cookie(res, sessionCookie)
	if sc == nil || !sc.Secure || !sc.HttpOnly || sc.Path != "/" || sc.Domain != "" || sc.SameSite != http.SameSiteLaxMode {
		t.Fatalf("세션 쿠키 속성이 다르다: %+v", sc)
	}
	if c := cookie(res, loginCookie); c == nil || c.MaxAge >= 0 {
		t.Fatal("로그인 쿠키를 지우지 않았다")
	}
	if _, raw := mem.m[sc.Value]; raw || len(mem.m) != 1 {
		t.Fatal("쿠키 값을 그대로 저장했다")
	}
	body, _ := io.ReadAll(do(h, "GET", "/api/v1/resources", []*http.Cookie{sc}, "").Body)
	if string(body) != "user=kim" {
		t.Fatalf("사용자가 전달되지 않았다: %s", body)
	}

	for _, origin := range []string{"", "https://other.test"} {
		if res := do(h, "POST", "/api/v1/auth/logout", []*http.Cookie{sc}, origin); res.StatusCode != 403 {
			t.Fatalf("Origin %q 로 로그아웃됐다: %d", origin, res.StatusCode)
		}
	}
	mem.err = errors.New("db")
	if res := do(h, "POST", "/api/v1/auth/logout", []*http.Cookie{sc}, site); res.StatusCode != 503 {
		t.Fatalf("세션을 못 지웠는데 성공이라고 했다: %d", res.StatusCode)
	}
	mem.err = nil
	if res := do(h, "POST", "/api/v1/auth/logout", []*http.Cookie{sc}, site); res.StatusCode != 204 {
		t.Fatalf("로그아웃 실패: %d", res.StatusCode)
	}
	if res := do(h, "GET", "/api/v1/resources", []*http.Cookie{sc}, ""); res.StatusCode != 401 {
		t.Fatalf("로그아웃한 세션이 유효하다: %d", res.StatusCode)
	}
	if got := strings.Join(mem.audit, ","); got != "login kim true,logout kim true" {
		t.Fatalf("감사 기록: %s", got)
	}

	// 기록하지 못하면 들여보내지 않는다.
	mem.auditErr = errors.New("db")
	q, lc = start(t, p, h, "/")
	res = do(h, "GET", callbackPath+"?code=c&state="+q.Get("state"), []*http.Cookie{lc}, "")
	if res.Header.Get("Location") != "/?login=unavailable" || cookie(res, sessionCookie) != nil || len(mem.m) != 0 {
		t.Fatal("로그인을 기록하지 못했는데 들여보냈다")
	}
}

func TestLoginRejected(t *testing.T) {
	other, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name, want string
		change     func(p *idp, q url.Values) // 정상 로그인에서 하나만 바꾼다
		noCookie   bool
	}{
		{"state 가 다름", "expired", func(_ *idp, q url.Values) { q.Set("state", "x") }, false},
		{"다른 브라우저", "expired", func(*idp, url.Values) {}, true},
		{"nonce 가 다름", "failed", func(p *idp, _ url.Values) { p.claims["nonce"] = "x" }, false},
		{"다른 클라이언트의 토큰", "failed", func(p *idp, _ url.Values) { p.claims["aud"] = "other" }, false},
		{"다른 발급자", "failed", func(p *idp, _ url.Values) { p.claims["iss"] = "https://evil" }, false},
		{"만료된 토큰", "failed", func(p *idp, _ url.Values) { p.claims["exp"] = time.Now().Add(-time.Hour).Unix() }, false},
		{"서명이 다름", "failed", func(p *idp, _ url.Values) { p.signer = other }, false},
		{"사용자 이름 없음", "failed", func(p *idp, _ url.Values) { delete(p.claims, "preferred_username") }, false},
		{"허용 그룹이 아님", "denied", func(p *idp, _ url.Values) { p.claims["groups"] = []string{"ops-dev"} }, false},
		{"그룹 없음", "denied", func(p *idp, _ url.Values) { delete(p.claims, "groups") }, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			p, mem, h := setup(t)
			q, lc := start(t, p, h, "/")
			c.change(p, q)
			cookies := []*http.Cookie{lc}
			if c.noCookie {
				cookies = nil
			}
			res := do(h, "GET", callbackPath+"?code=c&state="+url.QueryEscape(q.Get("state")), cookies, "")
			if got := res.Header.Get("Location"); got != "/?login="+c.want {
				t.Fatalf("결과가 다르다: %s", got)
			}
			if len(mem.m) != 0 || cookie(res, sessionCookie) != nil {
				t.Fatal("세션이 만들어졌다")
			}
			if denied := len(mem.audit) == 1 && strings.HasSuffix(mem.audit[0], "false"); denied != (c.want == "denied") {
				t.Fatalf("감사 기록: %v", mem.audit)
			}
		})
	}
}

func TestProtect(t *testing.T) {
	p, mem, h := setup(t)
	for path, want := range map[string]int{
		"/api/v1/resources": 401, "/api/v1/새-경로": 401, "/": 401, "/api/v1/auth/": 401, "/api/v1/auth/me/x": 401, "/healthz/x": 401,
		"/healthz": 200, "/metrics": 200, "/api/v1/auth/me": 200,
	} {
		if res := do(h, "GET", path, nil, ""); res.StatusCode != want {
			t.Errorf("%s: %d, 기대 %d", path, res.StatusCode, want)
		}
	}
	c := []*http.Cookie{{Name: sessionCookie, Value: "tok"}}
	valid := store.Session{Issuer: p.URL, Username: "kim", Groups: []string{"ops"}, ExpiresAt: time.Now().Add(time.Hour)}
	for name, change := range map[string]func(*store.Session){
		"만료":     func(v *store.Session) { v.ExpiresAt = time.Now().Add(-time.Second) },
		"발급자 변경": func(v *store.Session) { v.Issuer = "https://old" },
		"그룹 변경":  func(v *store.Session) { v.Groups = []string{"old"} },
	} {
		v := valid
		change(&v)
		mem.m[string(hash("tok"))] = v
		if res := do(h, "GET", "/api/v1/resources", c, ""); res.StatusCode != 401 {
			t.Errorf("%s: %d", name, res.StatusCode)
		}
	}
	mem.m[string(hash("tok"))] = valid
	if res := do(h, "GET", "/api/v1/resources", c, ""); res.StatusCode != 200 {
		t.Errorf("유효한 세션: %d", res.StatusCode)
	}
	for _, origin := range []string{"", "null", "https://evil.example.com"} {
		for _, method := range []string{"POST", "PUT", "PATCH", "DELETE"} {
			if res := do(h, method, "/api/v1/resources", c, origin); res.StatusCode != 403 {
				t.Errorf("%s 를 Origin %q 로 보냈는데 %d", method, origin, res.StatusCode)
			}
		}
	}
	mem.err = errors.New("db")
	if res := do(h, "GET", "/api/v1/resources", c, ""); res.StatusCode != 503 {
		t.Errorf("DB 가 멈췄는데 %d", res.StatusCode)
	}
}

func TestDisabled(t *testing.T) {
	a := New(Config{}, nil, slog.Default())
	mux := http.NewServeMux()
	a.Routes(mux)
	body, _ := io.ReadAll(do(a.Protect(mux), "GET", "/api/v1/auth/me", nil, "").Body)
	if strings.TrimSpace(string(body)) != `{"enabled":false,"method":"","user":null}` {
		t.Fatalf("me: %s", body)
	}
}

func TestLoadConfig(t *testing.T) {
	full := map[string]string{"OIDC_ISSUER": "https://idp", "OIDC_CLIENT_ID": "c", "OIDC_CLIENT_SECRET": "s", "PUBLIC_URL": site + "/", "OIDC_ALLOWED_GROUP": "ops"}
	load := func(drop, key, value string) (Config, error) {
		return LoadConfig(func(k string) string {
			if k == drop {
				return ""
			}
			if k == key {
				return value
			}
			return full[k]
		})
	}
	if c, err := load("", "", ""); err != nil || !c.Enabled() || c.PublicURL != site {
		t.Fatalf("정상 설정: %+v %v", c, err)
	}
	for k := range full {
		if _, err := load(k, "", ""); err == nil {
			t.Errorf("%s 없이 시작한다", k)
		}
	}
	for _, v := range []string{"http://scope.test", "https://scope.test/app", "scope.test", "http://localhost.evil.test", "http://127.0.0.1.nip.io:8080"} {
		if _, err := load("", "PUBLIC_URL", v); err == nil {
			t.Errorf("PUBLIC_URL %q 를 받았다", v)
		}
	}
	// port-forward 로 시험할 때
	for _, v := range []string{"http://localhost:8080", "http://127.0.0.1:8080", "http://localhost"} {
		if _, err := load("", "PUBLIC_URL", v); err != nil {
			t.Errorf("PUBLIC_URL %q: %v", v, err)
		}
	}
	if c, err := LoadConfig(func(string) string { return "" }); err != nil || c.Enabled() {
		t.Fatalf("빈 설정: %+v %v", c, err)
	}
}

func TestSafeNext(t *testing.T) {
	for in, want := range map[string]string{
		"/browse?q=a": "/browse?q=a", "": "/", "//evil.test": "/", "https://evil.test": "/", `/\evil.test`: "/",
		"/%2Fevil.test": "/", "/api/v1/auth/login": "/", "/a\nb": "/", "/" + strings.Repeat("a", 2000): "/",
	} {
		if got := safeNext(in); got != want {
			t.Errorf("%q → %q, 기대 %q", in, got, want)
		}
	}
}

type tokenTable map[string]store.Actor

func (t tokenTable) TokenActor(_ context.Context, token string, _ time.Time) (store.Actor, error) {
	if a, ok := t[token]; ok {
		return a, nil
	}
	return store.Actor{}, store.ErrNotFound
}

// API 토큰은 MCPPath 에서만 받고, MCPPath 는 토큰으로만 받는다 (12-03).
func TestAPITokenOnlyOnMCP(t *testing.T) {
	p := newIDP(t)
	mem := &memory{m: map[string]store.Session{}}
	a := New(Config{Issuer: p.URL, ClientID: "kubescope", ClientSecret: "x", PublicURL: site, AllowedGroup: "ops"}, mem, slog.New(slog.NewTextHandler(io.Discard, nil)))
	a.UseTokens(tokenTable{"kst_good": {ID: "bot", Name: "bot"}})
	mux := http.NewServeMux()
	a.Routes(mux)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		who, _ := TokenActorFrom(r.Context())
		u, _ := UserFrom(r.Context())
		_, _ = io.WriteString(w, "token="+who.ID+" user="+u.Username)
	})
	h := a.Protect(mux)
	call := func(method, path, bearer, origin string, cookie bool) (int, string) {
		r := httptest.NewRequest(method, path, strings.NewReader("{}"))
		if bearer != "" {
			r.Header.Set("Authorization", "Bearer "+bearer)
		}
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		if cookie {
			r.AddCookie(&http.Cookie{Name: sessionCookie, Value: "tok"})
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code, w.Body.String()
	}
	mem.m[string(hash("tok"))] = store.Session{Issuer: p.URL, Username: "kim", Groups: []string{"ops"}, ExpiresAt: time.Now().Add(time.Hour)}

	if code, body := call("POST", MCPPath, "kst_good", "", false); code != 200 || body != "token=bot user=" {
		t.Errorf("좋은 토큰: %d %s", code, body)
	}
	for name, c := range map[string]struct {
		bearer, origin string
		cookie         bool
	}{
		"토큰 없음":         {},
		"모르는 토큰":        {bearer: "kst_bad"},
		"세션 쿠키만":        {cookie: true},
		"다른 사이트 Origin": {bearer: "kst_good", origin: "https://evil.example.com"},
	} {
		want := 401
		if c.origin != "" {
			want = 403
		}
		if code, _ := call("POST", MCPPath, c.bearer, c.origin, c.cookie); code != want {
			t.Errorf("%s: %d, 기대 %d", name, code, want)
		}
	}
	if code, _ := call("POST", MCPPath, "kst_good", site, false); code != 200 {
		t.Errorf("이 사이트 Origin: %d", code)
	}
	// 다른 경로에서는 토큰을 받지 않는다
	if code, _ := call("GET", "/api/v1/resources", "kst_good", "", false); code != 401 {
		t.Errorf("토큰으로 다른 API: %d", code)
	}
}
