package github

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func testKey(t *testing.T) (*rsa.PrivateKey, string) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	return key, string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)}))
}

// verify 는 Bearer 가 그 키로 서명한 앱 JWT 인지 본다.
func verify(t *testing.T, key *rsa.PrivateKey, r *http.Request, appID string) {
	t.Helper()
	parts := strings.Split(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), ".")
	if len(parts) != 3 {
		t.Fatalf("JWT 가 아니다: %s %s", r.Method, r.URL.Path)
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	sig, _ := base64.RawURLEncoding.DecodeString(parts[2])
	if err := rsa.VerifyPKCS1v15(&key.PublicKey, crypto.SHA256, sum[:], sig); err != nil {
		t.Fatalf("서명: %v", err)
	}
	var claims struct {
		Iss      string
		Iat, Exp int64
	}
	raw, _ := base64.RawURLEncoding.DecodeString(parts[1])
	if err := json.Unmarshal(raw, &claims); err != nil || claims.Iss != appID || claims.Exp-claims.Iat > 600 {
		t.Fatalf("claims %+v %v", claims, err)
	}
}

func TestManifestIsPrivateAndWritesOnlyPulls(t *testing.T) {
	m := Manifest("KubeScope", "https://scope.example.com", "https://scope.example.com/cb")
	raw, _ := json.Marshal(m)
	want := `{"callback_urls":["https://scope.example.com/api/v1/access/me/github/callback"],"default_events":[],"default_permissions":{"checks":"read","contents":"read","issues":"read","metadata":"read","pull_requests":"write"},"hook_attributes":{"active":false,"url":"https://scope.example.com"},"name":"KubeScope","public":false,"redirect_url":"https://scope.example.com/cb","request_oauth_on_install":false,"url":"https://scope.example.com"}`
	if string(raw) != want {
		t.Errorf("\n%s\n%s", raw, want)
	}
	for _, c := range []struct {
		have, want string
		ok         bool
	}{{"write", "read", true}, {"read", "read", true}, {"read", "write", false}, {"", "read", false}, {"admin", "write", true}} {
		if Enough(c.have, c.want) != c.ok {
			t.Errorf("Enough(%q, %q)", c.have, c.want)
		}
	}
}

func TestURLs(t *testing.T) {
	c := New("", "")
	if got := c.NewAppURL("", "a b"); got != "https://github.com/settings/apps/new?state=a+b" {
		t.Error(got)
	}
	if got := c.NewAppURL("my-org", "s"); got != "https://github.com/organizations/my-org/settings/apps/new?state=s" {
		t.Error(got)
	}
	if got := New("https://ghe.example/", "https://ghe.example/api/v3/").InstallURL("kube scope"); got != "https://ghe.example/apps/kube%20scope/installations/new" {
		t.Error(got)
	}
	if !ValidOrg("my-org") || ValidOrg("a/b") || ValidOrg("") || !ValidName("KubeScope demo-1") || ValidName("<x>") || ValidName(strings.Repeat("a", 35)) {
		t.Error("이름 검사")
	}
}

func TestConvert(t *testing.T) {
	_, pemKey := testKey(t)
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.Method+" "+r.URL.Path)
		switch r.URL.Path {
		case "/app-manifests/good/conversions":
			json.NewEncoder(w).Encode(map[string]any{"id": 7, "slug": "kubescope-x", "name": "KubeScope", "html_url": "https://github.com/apps/kubescope-x", "pem": pemKey, "owner": map[string]string{"login": "me"}})
		case "/app-manifests/nokey/conversions":
			json.NewEncoder(w).Encode(map[string]any{"id": 7, "slug": "x", "pem": "nope"})
		default:
			http.Error(w, `{"message":"Not Found"}`, http.StatusNotFound)
		}
	}))
	defer srv.Close()
	c := New("", srv.URL)
	app, err := c.Convert(context.Background(), "good")
	if err != nil || app.ID != 7 || app.Slug != "kubescope-x" || app.Owner.Login != "me" {
		t.Fatalf("%+v %v", app, err)
	}
	for _, code := range []string{"expired", "nokey", "../x", "a/b", ""} {
		if _, err := c.Convert(context.Background(), code); !errors.Is(err, ErrRefused) {
			t.Errorf("%q: %v", code, err)
		}
	}
	// 모양이 틀린 코드는 GitHub 에 보내지도 않는다
	if strings.Join(seen, ",") != "POST /app-manifests/good/conversions,POST /app-manifests/expired/conversions,POST /app-manifests/nokey/conversions" {
		t.Error(seen)
	}
}

func TestInstallations(t *testing.T) {
	key, pemKey := testKey(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /app/installations":
			verify(t, key, r, "7")
			w.Write([]byte(`[{"id":11,"html_url":"https://github.com/settings/installations/11","repository_selection":"selected","suspended_at":null,"account":{"login":"me"}},
			                 {"id":12,"html_url":"u","repository_selection":"all","suspended_at":"2026-01-01T00:00:00Z","account":{"login":"old-org"}}]`))
		case "POST /app/installations/11/access_tokens":
			verify(t, key, r, "7")
			w.WriteHeader(http.StatusCreated)
			w.Write([]byte(`{"token":"ghs_one"}`))
		case "GET /installation/repositories":
			if r.Header.Get("Authorization") != "Bearer ghs_one" {
				t.Errorf("설치 토큰이 아니다: %s", r.Header.Get("Authorization"))
			}
			w.Write([]byte(`{"repositories":[{"full_name":"me/app"},{"full_name":"me/deploy"}]}`))
		default:
			t.Errorf("뜻밖의 호출: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	got, err := New("", srv.URL).Installations(context.Background(), 7, pemKey)
	if err != nil || len(got) != 2 {
		t.Fatalf("%+v %v", got, err)
	}
	if got[0].Account != "me" || got[0].Selection != "selected" || strings.Join(got[0].Repos, ",") != "me/app,me/deploy" || got[0].Suspended {
		t.Errorf("%+v", got[0])
	}
	// 멈춘 설치는 토큰을 받으러 가지 않는다
	if !got[1].Suspended || len(got[1].Repos) != 0 {
		t.Errorf("%+v", got[1])
	}
	if _, err := New("", srv.URL).Installations(context.Background(), 7, "not a key"); err == nil {
		t.Error("키가 아닌 값을 받았다")
	}
}

func TestRefusalDoesNotLeakTheBody(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, `{"message":"secret detail"}`, http.StatusUnauthorized)
	}))
	defer srv.Close()
	_, pemKey := testKey(t)
	_, err := New("", srv.URL).Installations(context.Background(), 7, pemKey)
	if !errors.Is(err, ErrRefused) || strings.Contains(err.Error(), "secret detail") || !strings.Contains(err.Error(), "401") {
		t.Errorf("%v", err)
	}
}
