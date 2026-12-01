package manage

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const site, issuer = "https://scope.example.com", "https://idp.example.com"

type client struct {
	t    *testing.T
	h    http.Handler
	conn *pgx.Conn
	st   *store.Store
}

// setup 은 로그인 보호까지 포함한 실제 처리 경로를 실제 PostgreSQL 에 연결한다.
func setup(t *testing.T) client {
	t.Helper()
	dsn := os.Getenv("KUBESCOPE_TEST_DSN")
	if dsn == "" {
		t.Skip("KUBESCOPE_TEST_DSN 없음")
	}
	ctx := context.Background()
	schema := fmt.Sprintf("m_%d", time.Now().UnixNano())
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Exec(ctx, "create schema "+schema+"; set search_path to "+schema); err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	st, err := store.Open(ctx, u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		st.Close()
		conn.Exec(ctx, "drop schema "+schema+" cascade") //nolint:errcheck
		conn.Close(ctx)                                  //nolint:errcheck
	})
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	mux := http.NewServeMux()
	New(st, false, log).Routes(mux)
	a := auth.New(auth.Config{Issuer: issuer, ClientID: "c", ClientSecret: "s", PublicURL: site, AllowedGroup: "ops"}, st, log)
	c := client{t, a.Protect(mux), conn, st}
	if _, err := st.EnsureRoot(ctx, issuer, "root"); err != nil {
		t.Fatal(err)
	}
	for _, who := range []string{"root", "lead", "stranger"} {
		h := sha256.Sum256([]byte(who))
		if err := st.CreateSession(ctx, h[:], store.Session{Issuer: issuer, Subject: who, Username: who, Groups: []string{"ops"}, ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
			t.Fatal(err)
		}
	}
	return c
}

// do 는 who 로 요청하고 상태 코드와 본문을 준다.
func (c client) do(who, method, path, body string) (int, map[string]any) {
	c.t.Helper()
	r := httptest.NewRequest(method, "/api/v1/access"+path, strings.NewReader(body))
	r.Header.Set("Origin", site)
	r.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: who})
	w := httptest.NewRecorder()
	c.h.ServeHTTP(w, r)
	var out map[string]any
	if w.Body.Len() > 0 {
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			c.t.Fatalf("%s %s: %v", method, path, err)
		}
	}
	return w.Code, out
}

func (c client) want(status int, who, method, path, body string) map[string]any {
	c.t.Helper()
	code, out := c.do(who, method, path, body)
	if code != status {
		c.t.Fatalf("%s %s %s %s: %d %v, 기대 %d", who, method, path, body, code, out, status)
	}
	return out
}

func TestManage(t *testing.T) {
	c := setup(t)
	id := func(out map[string]any) string { return out["id"].(string) }
	top := c.want(200, "root", "GET", "/directory", "")["units"].([]any)[0].(map[string]any)["id"].(string)

	c.want(401, "nobody", "GET", "/me", "")
	c.want(403, "stranger", "GET", "/me", "")
	c.want(403, "stranger", "POST", "/users", `{"unit":"`+top+`","name":"x"}`)

	team := id(c.want(200, "root", "POST", "/units", `{"unit":"`+top+`","name":"팀"}`))
	part := id(c.want(200, "root", "POST", "/units", `{"unit":"`+team+`","name":"파트"}`))
	lead := id(c.want(200, "root", "POST", "/users", `{"unit":"`+team+`","name":"lead"}`))
	if _, err := c.conn.Exec(context.Background(), `insert into access_identity values ($1, 'lead', $2)`, issuer, lead); err != nil {
		t.Fatal(err)
	}
	if d := c.want(200, "lead", "GET", "/directory", ""); len(d["users"].([]any))+len(d["units"].([]any)) != 0 {
		t.Fatalf("권한이 없는데 보인다: %v", d)
	}
	c.want(404, "lead", "POST", "/users", `{"unit":"`+part+`","name":"dev"}`)
	for _, p := range []string{"user.create", "user.disable", "group.create", "group.member.add", "grant.create", "grant.revoke"} {
		c.want(200, "root", "POST", "/grants", `{"user":"`+lead+`","permission":"`+p+`","scope":{"unit":"`+team+`"}}`)
	}
	pods := `"permission":"resource.view","scope":{"namespace":"shop","resource":"pods","name":"*"}`
	source := id(c.want(200, "root", "POST", "/grants", `{"user":"`+lead+`",`+pods+`,"delegable":true}`))

	dev := id(c.want(200, "lead", "POST", "/users", `{"unit":"`+part+`","name":"dev"}`))
	group := id(c.want(200, "lead", "POST", "/groups", `{"unit":"`+part+`","name":"개발"}`))
	given := id(c.want(200, "lead", "POST", "/grants", `{"group":"`+group+`",`+pods+`}`))
	c.want(204, "lead", "POST", "/members", `{"group":"`+group+`","user":"`+dev+`"}`)

	d := c.want(200, "lead", "GET", "/directory", "")
	raw, _ := json.Marshal(d)
	for _, hidden := range []string{top, lead, source, "최고 관리자"} {
		if strings.Contains(string(raw), hidden) {
			t.Errorf("하위 관리자에게 %s 가 보인다: %s", hidden, raw)
		}
	}
	for _, shown := range []string{team, part, dev, group, given} {
		if !strings.Contains(string(raw), shown) {
			t.Errorf("%s 가 빠졌다: %s", shown, raw)
		}
	}
	raw, _ = json.Marshal(c.want(200, "lead", "GET", "/me", "")["grants"])
	if strings.Contains(string(raw), source) || strings.Contains(string(raw), "parent") || !strings.Contains(string(raw), `"pods"`) {
		t.Errorf("내 권한: %s", raw)
	}

	for _, v := range []struct {
		status             int
		method, path, body string
	}{
		{403, "POST", "/grants", `{"user":"` + dev + `","permission":"resource.view","scope":{"namespace":"*","resource":"pods","name":"*"}}`},
		{403, "POST", "/grants", `{"user":"` + dev + `","permission":"user.create","scope":{"unit":"` + part + `"}}`}, // 나눠 줄 수 없게 받았다
		{404, "POST", "/grants", `{"user":"` + lead + `",` + pods + `}`},
		{400, "POST", "/grants", `{"user":"` + dev + `",` + pods + `,"parent":"` + source + `"}`},
		{400, "POST", "/grants", `{"user":"` + dev + `",` + pods + `,"expires":"0001-01-01T00:00:00Z"}`},
		{400, "POST", "/users", `{"unit":"` + part + `","name":"x"} {}`},
		{400, "POST", "/users", `{"unit":"` + part + `","name":"` + strings.Repeat("a", 20000) + `"}`},
		{400, "PUT", "/users/" + dev + "/disabled", `{}`},
		{404, "PUT", "/users/" + lead + "/disabled", `{"disabled":true}`},
		{404, "DELETE", "/grants/" + source, ""},
		{404, "DELETE", "/units/" + top, ""},
		{404, "DELETE", "/users/%00", ""},
		{403, "GET", "/audit", ""},
	} {
		c.want(v.status, "lead", v.method, v.path, v.body)
	}

	c.want(204, "lead", "PUT", "/users/"+dev+"/disabled", `{"disabled":true}`)
	c.want(204, "root", "DELETE", "/grants/"+source, "")
	if d := c.want(200, "root", "GET", "/directory", ""); strings.Contains(fmt.Sprint(d["grants"]), given) {
		t.Error("근거를 거뒀는데 나온 권한이 남았다")
	}
	// 그룹에 남은 권한이 없으므로 다시 켜도 얻는 것이 없다.
	c.want(204, "lead", "PUT", "/users/"+dev+"/disabled", `{"disabled":false}`)
	audit := c.want(200, "root", "GET", "/audit", "")
	if s := fmt.Sprint(audit["items"]); !strings.Contains(s, "denied") || !strings.Contains(s, "grant.revoke") {
		t.Errorf("감사 기록이 빠졌다: %s", s)
	}

	// 중지하면 남은 세션으로도 바로 막힌다.
	c.want(204, "root", "PUT", "/users/"+lead+"/disabled", `{"disabled":true}`)
	c.want(403, "lead", "GET", "/directory", "")
}

func TestInvite(t *testing.T) {
	c := setup(t)
	id := func(out map[string]any) string { return out["id"].(string) }
	top := c.want(200, "root", "GET", "/directory", "")["units"].([]any)[0].(map[string]any)["id"].(string)
	team := id(c.want(200, "root", "POST", "/units", `{"unit":"`+top+`","name":"팀"}`))
	lead := id(c.want(200, "root", "POST", "/users", `{"unit":"`+team+`","name":"lead"}`))
	for _, p := range []string{"user.create", "user.invite"} {
		c.want(200, "root", "POST", "/grants", `{"user":"`+lead+`","permission":"`+p+`","scope":{"unit":"`+team+`"}}`)
	}
	invite := func(who, user string) string {
		return c.want(200, who, "POST", "/users/"+user+"/invite", "")["token"].(string)
	}
	accept := func(status int, who, token string) {
		t.Helper()
		c.want(status, who, "POST", "/accept", `{"token":"`+token+`"}`)
	}

	old := invite("root", lead)
	token := invite("root", lead)
	accept(401, "nobody", token)
	accept(404, "lead", old) // 새로 만들면 전의 것은 쓸 수 없다
	accept(404, "lead", "")
	accept(404, "root", token) // 이미 연결된 계정
	if raw, err := base64.RawURLEncoding.DecodeString(token); err != nil || len(raw) != 32 {
		t.Fatalf("초대 값: %v", err)
	}
	var stored int
	if err := c.conn.QueryRow(context.Background(), `select count(*) from access_invite where token_hash = $1`, []byte(token)).Scan(&stored); err != nil || stored != 0 {
		t.Fatalf("초대 값을 그대로 저장했다: %v", err)
	}
	accept(204, "lead", token)
	accept(404, "stranger", token) // 한 번만 쓴다
	c.want(200, "lead", "GET", "/me", "")
	c.want(403, "root", "POST", "/users/"+lead+"/invite", "") // 먼저 연결을 끊어야 한다

	// 초대한 뒤 상위 관리자가 더 강한 권한을 주면 그 링크는 쓸 수 없다.
	dev := id(c.want(200, "lead", "POST", "/users", `{"unit":"`+team+`","name":"dev"}`))
	token = invite("lead", dev)
	grant := id(c.want(200, "root", "POST", "/grants", `{"user":"`+dev+`","permission":"resource.view","scope":{"namespace":"shop","resource":"pods","name":"*"}}`))
	accept(404, "stranger", token)
	c.want(403, "lead", "POST", "/users/"+dev+"/invite", "")
	c.want(204, "root", "DELETE", "/grants/"+grant, "")
	if _, err := c.conn.Exec(context.Background(), `update access_invite set expires_at = now()`); err != nil {
		t.Fatal(err)
	}
	accept(404, "stranger", token) // 만료

	// 만든 사람이 사용 중지되면 쓸 수 없다.
	token = invite("lead", dev)
	c.want(204, "root", "PUT", "/users/"+lead+"/disabled", `{"disabled":true}`)
	accept(404, "stranger", token)
	c.want(204, "root", "PUT", "/users/"+lead+"/disabled", `{"disabled":false}`)
	accept(204, "stranger", token)

	if s := fmt.Sprint(c.want(200, "lead", "GET", "/directory", "")["users"]); !strings.Contains(s, "linked:true") {
		t.Errorf("연결된 것이 나오지 않는다: %s", s)
	}
	c.want(204, "lead", "DELETE", "/users/"+dev+"/identity", "")
	c.want(401, "stranger", "GET", "/me", "") // 남은 세션도 바로 끝난다
	raw := fmt.Sprint(c.want(200, "root", "GET", "/audit", "")["items"])
	if !strings.Contains(raw, "user.link") || !strings.Contains(raw, "user.unlink") || !strings.Contains(raw, "login:stranger") || strings.Contains(raw, token) {
		t.Errorf("감사 기록: %s", raw)
	}
}

type kubeScope struct {
	scope *store.Scope
	err   error
}

func (k kubeScope) Scope(context.Context) (*store.Scope, error) { return k.scope, k.err }

func TestAuthorizer(t *testing.T) {
	c := setup(t)
	a := &Authorizer{Accounts: c.st}
	ask := func(who string) (scope *store.Scope, err error) {
		h := http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { scope, err = a.Scope(r.Context()) })
		p := auth.New(auth.Config{Issuer: issuer, ClientID: "c", ClientSecret: "s", PublicURL: site, AllowedGroup: "ops"}, c.st, slog.New(slog.NewTextHandler(io.Discard, nil)))
		r := httptest.NewRequest("GET", "/api/v1/resources", nil)
		r.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: who})
		p.Protect(h).ServeHTTP(httptest.NewRecorder(), r)
		return scope, err
	}
	if sc, err := ask("root"); err != nil || !sc.SeesAll(store.History, "Pod", "Node") {
		t.Errorf("root: %v", err)
	}
	if sc, err := ask("stranger"); !errors.Is(err, store.ErrNotFound) || sc != nil {
		t.Errorf("등록되지 않은 계정: %v %v", sc, err)
	}
	if sc, err := a.Scope(context.Background()); err == nil || sc != nil {
		t.Error("로그인하지 않았는데 범위가 나왔다")
	}
	limit, err := store.NewScope([]store.Grant{{Resource: "pods", Kind: "Pod", All: true}})
	if err != nil {
		t.Fatal(err)
	}
	a.Kubernetes = kubeScope{scope: limit}
	if sc, err := ask("root"); err != nil || !sc.SeesAll(store.View, "Pod") || sc.SeesAll(store.View, "Node") {
		t.Errorf("쿠버네티스 RBAC 이 적용되지 않았다: %v", err)
	}
	a.Kubernetes = kubeScope{err: errors.New("api")}
	if sc, err := ask("root"); err == nil || sc != nil {
		t.Error("쿠버네티스 RBAC 을 확인하지 못했는데 범위가 나왔다")
	}
	a.Kubernetes = kubeScope{}
	if sc, _ := ask("root"); sc != nil {
		t.Error("쿠버네티스 범위가 없는데 범위가 나왔다")
	}
}

func TestOrigin(t *testing.T) {
	c := setup(t)
	r := httptest.NewRequest("POST", "/api/v1/access/users", strings.NewReader(`{}`))
	r.Header.Set("Origin", "https://other.example.com")
	r.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "root"})
	w := httptest.NewRecorder()
	c.h.ServeHTTP(w, r)
	if w.Code != 403 || !strings.Contains(w.Body.String(), "bad_origin") {
		t.Fatalf("다른 사이트의 요청: %d %s", w.Code, w.Body)
	}
}
