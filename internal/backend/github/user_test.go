package github

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestUserTokenFlow(t *testing.T) {
	key, pemKey := testKey(t)
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	var revoked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "POST /login/oauth/access_token":
			if r.Header.Get("Accept") != "application/json" {
				t.Errorf("Accept: %s", r.Header.Get("Accept"))
			}
			_ = r.ParseForm()
			if r.Form.Get("client_id") != "Iv23liABCDEF" || r.Form.Get("client_secret") != "shh" {
				w.Write([]byte(`{"error":"incorrect_client_credentials"}`)) //nolint:errcheck
				return
			}
			switch {
			case r.Form.Get("code") == "good" && r.Form.Get("redirect_uri") == "https://scope.example/cb":
				w.Write([]byte(`{"access_token":"ghu_1","expires_in":28800,"refresh_token":"ghr_1","refresh_token_expires_in":15897600,"token_type":"bearer"}`)) //nolint:errcheck
			case r.Form.Get("code") == "noexpiry":
				w.Write([]byte(`{"access_token":"ghu_forever","token_type":"bearer"}`)) //nolint:errcheck
			case r.Form.Get("grant_type") == "refresh_token" && r.Form.Get("refresh_token") == "ghr_1":
				w.Write([]byte(`{"access_token":"ghu_2","expires_in":28800,"refresh_token":"ghr_2","refresh_token_expires_in":15897600}`)) //nolint:errcheck
			default: // GitHub 는 실패도 200 으로 준다
				w.Write([]byte(`{"error":"bad_verification_code","error_description":"The code passed is incorrect or expired."}`)) //nolint:errcheck
			}
		case "GET /user":
			if r.Header.Get("Authorization") != "Bearer ghu_1" {
				http.Error(w, `{"message":"Bad credentials"}`, http.StatusUnauthorized)
				return
			}
			w.Write([]byte(`{"login":"octo"}`)) //nolint:errcheck
		case "GET /app":
			verify(t, key, r, "77")
			w.Write([]byte(`{"slug":"x","client_id":"Iv23liABCDEF"}`)) //nolint:errcheck
		case "DELETE /applications/Iv23liABCDEF/grant":
			id, secret, _ := r.BasicAuth()
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if id != "Iv23liABCDEF" || secret != "shh" {
				http.Error(w, "", http.StatusUnauthorized)
				return
			}
			revoked = append(revoked, body["access_token"])
			if body["access_token"] == "gone" {
				http.Error(w, "", http.StatusNotFound)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		default:
			http.Error(w, `{"message":"Not Found"}`, http.StatusNotFound)
		}
	}))
	defer srv.Close()
	c := New(srv.URL, srv.URL)
	c.Now = func() time.Time { return now }
	ctx := context.Background()

	u, _ := url.Parse(c.UserAuthorizeURL("Iv23liABCDEF", "st", "https://scope.example/cb"))
	if u.Path != "/login/oauth/authorize" || u.Query().Get("client_id") != "Iv23liABCDEF" || u.Query().Get("state") != "st" || u.Query().Get("redirect_uri") != "https://scope.example/cb" {
		t.Errorf("authorize: %s", u)
	}

	tok, err := c.ExchangeUserCode(ctx, "Iv23liABCDEF", "shh", "good", "https://scope.example/cb")
	if err != nil || tok.Access != "ghu_1" || tok.Refresh != "ghr_1" || !tok.AccessExpires.Equal(now.Add(8*time.Hour)) || tok.RefreshExpires == nil {
		t.Fatalf("교환: %+v %v", tok, err)
	}
	if tok, err := c.ExchangeUserCode(ctx, "Iv23liABCDEF", "shh", "noexpiry", "x"); err != nil || tok.AccessExpires != nil || tok.Refresh != "" {
		t.Errorf("만료 없는 앱: %+v %v", tok, err)
	}
	for _, code := range []string{"expired", "../x", ""} {
		if _, err := c.ExchangeUserCode(ctx, "Iv23liABCDEF", "shh", code, "https://scope.example/cb"); !errors.Is(err, ErrRefused) {
			t.Errorf("%q: %v", code, err)
		} else if strings.Contains(err.Error(), "incorrect or expired") {
			t.Errorf("GitHub 의 설명을 그대로 옮긴다: %v", err)
		}
	}
	if _, err := c.ExchangeUserCode(ctx, "Iv23liABCDEF", "wrong", "good", "https://scope.example/cb"); !errors.Is(err, ErrRefused) {
		t.Errorf("틀린 secret: %v", err)
	}

	next, err := c.RefreshUserToken(ctx, "Iv23liABCDEF", "shh", "ghr_1")
	if err != nil || next.Access != "ghu_2" || next.Refresh != "ghr_2" {
		t.Fatalf("갱신: %+v %v", next, err)
	}
	if _, err := c.RefreshUserToken(ctx, "Iv23liABCDEF", "shh", "used"); !errors.Is(err, ErrRefused) {
		t.Errorf("쓴 갱신 토큰: %v", err)
	}

	if login, err := c.UserLogin(ctx, "ghu_1"); err != nil || login != "octo" {
		t.Errorf("login: %s %v", login, err)
	}
	if _, err := c.UserLogin(ctx, "bad"); err == nil {
		t.Error("틀린 토큰으로 이름을 읽었다")
	}
	if id, err := c.AppClientID(ctx, 77, pemKey); err != nil || id != "Iv23liABCDEF" {
		t.Errorf("client id: %s %v", id, err)
	}

	if err := c.RevokeUserGrant(ctx, "Iv23liABCDEF", "shh", "ghu_2"); err != nil {
		t.Errorf("거두기: %v", err)
	}
	if err := c.RevokeUserGrant(ctx, "Iv23liABCDEF", "shh", "gone"); err != nil {
		t.Errorf("이미 없는 허락: %v", err)
	}
	if err := c.RevokeUserGrant(ctx, "Iv23liABCDEF", "nope", "ghu_2"); !errors.Is(err, ErrRefused) {
		t.Errorf("틀린 secret 으로 거두기: %v", err)
	}
	if strings.Join(revoked, ",") != "ghu_2,gone" {
		t.Errorf("거둔 것: %v", revoked)
	}
}
