package live

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 표에서는 이름, 종류, 키 개수, 만든 시각만 읽는다. 어노테이션(last-applied 에 값이 들어 있을 수 있다)은 버린다.
func TestSecretTable(t *testing.T) {
	raw := `{"kind":"Table","metadata":{"continue":"x"},"columnDefinitions":[{"name":"Name"},{"name":"Type"},{"name":"Data"},{"name":"Age"}],
	"rows":[{"cells":["db","Opaque",2,"3d"],"object":{"metadata":{"name":"db","creationTimestamp":"2026-12-01T00:00:00Z",
	"annotations":{"kubectl.kubernetes.io/last-applied-configuration":"{\"data\":{\"password\":\"SECRETVALUE\"}}"}}}},
	{"cells":["tls","kubernetes.io/tls",3,"1d"],"object":{"metadata":{"name":"tls"}}}]}`
	rows, more, err := secretTable([]byte(raw))
	if err != nil || !more || len(rows) != 2 || rows[0] != (SecretRow{Name: "db", Type: "Opaque", Keys: 2, Created: time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)}) || rows[1].Type != "kubernetes.io/tls" || rows[1].Keys != 3 {
		t.Errorf("%+v %v %v", rows, more, err)
	}
	if _, _, err := secretTable([]byte(`{"kind":"SecretList","items":[]}`)); err == nil {
		t.Error("표가 아닌 것을 받았다")
	}
}

type secretCase struct {
	name   string
	path   string
	body   string
	grants []access.Grant
	root   bool
	kube   error
	status int
	asked  bool     // API 서버에 물었나
	has    []string // 응답에 있어야 하는 것
	lacks  []string // 응답에 없어야 하는 것
	audit  string   // 감사 기록의 이유. "-" 면 없다
}

func TestSecrets(t *testing.T) {
	sec := func(name, key string) access.Scope {
		return access.Scope{Namespace: "shop", Resource: "secrets", Name: name, Key: key}
	}
	view := grant(access.SecretView, sec("app-*", ""))
	userKey := access.Grant{ID: "k", User: user1, Permission: access.SecretValues, Scope: sec("app-db", "user")}
	// 최고 관리자도 Secret 은 받아야 본다
	all := access.Grant{ID: "a", User: user1, Permission: access.SecretValues, Scope: sec(access.Any, access.Any)}
	gr := schema.GroupResource{Resource: "secrets"}
	const list, keys, value = "secrets/list", "secrets/keys", "secrets/value"
	cases := []secretCase{
		{name: "목록: 허락된 이름만", path: list, body: `{"namespace":"shop"}`, grants: []access.Grant{view}, status: 200, asked: true, has: []string{`"app-db"`, `"more":false`}, lacks: []string{`"other"`}, audit: ""},
		{name: "목록: 최고 관리자도 받지 않으면 묻지 않는다", path: list, body: `{"namespace":"shop"}`, root: true, status: 403, audit: "forbidden"},
		{name: "목록: 받은 최고 관리자는 모두", path: list, body: `{"namespace":"shop"}`, root: true, grants: []access.Grant{all}, status: 200, asked: true, has: []string{`"app-db"`, `"other"`}, audit: ""},
		{name: "목록: 권한이 없으면 묻지 않는다", path: list, body: `{"namespace":"shop"}`, status: 403, audit: "forbidden"},
		{name: "다른 클러스터를 고른 화면: 묻지도 기록하지도 않는다", path: list + "?cluster=east", body: `{"namespace":"shop"}`, root: true, status: 404, audit: "-"},
		{name: "자기 클러스터 이름은 된다", path: list + "?cluster=default", body: `{"namespace":"shop"}`, root: true, grants: []access.Grant{all}, status: 200, asked: true, has: []string{`"other"`}, audit: ""},
		{name: "목록: 다른 네임스페이스", path: list, body: `{"namespace":"bank"}`, grants: []access.Grant{view}, status: 403, audit: "forbidden"},
		{name: "목록: RBAC 거부", path: list, body: `{"namespace":"shop"}`, grants: []access.Grant{view}, kube: apierrors.NewForbidden(gr, "", errors.New("SECRETVALUE")), status: 403, asked: true, audit: "kubernetes_forbidden"},
		{name: "목록: API 서버 오류", path: list, body: `{"namespace":"shop"}`, grants: []access.Grant{view}, kube: errors.New("SECRETVALUE"), status: 502, asked: true, audit: "-"},
		{name: "목록: 이름을 주면 안 된다", path: list, body: `{"namespace":"shop","name":"x"}`, grants: []access.Grant{view}, status: 400, audit: "-"},
		{name: "키: 값 권한이 있는 키만", path: keys, body: `{"namespace":"shop","name":"app-db"}`, grants: []access.Grant{userKey}, status: 200, asked: true, has: []string{`"user"`, `"hidden":1`}, lacks: []string{`"password"`, "admin"}, audit: ""},
		{name: "키: 목록 권한만 있으면 묻지 않는다", path: keys, body: `{"namespace":"shop","name":"app-db"}`, grants: []access.Grant{view}, status: 403, audit: "forbidden"},
		{name: "키: 볼 수 없는 Secret 은 없다고 한다", path: keys, body: `{"namespace":"shop","name":"other"}`, grants: []access.Grant{view, userKey}, status: 404, audit: "not_found"},
		{name: "값: 허락된 키", path: value, body: `{"namespace":"shop","name":"app-db","key":"user"}`, grants: []access.Grant{userKey}, status: 200, asked: true, has: []string{`"value":"admin"`}, audit: ""},
		{name: "값: 최고 관리자도 사용자 신원으로", path: value, body: `{"namespace":"shop","name":"app-db","key":"user"}`, root: true, grants: []access.Grant{all}, status: 200, asked: true, has: []string{`"value":"admin"`, `"binary":false`}, audit: ""},
		{name: "값: 다른 키는 거부", path: value, body: `{"namespace":"shop","name":"app-db","key":"password"}`, grants: []access.Grant{userKey}, status: 403, audit: "forbidden"},
		{name: "값: 볼 수 없는 Secret", path: value, body: `{"namespace":"shop","name":"other","key":"user"}`, grants: []access.Grant{userKey}, status: 404, audit: "not_found"},
		{name: "값: 키에 *", path: value, body: `{"namespace":"shop","name":"app-db","key":"*"}`, root: true, status: 400, audit: "-"},
		{name: "값: 모르는 필드", path: value, body: `{"namespace":"shop","name":"app-db","key":"user","as":"x"}`, root: true, status: 400, audit: "-"},
		{name: "값: RBAC 거부", path: value, body: `{"namespace":"shop","name":"app-db","key":"user"}`, root: true, grants: []access.Grant{all}, kube: apierrors.NewForbidden(gr, "app-db", errors.New("SECRETVALUE")), status: 403, asked: true, audit: "kubernetes_forbidden"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) { runSecret(t, c, nil) })
	}
	// 기록하지 못하면 값을 주지 않는다.
	t.Run("값: 감사 기록 실패", func(t *testing.T) {
		runSecret(t, secretCase{path: value, body: `{"namespace":"shop","name":"app-db","key":"user"}`, root: true, grants: []access.Grant{all}, status: 500, asked: true, audit: ""}, errors.New("db"))
	})
}

func runSecret(t *testing.T, c secretCase, auditErr error) {
	t.Helper()
	f := &fakeStore{actor: store.Actor{ID: user1, Name: "u"}, grants: c.grants, root: c.root, auditErr: auditErr}
	asked := ""
	reader := SecretReader{
		List: func(_ context.Context, username, ns string) ([]SecretRow, bool, error) {
			asked = username + " " + ns
			if c.kube != nil {
				return nil, false, c.kube
			}
			return []SecretRow{{Name: "app-db", Type: "Opaque", Keys: 2}, {Name: "other", Type: "Opaque", Keys: 1}}, false, nil
		},
		Get: func(_ context.Context, username, ns, name string) (*corev1.Secret, error) {
			asked = username + " " + ns + "/" + name
			if c.kube != nil {
				return nil, c.kube
			}
			return &corev1.Secret{ObjectMeta: metav1.ObjectMeta{ResourceVersion: "3"}, Type: corev1.SecretTypeOpaque,
				Data: map[string][]byte{"user": []byte("admin"), "password": []byte("SECRETVALUE")}}, nil
		},
	}
	var logs bytes.Buffer
	log := slog.New(slog.NewTextHandler(&logs, nil))
	mux := http.NewServeMux()
	New(f, nil, nil, nil, nil, nil, nil, "default", "kubescope-users", log).WithSecrets(reader).Routes(mux)
	h := auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, f, log).Protect(mux)
	r := httptest.NewRequest("POST", Path+c.path, strings.NewReader(c.body))
	r.Header.Set("Origin", origin)
	r.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "s"})
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != c.status {
		t.Fatalf("응답 %d, 기대 %d: %s", w.Code, c.status, w.Body)
	}
	for _, v := range c.lacks {
		if strings.Contains(w.Body.String(), v) {
			t.Errorf("응답에 %s 가 있다: %s", v, w.Body)
		}
	}
	for _, v := range c.has {
		if !strings.Contains(w.Body.String(), v) {
			t.Errorf("응답에 %s 가 없다: %s", v, w.Body)
		}
	}
	if all := w.Body.String() + logs.String() + strings.Join(f.audits, ";"); strings.Contains(all, "SECRETVALUE") || strings.Contains(logs.String()+strings.Join(f.audits, ";"), "admin") {
		t.Errorf("값이나 오류의 내용이 나왔다: %s | %s | %v", w.Body, logs.String(), f.audits)
	}
	if c.status != 200 && strings.Contains(w.Body.String(), "admin") {
		t.Errorf("실패했는데 값을 줬다: %s", w.Body)
	}
	if (asked != "") != c.asked || c.asked && !strings.HasPrefix(asked, "system:serviceaccount:kubescope-users:u-"+user1+" shop") {
		t.Errorf("API 서버 요청: %q", asked)
	}
	if w.Code == 200 && w.Header().Get("Cache-Control") != "no-store" {
		t.Error("응답을 저장할 수 있다")
	}
	if c.audit == "-" {
		if len(f.audits) != 0 {
			t.Errorf("감사 기록: %v", f.audits)
		}
	} else if len(f.audits) != 1 || !strings.HasSuffix(f.audits[0], "|"+c.audit) {
		t.Errorf("감사 기록: %v, 기대 %q", f.audits, c.audit)
	}
}
