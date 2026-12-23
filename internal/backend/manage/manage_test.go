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
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/access"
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
func setup(t *testing.T) client { return setupWith(t, nil) }

// setupWith 는 경로를 달기 전에 Server 를 고칠 수 있게 한다 (선택 기능을 켠 시험).
func setupWith(t *testing.T, tune func(*Server, *store.Store)) client {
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
	ms := New(st, false, log)
	if tune != nil {
		tune(ms, st)
	}
	ms.Routes(mux)
	a := auth.New(auth.Config{Issuer: issuer, ClientID: "c", ClientSecret: "s", PublicURL: site, AllowedGroup: "ops"}, st, log)
	c := client{t, RecordClient("X-Real-Client", a.Protect(mux)), conn, st}
	if _, err := st.EnsureRoot(ctx, issuer, "root"); err != nil {
		t.Fatal(err)
	}
	for _, who := range []string{"root", "lead", "stranger"} {
		c.login(who)
	}
	return c
}

// login 은 who 의 세션을 (다시) 만든다. 쿠키 값은 who 다.
func (c client) login(who string) {
	c.t.Helper()
	h := sha256.Sum256([]byte(who))
	if err := c.st.CreateSession(context.Background(), h[:], store.Session{Issuer: issuer, Subject: who, Username: who, Groups: []string{"ops"}, ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
		c.t.Fatal(err)
	}
}

// do 는 who 로 요청하고 상태 코드와 본문을 준다.
func (c client) do(who, method, path, body string) (int, map[string]any) {
	c.t.Helper()
	if !strings.HasPrefix(path, "/api/") { // 권한 API 는 앞부분을 줄여 쓴다
		path = "/api/v1/access" + path
	}
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Origin", site)
	r.Header.Set("User-Agent", "browser\xff")
	r.Header.Set("X-Real-Client", "203.0.113.7")
	r.Header.Set("X-Forwarded-For", "198.51.100.9") // 정하지 않은 헤더는 쓰지 않는다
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

	// 중지하면 세션이 끝나고, 세션이 남아 있더라도 막힌다.
	c.want(204, "root", "PUT", "/users/"+lead+"/disabled", `{"disabled":true}`)
	c.want(401, "lead", "GET", "/directory", "")
	c.login("lead")
	c.want(403, "lead", "GET", "/directory", "")
}

func TestClusterGrants(t *testing.T) {
	c := setup(t)
	ctx := context.Background()
	id := func(out map[string]any) string { return out["id"].(string) }
	first := c.want(200, "root", "GET", "/directory", "")
	top := first["units"].([]any)[0].(map[string]any)["id"].(string)
	root := first["users"].([]any)[0].(map[string]any)["id"].(string)
	team := id(c.want(200, "root", "POST", "/units", `{"unit":"`+top+`","name":"팀"}`))
	part := id(c.want(200, "root", "POST", "/units", `{"unit":"`+team+`","name":"파트"}`))
	lead := id(c.want(200, "root", "POST", "/users", `{"unit":"`+team+`","name":"lead"}`))
	if _, err := c.conn.Exec(ctx, `insert into access_identity values ($1, 'lead', $2)`, issuer, lead); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"user.create", "group.create", "group.member.add", "grant.create", "grant.revoke"} {
		c.want(200, "root", "POST", "/grants", `{"user":"`+lead+`","permission":"`+p+`","scope":{"unit":"`+team+`"}}`)
	}
	// Pod 보기 권한 하나에는 보는 역할 하나가 따라온다.
	scope := func(p access.Permission, ns string) string {
		return `"permission":"` + string(p) + `","scope":{"namespace":"` + ns + `","group":"","resource":"pods","name":"*"}`
	}
	old := `"permission":"` + string(access.ClusterLogs) + `","scope":{"namespace":"shop","group":"*","resource":"*","name":"*"}`
	c.want(400, "root", "POST", "/grants", `{"user":"`+lead+`",`+old+`}`) // 예전의 쿠버네티스 권한은 더 줄 수 없다
	source := id(c.want(200, "root", "POST", "/grants", `{"user":"`+lead+`",`+scope(access.ResourceView, "shop")+`,"delegable":true}`))
	c.want(200, "root", "POST", "/grants", `{"user":"`+root+`",`+scope(access.ResourceView, "shop")+`}`)

	dev := id(c.want(200, "lead", "POST", "/users", `{"unit":"`+part+`","name":"dev"}`))
	group := id(c.want(200, "lead", "POST", "/groups", `{"unit":"`+part+`","name":"개발"}`))
	c.want(403, "lead", "POST", "/grants", `{"user":"`+dev+`",`+scope(access.ResourceView, "bank")+`}`)
	c.want(403, "lead", "POST", "/grants", `{"user":"`+dev+`",`+scope(access.PodLogs, "shop")+`}`)
	given := id(c.want(200, "lead", "POST", "/grants", `{"group":"`+group+`",`+scope(access.ResourceView, "shop")+`}`))

	role := access.RoleView
	binding := func(user string) access.Binding {
		return access.Binding{User: user, Namespace: "shop", Role: role}
	}
	// state 는 who 에게 보이는 권한 grant 의 상태다. 없으면 "안 보임".
	state := func(who, grant string) string {
		for _, v := range c.want(200, who, "GET", "/directory", "")["grants"].([]any) {
			if g := v.(map[string]any); g["id"] == grant {
				return fmt.Sprint(g["cluster"])
			}
		}
		return "안 보임"
	}
	check := func(name, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("%s: %s, 기대 %s", name, got, want)
		}
	}
	save := func(states map[access.Binding]string) {
		t.Helper()
		if err := c.st.SaveBindings(ctx, states); err != nil {
			t.Fatal(err)
		}
	}
	check("그룹원이 없다", state("lead", given), "none")
	c.want(204, "lead", "POST", "/members", `{"group":"`+group+`","user":"`+dev+`"}`)
	check("아직 확인하지 않았다", state("lead", given), "pending")
	save(map[access.Binding]string{binding(dev): store.BindingApplied, binding(lead): store.BindingDenied})
	check("적용됨", state("lead", given), "applied")
	check("상위 권한의 상태", state("root", source), "denied")
	check("상위 권한은 보이지 않는다", state("lead", source), "안 보임")
	mine, _ := json.Marshal(c.want(200, "lead", "GET", "/me", "")["grants"])
	if !strings.Contains(string(mine), `"cluster":"denied"`) || strings.Contains(string(mine), lead) || strings.Contains(string(mine), source) {
		t.Errorf("내 권한: %s", mine)
	}
	// 그룹이면 가장 나쁜 것을 보여 준다.
	other := id(c.want(200, "lead", "POST", "/users", `{"unit":"`+part+`","name":"other"}`))
	c.want(204, "lead", "POST", "/members", `{"group":"`+group+`","user":"`+other+`"}`)
	check("한 명은 아직", state("lead", given), "pending")
	save(map[access.Binding]string{binding(dev): store.BindingApplied, binding(other): store.BindingMissing})
	check("한 명은 실패", state("lead", given), "missing")
	// 패턴이면 맞는 네임스페이스 가운데 가장 나쁜 것을 보여 준다.
	all := id(c.want(200, "root", "POST", "/grants", `{"user":"`+dev+`",`+scope(access.ResourceView, "*")+`}`))
	save(nil)
	check("맞는 네임스페이스를 모른다", state("root", all), "pending")
	bank := binding(dev)
	bank.Namespace = "bank"
	save(map[access.Binding]string{binding(dev): store.BindingApplied, bank: store.BindingApplied})
	check("모두 적용됨", state("root", all), "applied")
	save(map[access.Binding]string{binding(dev): store.BindingApplied, bank: store.BindingDenied})
	check("하나가 거부됨", state("root", all), "denied")
	c.want(204, "root", "DELETE", "/grants/"+all, "")
	save(map[access.Binding]string{binding(dev): store.BindingApplied, binding(other): store.BindingMissing})
	// 관리기가 멈추면 예전 상태를 보여 주지 않는다.
	if _, err := c.conn.Exec(ctx, `update cluster_binding set checked_at = now() - interval '3 minutes'`); err != nil {
		t.Fatal(err)
	}
	check("오래된 상태", state("lead", given), "pending")
	// 관리기의 상태는 최고 관리자만 본다.
	c.want(403, "lead", "GET", "/binder", "")
	if v := c.want(200, "root", "GET", "/binder", ""); v["triedAt"] != nil || v["stopped"] != false {
		t.Errorf("기록이 없는 관리기: %v", v)
	}
	if err := c.st.SaveSync(ctx, store.SyncRevoke, 1); err != nil {
		t.Fatal(err)
	}
	if v := c.want(200, "root", "GET", "/binder", ""); v["triedAt"] == nil || v["okAt"] != nil || v["problem"] != "revoke" || v["unrevoked"] != 1.0 {
		t.Errorf("거두지 못한 관리기: %v", v)
	}
	// 근거를 거두면 나온 권한과 함께 연결할 것도 없어진다.
	c.want(204, "root", "DELETE", "/grants/"+source, "")
	st, err := c.st.LoadAccess(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// 최고 관리자는 노드 역할을 클러스터 전체에 하나 받는다 (네임스페이스 없음).
	if got := st.Bindings(nil); !slices.Equal(got, []access.Binding{{User: root, Role: access.RoleNodeCordon}, {User: root, Role: access.RoleNodeDrain}, {User: root, Role: access.RoleNodeLogs}, binding(root)}) {
		t.Errorf("남은 바인딩: %v", got)
	}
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
	c.want(401, "lead", "GET", "/me", "") // 사용을 멈출 때 세션도 끝났다
	c.login("lead")

	// 강제 로그아웃: 위 관리자는 되고, 아래 관리자는 위로 못 한다. 목록에 세션 수가 나온다.
	if s := fmt.Sprint(c.want(200, "root", "GET", "/directory", "")["users"]); !strings.Contains(s, "sessions:1") || !strings.Contains(s, "seenAt:") {
		t.Errorf("세션 활동이 나오지 않는다: %s", s)
	}
	c.want(404, "lead", "DELETE", "/users/"+rootID(c)+"/sessions", "") // 볼 수 없는 사람은 없는 것과 같다
	c.want(204, "root", "DELETE", "/users/"+lead+"/sessions", "")
	c.want(401, "lead", "GET", "/me", "")
	c.login("lead")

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
	asked *string // 물어본 사용자 ID
	scope *store.Scope
	err   error
}

func (k kubeScope) Scope(_ context.Context, id string) (*store.Scope, error) {
	if k.asked != nil {
		*k.asked = id
	}
	return k.scope, k.err
}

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
	var asked string
	a.Kubernetes = kubeScope{scope: limit, asked: &asked}
	if sc, err := ask("root"); err != nil || !sc.SeesAll(store.View, "Pod") || sc.SeesAll(store.View, "Node") {
		t.Errorf("쿠버네티스 RBAC 이 적용되지 않았다: %v", err)
	}
	if who, err := c.st.ActorFor(context.Background(), issuer, "root"); err != nil || asked != who.ID {
		t.Errorf("로그인 계정이 아니라 사용자 ID 로 물어야 한다: %q %v", asked, err)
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

func TestPolicyMoveAndAudit(t *testing.T) {
	c := setup(t)
	id := func(out map[string]any) string { return out["id"].(string) }
	count := func() (n int) {
		if err := c.conn.QueryRow(context.Background(), `select (select count(*) from access_grant) + (select count(*) from audit_log)`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	top := id(map[string]any{"id": c.want(200, "root", "GET", "/directory", "")["units"].([]any)[0].(map[string]any)["id"]})
	dev := id(c.want(200, "root", "POST", "/users", `{"unit":"`+top+`","name":"김개발"}`))
	a := id(c.want(200, "root", "POST", "/groups", `{"unit":"`+top+`","name":"옛 그룹"}`))
	b := id(c.want(200, "root", "POST", "/groups", `{"unit":"`+top+`","name":"새 그룹"}`))

	web := `{"namespace":"shop","resource":"pods","owner":"apps/deployments/web"}`
	good := `{"actions":["resource.view","resource.events","resource.view"],"resources":[` + web + `,{"namespace":"shop","group":"apps","resource":"deployments","name":"web"}]}`
	bad := `{"actions":["resource.delete"],"resources":[` + web + `]}` // 아직 없는 기능
	body := func(dry bool, statements ...string) string {
		return fmt.Sprintf(`{"group":"%s","dryRun":%v,"statements":[%s]}`, a, dry, strings.Join(statements, ","))
	}
	before := count()
	items := c.want(200, "root", "POST", "/policies", body(true, good, bad))["items"].([]any)
	if len(items) != 5 || items[0].(map[string]any)["result"] != "ok" || items[4].(map[string]any)["result"] != "invalid" || items[4].(map[string]any)["statement"] != 1.0 {
		t.Fatalf("미리 확인: %v", items)
	}
	if count() != before {
		t.Error("미리 확인만 했는데 무언가 저장됐다")
	}
	c.want(400, "root", "POST", "/policies", body(false, good, bad))
	if n := count(); n != before+1 { // 거부 기록 하나만
		t.Errorf("하나가 틀렸는데 일부가 저장됐다: %d → %d", before, n)
	}
	for _, v := range []string{
		body(true),
		body(true, `{"actions":["resource.view"],"resources":[{"resource":"nodes","name":"*"}]}`), // 네임스페이스를 빠뜨렸다
		body(true, `{"actions":[],"resources":[`+web+`]}`),
		body(true, `{"actions":["resource.view"],"resources":[`+web+`],"effect":"deny"}`),
		body(true, `{"actions":["resource.view"],"resources":[`+strings.Repeat(`{"namespace":"a","resource":"pods","name":"a"},`, 3)+strings.Repeat(web+",", 2)+web+`],"expires":"0001-01-01T00:00:00Z"}`),
	} {
		c.want(400, "root", "POST", "/policies", v)
	}
	many := func(n int) string { // 동작 3개 × 대상 n개
		var rs []string
		for i := range n {
			rs = append(rs, fmt.Sprintf(`{"namespace":"ns%d","resource":"pods","name":"*"}`, i))
		}
		return `{"actions":["resource.view","resource.events","resource.history"],"resources":[` + strings.Join(rs, ",") + `]}`
	}
	if items := c.want(200, "root", "POST", "/policies", body(true, many(100)))["items"].([]any); len(items) != 300 {
		t.Errorf("300개까지 한 번에: %d", len(items))
	}
	c.want(400, "root", "POST", "/policies", body(true, many(101)))
	c.want(404, "root", "POST", "/policies", strings.Replace(body(true, good), a, dev, 1))
	if ids := c.want(200, "root", "POST", "/policies", body(false, good))["ids"].([]any); len(ids) != 4 {
		t.Errorf("준 권한: %v", ids)
	}

	c.want(204, "root", "POST", "/members", `{"group":"`+a+`","user":"`+dev+`"}`)
	c.want(204, "root", "POST", "/members/move", `{"user":"`+dev+`","from":"`+a+`","to":"`+b+`"}`)
	c.want(404, "root", "POST", "/members/move", `{"user":"`+dev+`","from":"`+a+`","to":"`+b+`"}`)
	members := c.want(200, "root", "GET", "/directory", "")["members"].([]any)
	if len(members) != 1 || members[0].(map[string]any)["group"] != b {
		t.Errorf("옮긴 뒤의 구성원: %v", members)
	}
	c.want(204, "root", "PUT", "/groups/"+b+"/name", `{"name":"운영"}`)
	c.want(204, "root", "DELETE", "/groups/"+a, "")

	find := func(query string) []any { return c.want(200, "root", "GET", "/audit?"+query, "")["items"].([]any) }
	moved := find("type=member&outcome=allowed&q=" + url.QueryEscape("옛 그룹"))
	if len(moved) != 2 { // 넣기와 옮기기. 지운 그룹도 그때의 이름으로 찾는다.
		t.Fatalf("구성원 기록: %v", moved)
	}
	e := moved[0].(map[string]any)
	names, cl := e["names"].(map[string]any), e["client"].(map[string]any)
	if e["action"] != "group.member.move" || names[a].(map[string]any)["name"] != "옛 그룹" || names[b].(map[string]any)["name"] != "새 그룹" ||
		names[dev].(map[string]any)["name"] != "김개발" {
		t.Errorf("옮긴 기록: %v", e)
	}
	if cl["ip"] != "203.0.113.7" || cl["agent"] != "browser?" || cl["path"] != "/api/v1/access/members/move" || cl["method"] != "POST" || cl["id"] == "" {
		t.Errorf("요청 정보: %v", cl)
	}
	if v := find("type=group&q=" + url.QueryEscape("운영")); len(v) != 1 || v[0].(map[string]any)["detail"].(map[string]any)["before"] != "새 그룹" {
		t.Errorf("이름을 바꾼 기록: %v", v)
	}
	if v := find("type=grant&outcome=denied"); len(v) != 1 || v[0].(map[string]any)["reason"] != "invalid" {
		t.Errorf("거부한 이유: %v", v)
	}
	if v := find("from=2999-01-01T00:00:00Z"); len(v) != 0 {
		t.Errorf("기간: %v", v)
	}
	root := rootID(c)
	if v := find("actor=" + root); len(v) == 0 || v[0].(map[string]any)["actorId"] != root {
		t.Errorf("한 사람: %v", v)
	}
	if v := find("actor=" + dev); len(v) != 0 {
		t.Errorf("한 일이 없는 사람: %v", v)
	}
	ctx := context.Background()
	who := store.Actor{ID: root, Name: "최고 관리자"}
	for _, sess := range []string{"aa11", "bb22"} {
		if err := c.st.AuditCommand(ctx, who, "shop", "web-1", "uid", "app", sess, "ls "+sess, false, false); err != nil {
			t.Fatal(err)
		}
	}
	if v := find("session=aa11"); len(v) != 1 || v[0].(map[string]any)["detail"].(map[string]any)["command"] != "ls aa11" {
		t.Errorf("한 터미널: %v", v)
	}
	for _, q := range []string{"type=x", "outcome=x", "from=x", "before=-1", "q=%00", "q=%ff", "session=zz", "actor=%00"} {
		c.want(400, "root", "GET", "/audit?"+q, "")
	}
}

func rootID(c client) string {
	c.t.Helper()
	a, err := c.st.ActorFor(context.Background(), issuer, "root")
	if err != nil {
		c.t.Fatal(err)
	}
	return a.ID
}

// 권한의 dry-run: 무엇을 할 수 있는지와 근거. 묻는 사람이 볼 수 있는 사용자와 근거만 보인다.
func TestCheck(t *testing.T) {
	c := setup(t)
	ctx := context.Background()
	id := func(out map[string]any) string { return out["id"].(string) }
	first := c.want(200, "root", "GET", "/directory", "")
	top := first["units"].([]any)[0].(map[string]any)["id"].(string)
	rootID := first["users"].([]any)[0].(map[string]any)["id"].(string)
	team := id(c.want(200, "root", "POST", "/units", `{"unit":"`+top+`","name":"팀"}`))
	lead := id(c.want(200, "root", "POST", "/users", `{"unit":"`+team+`","name":"lead"}`))
	if _, err := c.conn.Exec(ctx, `insert into access_identity values ($1, 'lead', $2)`, issuer, lead); err != nil {
		t.Fatal(err)
	}
	dev := id(c.want(200, "root", "POST", "/users", `{"unit":"`+team+`","name":"dev"}`))
	group := id(c.want(200, "root", "POST", "/groups", `{"unit":"`+team+`","name":"개발"}`))
	c.want(204, "root", "POST", "/members", `{"group":"`+group+`","user":"`+dev+`"}`)
	c.want(200, "root", "POST", "/grants", `{"group":"`+group+`","permission":"resource.view","scope":{"namespace":"shop","group":"","resource":"pods","name":"*"}}`)
	c.want(200, "root", "POST", "/grants", `{"user":"`+dev+`","permission":"configmap.keys.view","scope":{"namespace":"shop","group":"","resource":"configmaps","name":"app","key":"mode"}}`)

	ask := func(who, user, scope string) map[string]map[string]any {
		t.Helper()
		out := c.want(200, who, "POST", "/check", `{"user":"`+user+`","scope":`+scope+`}`)
		items := map[string]map[string]any{}
		for _, v := range out["items"].([]any) {
			m := v.(map[string]any)
			items[m["permission"].(string)] = m
		}
		return items
	}
	pods := ask("root", dev, `{"namespace":"shop","resource":"pods","name":"web-1"}`)
	if pods["resource.view"]["allowed"] != true || len(pods["resource.view"]["via"].([]any)) != 1 || pods["resource.view"]["kubernetes"] != "pending" {
		t.Errorf("그룹으로 받은 보기: %v", pods["resource.view"])
	}
	if pods["pod.logs"]["allowed"] != false || pods["pod.exec"] == nil {
		t.Errorf("받지 않은 것: %v", pods["pod.logs"])
	}
	if _, ok := pods["configmap.keys.view"]; ok {
		t.Error("Pod 에 ConfigMap 권한을 물었다")
	}
	if ask("root", dev, `{"namespace":"bank","resource":"pods"}`)["resource.view"]["allowed"] != false {
		t.Error("다른 네임스페이스에서도 된다")
	}
	cm := ask("root", dev, `{"namespace":"shop","resource":"configmaps","name":"app"}`)
	if cm["configmap.keys.view"]["allowed"] != false || cm["configmap.keys.view"]["partial"] != true {
		t.Errorf("키 하나만 받은 것: %v", cm["configmap.keys.view"])
	}
	if ask("root", dev, `{"namespace":"shop","resource":"configmaps","name":"app","key":"mode"}`)["configmap.keys.view"]["allowed"] != true {
		t.Error("받은 키")
	}
	if all := ask("root", rootID, `{"namespace":"kube-system","resource":"pods"}`); all["pod.exec"]["allowed"] != true || all["pod.exec"]["kubernetes"] != "applied" {
		t.Errorf("최고 관리자: %v", all["pod.exec"])
	}
	// 관리 권한이 없는 사람은 다른 사람을 물을 수 없고, 자기 자신은 된다.
	c.want(404, "lead", "POST", "/check", `{"user":"`+dev+`","scope":{"namespace":"shop","resource":"pods"}}`)
	if ask("lead", lead, `{"namespace":"shop","resource":"pods"}`)["resource.view"]["allowed"] != false {
		t.Error("lead 는 받은 것이 없다")
	}
	for _, bad := range []string{`{"namespace":"shop","resource":"*"}`, `{"namespace":"team-*","resource":"pods"}`, `{"unit":"` + team + `"}`, `{"namespace":"shop","resource":"pods","name":"web-*"}`} {
		c.want(400, "root", "POST", "/check", `{"user":"`+dev+`","scope":`+bad+`}`)
	}
}

// 권한 요청: 다른 사람이 승인해야 하고, 승인하면 요청한 시간만큼의 권한이 생긴다.
func TestRequests(t *testing.T) {
	c := setup(t)
	ctx := context.Background()
	id := func(out map[string]any) string { return out["id"].(string) }
	first := c.want(200, "root", "GET", "/directory", "")
	top := first["units"].([]any)[0].(map[string]any)["id"].(string)
	team := id(c.want(200, "root", "POST", "/units", `{"unit":"`+top+`","name":"팀"}`))
	users := map[string]string{}
	for _, name := range []string{"lead", "dev"} {
		users[name] = id(c.want(200, "root", "POST", "/users", `{"unit":"`+team+`","name":"`+name+`"}`))
		if _, err := c.conn.Exec(ctx, `insert into access_identity values ($1, $2, $3)`, issuer, name, users[name]); err != nil {
			t.Fatal(err)
		}
	}
	c.login("dev") // lead 는 setup 이 로그인했다
	lead, dev := users["lead"], users["dev"]
	week := time.Now().Add(7 * 24 * time.Hour).UTC().Format(time.RFC3339)
	c.want(200, "root", "POST", "/grants", `{"user":"`+lead+`","permission":"user.view","scope":{"unit":"`+team+`"}}`)
	c.want(200, "root", "POST", "/grants", `{"user":"`+lead+`","permission":"grant.create","scope":{"unit":"`+team+`"}}`)
	c.want(200, "root", "POST", "/grants", `{"user":"`+lead+`","permission":"pod.exec","scope":{"namespace":"shop","group":"","resource":"pods","name":"*"},"delegable":true,"expires":"`+week+`"}`)

	ask := func(ns string) string {
		return `{"permission":"pod.exec","scope":{"namespace":"` + ns + `","group":"","resource":"pods","name":"web-1"},"minutes":60,"reason":"장애 확인"}`
	}
	for _, bad := range []string{
		`{"permission":"pod.exec","scope":{"namespace":"shop","group":"","resource":"pods","name":"web-1"},"minutes":60,"reason":"  "}`,
		`{"permission":"pod.exec","scope":{"namespace":"shop","group":"","resource":"pods","name":"web-1"},"minutes":2,"reason":"x"}`,
		`{"permission":"pod.exec","scope":{"namespace":"shop","group":"","resource":"pods","name":"web-1"},"minutes":1441,"reason":"x"}`,
		`{"permission":"grant.create","scope":{"unit":"` + team + `"},"minutes":60,"reason":"x"}`,
		`{"permission":"pod.exec","scope":{"namespace":"shop","group":"","resource":"configmaps","name":"x"},"minutes":60,"reason":"x"}`,
	} {
		c.want(400, "dev", "POST", "/requests", bad)
	}
	c.want(400, "root", "POST", "/requests", ask("shop")) // 최고 관리자는 요청할 것이 없다
	req := id(c.want(200, "dev", "POST", "/requests", ask("shop")))
	other := id(c.want(200, "dev", "POST", "/requests", ask("bank"))) // lead 가 줄 수 없는 곳

	list := func(who string) map[string]map[string]any {
		t.Helper()
		out := map[string]map[string]any{}
		for _, v := range c.want(200, who, "GET", "/requests", "")["items"].([]any) {
			m := v.(map[string]any)
			out[m["id"].(string)] = m
		}
		return out
	}
	if mine := list("dev"); len(mine) != 2 || mine[req]["canDecide"] != false || mine[req]["status"] != "pending" || mine[req]["userName"] != "dev" {
		t.Errorf("내 요청: %v", mine)
	}
	if seen := list("lead"); len(seen) != 1 || seen[req]["canDecide"] != true {
		t.Errorf("lead 가 결정할 요청: %v", seen)
	}
	c.want(403, "dev", "POST", "/requests/"+req+"/approve", "") // 자기 요청
	c.want(403, "lead", "POST", "/requests/"+other+"/approve", "")
	c.want(404, "lead", "POST", "/requests/not-a-uuid/approve", "")
	c.want(204, "lead", "POST", "/requests/"+req+"/approve", `{"note":"30분 안에 끝내세요"}`)
	c.want(400, "lead", "POST", "/requests/"+req+"/approve", "") // 이미 결정함

	got := list("dev")[req]
	if got["status"] != "approved" || got["decidedBy"] != lead || got["note"] != "30분 안에 끝내세요" || got["grant"] == nil {
		t.Errorf("승인한 요청: %v", got)
	}
	var expires time.Time
	if err := c.conn.QueryRow(ctx, `select expires_at from access_grant where id = $1 and user_id = $2 and name = 'web-1'`, got["grant"], dev).Scan(&expires); err != nil {
		t.Fatal(err)
	}
	if d := time.Until(expires); d < 55*time.Minute || d > 61*time.Minute {
		t.Errorf("만료: %v", d)
	}
	check := c.want(200, "root", "POST", "/check", `{"user":"`+dev+`","scope":{"namespace":"shop","resource":"pods","name":"web-1"}}`)
	for _, v := range check["items"].([]any) {
		if m := v.(map[string]any); m["permission"] == "pod.exec" && m["allowed"] != true {
			t.Errorf("승인한 뒤에도 못 한다: %v", m)
		}
	}

	c.want(404, "lead", "DELETE", "/requests/"+other, "") // 요청한 사람만 거둔다
	c.want(204, "dev", "DELETE", "/requests/"+other, "")
	c.want(400, "dev", "DELETE", "/requests/"+other, "")
	third := id(c.want(200, "dev", "POST", "/requests", ask("shop")))
	c.want(204, "root", "POST", "/requests/"+third+"/reject", `{"note":"필요 없음"}`)
	if got := list("dev")[third]; got["status"] != "rejected" || got["grant"] != nil {
		t.Errorf("거절한 요청: %v", got)
	}
	if _, err := c.conn.Exec(ctx, `update access_request set created_at = now() - interval '25 hours' where status = 'pending'`); err != nil {
		t.Fatal(err)
	}
	late := id(c.want(200, "dev", "POST", "/requests", ask("shop")))
	if _, err := c.conn.Exec(ctx, `update access_request set created_at = now() - interval '25 hours' where id = $1`, late); err != nil {
		t.Fatal(err)
	}
	if got := list("dev")[late]; got["status"] != "expired" || got["canDecide"] != false {
		t.Errorf("만료된 요청: %v", got)
	}
	c.want(400, "lead", "POST", "/requests/"+late+"/approve", "")

	audit := c.want(200, "root", "GET", "/audit?type=grant&outcome=allowed&q=request", "")["items"].([]any)
	actions := map[string]int{}
	for _, v := range audit {
		actions[v.(map[string]any)["action"].(string)]++
	}
	if actions["grant.request.approve"] != 1 || actions["grant.request.create"] != 4 || actions["grant.request.cancel"] != 1 || actions["grant.request.reject"] != 1 {
		t.Errorf("감사 기록: %v", actions)
	}
}

func TestClusters(t *testing.T) {
	c := setup(t)
	list := func() []any { return c.want(200, "root", "GET", "/clusters", "")["items"].([]any) }
	if got := list(); len(got) != 1 || got[0].(map[string]any)["local"] != true {
		t.Fatalf("처음에는 자기 클러스터만: %v", got)
	}
	created := c.want(200, "root", "POST", "/clusters", `{"id":"east"}`)
	if key, _ := created["key"].(string); len(key) != 64 {
		t.Fatalf("키: %v", created)
	}
	if got := list(); len(got) != 2 || got[1].(map[string]any)["id"] != "east" || got[1].(map[string]any)["key"] != nil {
		t.Fatalf("목록에 키가 나오면 안 된다: %v", got)
	}
	c.want(409, "root", "POST", "/clusters", `{"id":"east"}`)
	for _, bad := range []string{`{"id":"default"}`, `{"id":"East"}`, `{"id":"-x"}`, `{"id":""}`, `{"id":"east","x":1}`} {
		c.want(400, "root", "POST", "/clusters", bad)
	}
	// 최고 관리자가 아니면 목록도 볼 수 없다.
	c.want(403, "lead", "GET", "/clusters", "")
	c.want(403, "lead", "POST", "/clusters", `{"id":"west"}`)
	c.want(403, "lead", "DELETE", "/clusters/east", "")
	c.want(204, "root", "DELETE", "/clusters/east", "")
	c.want(404, "root", "DELETE", "/clusters/east", "")
	n := 0
	if err := c.conn.QueryRow(context.Background(), `select count(*) from audit_log where action like 'cluster.%' and target = 'east'`).Scan(&n); err != nil || n != 2 {
		t.Errorf("감사 기록 %d %v", n, err)
	}
}

// 긴급 노드 셸은 바로 줄 수 없고, 30분 안의 요청을 다른 사람이 승인해야 생긴다.
func TestNodeShellRequest(t *testing.T) {
	c := setup(t)
	ctx := context.Background()
	id := func(out map[string]any) string { return out["id"].(string) }
	top := c.want(200, "root", "GET", "/directory", "")["units"].([]any)[0].(map[string]any)["id"].(string)
	dev := id(c.want(200, "root", "POST", "/users", `{"unit":"`+top+`","name":"dev"}`))
	if _, err := c.conn.Exec(ctx, `insert into access_identity values ($1, $2, $3)`, issuer, "dev", dev); err != nil {
		t.Fatal(err)
	}
	c.login("dev")
	soon := time.Now().Add(20 * time.Minute).UTC().Format(time.RFC3339)
	node := `{"namespace":"","group":"","resource":"nodes","name":"n1"}`
	c.want(400, "root", "POST", "/grants", `{"user":"`+dev+`","permission":"node.shell","scope":`+node+`,"expires":"`+soon+`"}`)
	c.want(400, "dev", "POST", "/requests", `{"permission":"node.shell","scope":`+node+`,"minutes":60,"reason":"디스크가 찼다"}`)
	c.want(400, "dev", "POST", "/requests", `{"permission":"node.shell","scope":{"namespace":"","group":"","resource":"pods","name":"x"},"minutes":30,"reason":"x"}`)
	req := id(c.want(200, "dev", "POST", "/requests", `{"permission":"node.shell","scope":`+node+`,"minutes":30,"reason":"디스크가 찼다"}`))
	c.want(403, "dev", "POST", "/requests/"+req+"/approve", "")
	c.want(204, "root", "POST", "/requests/"+req+"/approve", "")
	var expires time.Time
	if err := c.conn.QueryRow(ctx, `select expires_at from access_grant where user_id = $1 and permission = 'node.shell' and name = 'n1' and namespace = ''`, dev).Scan(&expires); err != nil {
		t.Fatal(err)
	}
	if d := time.Until(expires); d < 25*time.Minute || d > 31*time.Minute {
		t.Errorf("만료: %v", d)
	}
}
