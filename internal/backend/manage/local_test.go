package manage

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const pw1, pw2 = "correct horse battery 1", "correct horse battery 2"

// browser 는 쿠키를 기억하는 브라우저 하나다.
type browser struct {
	t      *testing.T
	h      http.Handler
	cookie string
	origin string
}

func (b *browser) do(method, path string, body any) (int, map[string]any) {
	b.t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		b.t.Fatal(err)
	}
	r := httptest.NewRequest(method, "/api/v1"+path, strings.NewReader(string(raw)))
	r.Header.Set("Origin", b.origin)
	if b.cookie != "" {
		r.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: b.cookie})
	}
	w := httptest.NewRecorder()
	b.h.ServeHTTP(w, r)
	for _, c := range w.Result().Cookies() {
		if !c.Secure || !c.HttpOnly || c.Path != "/" || c.Domain != "" {
			b.t.Errorf("쿠키 속성: %+v", c)
		}
		b.cookie = c.Value
	}
	var out map[string]any
	json.Unmarshal(w.Body.Bytes(), &out) //nolint:errcheck
	return w.Code, out
}

func (b *browser) want(status int, method, path string, body any) map[string]any {
	b.t.Helper()
	code, out := b.do(method, path, body)
	if code != status {
		b.t.Fatalf("%s %s: %d %v, 기대 %d", method, path, code, out, status)
	}
	return out
}

type m = map[string]string

func localServer(t *testing.T) (func() *browser, client) {
	c := setup(t)
	if _, err := c.conn.Exec(context.Background(), `delete from access_user; delete from access_unit; delete from auth_session; delete from audit_log`); err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	mux := http.NewServeMux()
	New(c.st, true, log).Routes(mux)
	a := auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: site}, c.st, log)
	a.UseLocal(c.st)
	a.Routes(mux)
	h := a.Protect(mux)
	return func() *browser { return &browser{t: t, h: h, origin: site} }, c
}

func rootToken(t *testing.T, c client) string {
	t.Helper()
	token, _, err := c.st.RootLink(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func TestLocalLogin(t *testing.T) {
	open, c := localServer(t)
	ctx := context.Background()
	root := open()
	if me := root.want(200, "GET", "/auth/me", nil); me["method"] != "local" || me["user"] != nil {
		t.Fatalf("%v", me)
	}
	root.want(401, "GET", "/access/me", nil)
	old := rootToken(t, c)
	token := rootToken(t, c)
	root.want(404, "POST", "/auth/local/setup", m{"token": old, "login": "admin", "password": pw1}) // 새로 만들면 전의 것은 쓸 수 없다
	root.want(400, "POST", "/auth/local/setup", m{"token": token, "login": "admin", "password": "short"})
	root.want(400, "POST", "/auth/local/setup", m{"token": token, "login": "관리자", "password": pw1})
	evil := open()
	evil.origin = "https://other.example.com"
	evil.want(403, "POST", "/auth/local/setup", m{"token": token, "login": "admin", "password": pw1})
	root.want(204, "POST", "/auth/local/setup", m{"token": token, "login": " Admin ", "password": pw1})
	if me := root.want(200, "GET", "/access/me", nil); me["root"] != true {
		t.Fatalf("%v", me)
	}
	open().want(404, "POST", "/auth/local/setup", m{"token": token, "login": "thief", "password": pw1})
	evil.want(403, "POST", "/auth/local/login", m{"login": "admin", "password": pw1})

	// 틀린 비밀번호와 없는 아이디는 똑같이 답한다.
	_, a := open().do("POST", "/auth/local/login", m{"login": "admin", "password": pw2})
	_, b := open().do("POST", "/auth/local/login", m{"login": "nobody", "password": pw2})
	if fmt.Sprint(a) != fmt.Sprint(b) {
		t.Errorf("답이 다르다: %v %v", a, b)
	}

	// 초대받은 사람이 아이디와 비밀번호를 정한다. 겹치는 아이디면 초대는 그대로 남는다.
	top := root.want(200, "GET", "/access/directory", nil)["units"].([]any)[0].(map[string]any)["id"].(string)
	dev := root.want(200, "POST", "/access/users", m{"unit": top, "name": "dev"})["id"].(string)
	invite := root.want(200, "POST", "/access/users/"+dev+"/invite", nil)["token"].(string)
	kim := open()
	kim.want(409, "POST", "/auth/local/setup", m{"token": invite, "login": "admin", "password": pw1})
	// 자체 계정으로 로그인한 사람이 다른 사람의 초대를 자기 계정에 연결할 수 없다.
	root.want(404, "POST", "/access/accept", m{"token": invite})
	kim.want(204, "POST", "/auth/local/setup", m{"token": invite, "login": "kim", "password": pw1})
	if me := kim.want(200, "GET", "/access/me", nil); me["root"] != false || me["id"] != dev {
		t.Fatalf("%v", me)
	}
	root.want(403, "POST", "/access/users/"+dev+"/invite", nil) // 먼저 로그인 수단을 없애야 한다

	// 비밀번호를 바꾸면 다른 브라우저의 세션이 끝난다.
	phone := open()
	phone.want(204, "POST", "/auth/local/login", m{"login": "KIM", "password": pw1})
	kim.want(400, "POST", "/auth/local/password", m{"current": pw2, "password": pw2})
	open().want(401, "POST", "/auth/local/password", m{"current": pw1, "password": pw2})
	kim.want(204, "POST", "/auth/local/password", m{"current": pw1, "password": pw2})
	kim.want(200, "GET", "/access/me", nil)
	phone.want(401, "GET", "/access/me", nil)
	phone.want(401, "POST", "/auth/local/login", m{"login": "kim", "password": pw1})
	phone.want(204, "POST", "/auth/local/login", m{"login": "kim", "password": pw2})

	// 사용 중지하면 세션이 바로 끝나고 로그인도 안 된다. 다시 켜면 새로 로그인한다.
	root.want(204, "PUT", "/access/users/"+dev+"/disabled", map[string]bool{"disabled": true})
	kim.want(401, "GET", "/access/me", nil)
	phone.want(401, "GET", "/access/me", nil)
	open().want(401, "POST", "/auth/local/login", m{"login": "kim", "password": pw2})
	root.want(204, "PUT", "/access/users/"+dev+"/disabled", map[string]bool{"disabled": false})
	phone.want(204, "POST", "/auth/local/login", m{"login": "kim", "password": pw2})
	phone.want(200, "GET", "/access/me", nil)

	// 강제 로그아웃: 자체 로그인 세션도 끝난다.
	root.want(204, "DELETE", "/access/users/"+dev+"/sessions", nil)
	phone.want(401, "GET", "/access/me", nil)
	phone.want(204, "POST", "/auth/local/login", m{"login": "kim", "password": pw2})

	// 로그인 수단을 없애면 세션도 끝나고, 새 비밀번호를 정해도 되살아나지 않는다.
	root.want(204, "DELETE", "/access/users/"+dev+"/identity", nil)
	phone.want(401, "GET", "/access/me", nil)
	again := root.want(200, "POST", "/access/users/"+dev+"/invite", nil)["token"].(string)
	open().want(204, "POST", "/auth/local/setup", m{"token": again, "login": "kim", "password": pw1})
	kim.want(401, "GET", "/access/me", nil)

	// 최고 관리자의 링크를 새로 만들면 전의 비밀번호와 세션은 쓸 수 없고, 사람은 그대로다.
	before := root.want(200, "GET", "/access/me", nil)["id"]
	reset := rootToken(t, c)
	root.want(401, "GET", "/access/me", nil)
	open().want(401, "POST", "/auth/local/login", m{"login": "admin", "password": pw1})
	root.want(204, "POST", "/auth/local/setup", m{"token": reset, "login": "admin", "password": pw2})
	if after := root.want(200, "GET", "/access/me", nil)["id"]; after != before {
		t.Errorf("최고 관리자가 바뀌었다: %v %v", before, after)
	}
	root.want(204, "POST", "/auth/logout", nil)
	root.want(401, "GET", "/access/me", nil)

	var leaked int
	if err := c.conn.QueryRow(ctx, `
select (select count(*) from access_password where hash not like '$argon2id$%')
  + (select count(*) from audit_log where detail::text like '%correct horse%' or actor like '%correct horse%' or target = any($1) or actor_id = any($1))`,
		[]string{token, invite, again, reset}).Scan(&leaked); err != nil || leaked != 0 {
		t.Errorf("비밀값이 남았다: %d %v", leaked, err)
	}
	for _, action := range []string{"root.link", "user.password.setup", "user.password.change", "login", "logout", "user.unlink"} {
		var n int
		if err := c.conn.QueryRow(ctx, `select count(*) from audit_log where action = $1 and outcome = 'allowed'`, action).Scan(&n); err != nil || n == 0 {
			t.Errorf("감사 기록이 없다: %s %v", action, err)
		}
	}
}

func TestLocalThrottle(t *testing.T) {
	open, c := localServer(t)
	ctx := context.Background()
	open().want(204, "POST", "/auth/local/setup", m{"token": rootToken(t, c), "login": "admin", "password": pw1})

	// 한꺼번에 보내도 다섯 번까지만 확인한다. 없는 아이디도 같다.
	for _, login := range []string{"admin", "nobody"} {
		var mu sync.Mutex
		var wg sync.WaitGroup
		codes := map[int]int{}
		for range 12 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				code, _ := open().do("POST", "/auth/local/login", m{"login": login, "password": pw2})
				mu.Lock()
				codes[code]++
				mu.Unlock()
			}()
		}
		wg.Wait()
		if codes[401] != 5 || codes[429] != 7 {
			t.Errorf("%s: %v", login, codes)
		}
	}
	open().want(429, "POST", "/auth/local/login", m{"login": "admin", "password": pw1}) // 막힌 동안은 맞아도 안 된다
	if _, err := c.conn.Exec(ctx, `update auth_attempt set blocked_until = now()`); err != nil {
		t.Fatal(err)
	}
	open().want(401, "POST", "/auth/local/login", m{"login": "admin", "password": pw2})
	var wait float64
	if err := c.conn.QueryRow(ctx, `select max(extract(epoch from blocked_until - now())) from auth_attempt`).Scan(&wait); err != nil || wait < 50 || wait > 61 {
		t.Errorf("여섯 번째 뒤에 막힌 시간: %v초 %v", wait, err)
	}
	if _, err := c.conn.Exec(ctx, `update auth_attempt set blocked_until = now(), failures = 2000000000`); err != nil {
		t.Fatal(err)
	}
	open().want(401, "POST", "/auth/local/login", m{"login": "admin", "password": pw2})
	if err := c.conn.QueryRow(ctx, `select max(extract(epoch from blocked_until - now())) from auth_attempt`).Scan(&wait); err != nil || wait < 890 || wait > 901 {
		t.Errorf("가장 길게 막힌 시간: %v초 %v", wait, err)
	}
	if _, err := c.conn.Exec(ctx, `update auth_attempt set blocked_until = now()`); err != nil {
		t.Fatal(err)
	}
	open().want(204, "POST", "/auth/local/login", m{"login": "admin", "password": pw1})
	var detail string
	if err := c.conn.QueryRow(ctx, `select detail::text from audit_log where action = 'login' order by seq desc limit 1`).Scan(&detail); err != nil || !strings.Contains(detail, "failedBefore") {
		t.Errorf("앞선 실패 횟수가 기록되지 않았다: %s %v", detail, err)
	}
}

// 비밀번호를 확인한 뒤 세션을 만들기 전에 비밀번호가 바뀌면 들어올 수 없다.
func TestLocalSessionNeedsCurrentPassword(t *testing.T) {
	open, c := localServer(t)
	ctx := context.Background()
	open().want(204, "POST", "/auth/local/setup", m{"token": rootToken(t, c), "login": "admin", "password": pw1})
	acc, err := c.st.LocalAccount(ctx, "admin")
	if err != nil {
		t.Fatal(err)
	}
	if err := c.st.ChangePassword(ctx, acc, "$argon2id$new"); err != nil {
		t.Fatal(err)
	}
	v := store.Session{Issuer: store.LocalIssuer, Subject: acc.User, Username: "admin", ExpiresAt: time.Now().Add(time.Hour)}
	if err := c.st.StartLocalSession(ctx, []byte("x"), v, acc.Hash); err != store.ErrNotFound {
		t.Errorf("예전 비밀번호로 세션을 만들었다: %v", err)
	}
	if err := c.st.ChangePassword(ctx, acc, "$argon2id$other"); err != store.ErrNotFound {
		t.Errorf("예전 비밀번호로 다시 바꿨다: %v", err)
	}
}

// 로그인 방식을 OIDC 로 바꾸면 자체 로그인은 막히고, 사용자는 그대로 남아 새 초대로 연결한다.
func TestSwitchToOIDC(t *testing.T) {
	open, c := localServer(t)
	root := open()
	root.want(204, "POST", "/auth/local/setup", m{"token": rootToken(t, c), "login": "admin", "password": pw1})
	id := root.want(200, "GET", "/access/me", nil)["id"]

	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	mux := http.NewServeMux()
	New(c.st, false, log).Routes(mux)
	a := auth.New(auth.Config{Issuer: issuer, ClientID: "c", ClientSecret: "s", PublicURL: site, AllowedGroup: "ops"}, c.st, log)
	a.UseLocal(c.st)
	a.Routes(mux)
	root.h = a.Protect(mux)
	if me := root.want(200, "GET", "/auth/me", nil); me["method"] != "oidc" || me["user"] != nil {
		t.Errorf("자체 로그인 세션이 남았다: %v", me)
	}
	root.want(401, "GET", "/access/me", nil)
	if code, _ := root.do("POST", "/auth/local/login", m{"login": "admin", "password": pw1}); code != 404 {
		t.Errorf("OIDC 인데 자체 로그인이 된다: %d", code)
	}

	token := rootToken(t, c)
	if err := c.st.AcceptInvite(context.Background(), issuer, "sub", "admin", token); err != nil {
		t.Fatal(err)
	}
	if who, err := c.st.ActorFor(context.Background(), issuer, "sub"); err != nil || who.ID != id {
		t.Errorf("같은 사용자로 연결되지 않았다: %+v %v", who, err)
	}
}
