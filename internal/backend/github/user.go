package github

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// UserToken 은 앱의 사용자 인증으로 받은 토큰이다 (user-to-server). 만료가 켜진 앱이면 8시간, 갱신 토큰은 6개월이다.
// 만료를 끈 앱이면 만료 시각이 없다.
type UserToken struct {
	Access         string
	AccessExpires  *time.Time
	Refresh        string
	RefreshExpires *time.Time
}

// UserAuthorizeURL 은 사람이 앱의 사용자 인증을 허락하러 갈 GitHub 주소다.
func (c *Client) UserAuthorizeURL(clientID, state, redirect string) string {
	q := url.Values{"client_id": {clientID}, "state": {state}, "redirect_uri": {redirect}, "allow_signup": {"false"}}
	return c.Web + "/login/oauth/authorize?" + q.Encode()
}

// ExchangeUserCode 는 돌아온 code 를 사용자 토큰으로 바꾼다.
func (c *Client) ExchangeUserCode(ctx context.Context, clientID, secret, code, redirect string) (UserToken, error) {
	if !codeShape.MatchString(code) {
		return UserToken{}, fmt.Errorf("%w: 코드의 모양이 올바르지 않다", ErrRefused)
	}
	return c.userToken(ctx, url.Values{"client_id": {clientID}, "client_secret": {secret}, "code": {code}, "redirect_uri": {redirect}})
}

// RefreshUserToken 은 갱신 토큰으로 새 사용자 토큰을 받는다. 갱신 토큰도 새로 나온다.
func (c *Client) RefreshUserToken(ctx context.Context, clientID, secret, refresh string) (UserToken, error) {
	return c.userToken(ctx, url.Values{"client_id": {clientID}, "client_secret": {secret}, "grant_type": {"refresh_token"}, "refresh_token": {refresh}})
}

func (c *Client) userToken(ctx context.Context, form url.Values) (UserToken, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.Web+"/login/oauth/access_token", strings.NewReader(form.Encode()))
	if err != nil {
		return UserToken{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "kubescope")
	res, err := c.HTTP.Do(req)
	if err != nil {
		return UserToken{}, fmt.Errorf("GitHub 에 닿지 못했다: %w", err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	if err != nil {
		return UserToken{}, fmt.Errorf("GitHub 응답 읽기: %w", err)
	}
	if res.StatusCode >= 500 {
		return UserToken{}, fmt.Errorf("GitHub 장애: HTTP %d", res.StatusCode)
	}
	// 실패도 200 으로 오고 error 가 붙는다 (bad_verification_code, bad_refresh_token 등). 값은 로그에 남기지 않는다.
	var out struct {
		Access         string `json:"access_token"`
		ExpiresIn      int64  `json:"expires_in"`
		Refresh        string `json:"refresh_token"`
		RefreshExpires int64  `json:"refresh_token_expires_in"`
		Error          string `json:"error"`
	}
	if err := json.Unmarshal(raw, &out); err != nil || res.StatusCode/100 != 2 {
		return UserToken{}, fmt.Errorf("%w: 토큰 응답 (HTTP %d)", ErrRefused, res.StatusCode)
	}
	if out.Error != "" || out.Access == "" {
		return UserToken{}, fmt.Errorf("%w: 토큰을 주지 않았다 (%s)", ErrRefused, clip(out.Error, 60))
	}
	t := UserToken{Access: out.Access, Refresh: out.Refresh}
	now := c.Now()
	if out.ExpiresIn > 0 {
		at := now.Add(time.Duration(out.ExpiresIn) * time.Second)
		t.AccessExpires = &at
	}
	if out.Refresh != "" && out.RefreshExpires > 0 {
		at := now.Add(time.Duration(out.RefreshExpires) * time.Second)
		t.RefreshExpires = &at
	}
	return t, nil
}

// UserLogin 은 사용자 토큰의 GitHub 계정 이름이다.
func (c *Client) UserLogin(ctx context.Context, token string) (string, error) {
	var u struct {
		Login string `json:"login"`
	}
	if err := c.do(ctx, http.MethodGet, "/user", token, nil, &u); err != nil {
		return "", err
	}
	if u.Login == "" {
		return "", fmt.Errorf("%w: 계정 이름이 없다", ErrRefused)
	}
	return u.Login, nil
}

// AppClientID 는 앱의 client id 다 (앱 JWT 로 GET /app).
func (c *Client) AppClientID(ctx context.Context, appID int64, pemKey string) (string, error) {
	jwt, err := c.appJWT(appID, pemKey)
	if err != nil {
		return "", err
	}
	var app struct {
		ClientID string `json:"client_id"`
	}
	if err := c.do(ctx, http.MethodGet, "/app", jwt, nil, &app); err != nil {
		return "", err
	}
	if !clientIDShape.MatchString(app.ClientID) {
		return "", fmt.Errorf("%w: client id 가 없다", ErrRefused)
	}
	return app.ClientID, nil
}

// RevokeUserGrant 는 사람이 앱에 준 허락을 거둔다 (그 사람의 모든 사용자 토큰이 무효가 된다). 이미 없으면 nil.
func (c *Client) RevokeUserGrant(ctx context.Context, clientID, secret, token string) error {
	body, _ := json.Marshal(map[string]string{"access_token": token})
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, c.API+"/applications/"+url.PathEscape(clientID)+"/grant", strings.NewReader(string(body)))
	if err != nil {
		return err
	}
	req.SetBasicAuth(clientID, secret)
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	req.Header.Set("User-Agent", "kubescope")
	res, err := c.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("GitHub 에 닿지 못했다: %w", err)
	}
	defer res.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
	if res.StatusCode == http.StatusNoContent || res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusUnprocessableEntity {
		return nil
	}
	return fmt.Errorf("%w: 허락 거두기 → HTTP %d", ErrRefused, res.StatusCode)
}
