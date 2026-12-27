// Package github 는 GitHub App 으로 GitHub 에 붙는다: 앱 만들기(매니페스트 흐름), 앱으로 인증, 설치 목록.
//
// 사람의 토큰을 받지 않는다. 운영자가 화면에서 앱을 만들어 저장소에 설치하면, KubeScope 는 그 앱의 개인 키로
// 설치마다 1시간짜리 토큰을 받아 쓴다. 앱의 권한은 읽기뿐이다 (Contents, Pull requests, Metadata).
package github

import (
	"bytes"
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
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Permissions 는 앱이 요청하는 권한이다. 커밋, PR, 이슈를 읽어 배포와 잇는 데 필요한 만큼과, 사람이 자기 계정으로 PR 에 리뷰·댓글을 다는 데 필요한 PR 쓰기.
// 앱 설치 토큰으로는 읽기만 한다. 쓰기는 사람의 사용자 토큰으로만 한다 (그 사람의 저장소 권한을 넘지 않는다).
var Permissions = map[string]string{"contents": "read", "pull_requests": "write", "issues": "read", "metadata": "read", "checks": "read"}

var (
	// ErrRefused 는 GitHub 가 요청을 받지 않았다는 뜻이다 (코드 만료, 앱 삭제, 키 폐기 등).
	ErrRefused = errors.New("GitHub 가 요청을 받지 않았다")
	codeShape  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,200}$`)
	// clientIDShape 은 앱의 client id 모양이다 (Iv1.xxxx, Iv23li… 등)
	clientIDShape = regexp.MustCompile(`^[A-Za-z0-9.]{8,64}$`)
	orgShape      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,38}$`)
	nameShape     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 ._-]{0,33}$`)
)

// Client 는 GitHub 한 곳(github.com 또는 GitHub Enterprise)이다.
type Client struct {
	Web  string // https://github.com
	API  string // https://api.github.com
	HTTP *http.Client
	Now  func() time.Time
}

// New 는 주소를 정리해 Client 를 만든다. 빈 값은 github.com 이다.
func New(web, api string) *Client {
	if web == "" {
		web = "https://github.com"
	}
	if api == "" {
		api = "https://api.github.com"
	}
	return &Client{Web: strings.TrimRight(web, "/"), API: strings.TrimRight(api, "/"), HTTP: &http.Client{Timeout: 15 * time.Second}, Now: time.Now}
}

// Enough 는 설치가 받은 권한 수준(have)이 요구(want)를 채우는가 (write 는 read 를 품는다).
func Enough(have, want string) bool {
	return have == want || (have == "write" && want == "read") || have == "admin"
}

// UserCallbackPath 는 GitHub 계정 연결이 돌아올 경로다. 앱 설정의 Callback URL 에 PUBLIC_URL 을 붙여 넣는다.
const UserCallbackPath = "/api/v1/access/me/github/callback"

// Manifest 는 만들 앱의 모양이다. 웹훅은 끄고(주소는 형식상 필요하다), 만든 계정 밖에서는 설치할 수 없다.
func Manifest(name, publicURL, callback string) map[string]any {
	return map[string]any{
		"name": name, "url": publicURL, "redirect_url": callback, "public": false,
		// 사람이 자기 GitHub 계정을 이을 때 돌아올 곳 (사용자 인증). 토큰은 8시간마다 갱신한다.
		"callback_urls": []string{publicURL + UserCallbackPath}, "request_oauth_on_install": false,
		"hook_attributes":     map[string]any{"url": publicURL, "active": false},
		"default_permissions": Permissions, "default_events": []string{},
	}
}

// ValidName 은 앱 이름으로 쓸 수 있는가. ValidOrg 는 조직 이름의 모양인가.
func ValidName(s string) bool { return nameShape.MatchString(s) }
func ValidOrg(s string) bool  { return orgShape.MatchString(s) }

// NewAppURL 은 매니페스트를 POST 할 GitHub 주소다. org 가 비면 본인 계정의 앱이 된다.
func (c *Client) NewAppURL(org, state string) string {
	base := c.Web + "/settings/apps/new"
	if org != "" {
		base = c.Web + "/organizations/" + url.PathEscape(org) + "/settings/apps/new"
	}
	return base + "?state=" + url.QueryEscape(state)
}

// OrgExists 는 그 이름의 조직이 GitHub 에 있는가다. 로그인 없이 묻는다 (공개 정보).
// 사람 계정의 이름이면 false 다: 조직의 앱은 조직에만 만든다.
func (c *Client) OrgExists(ctx context.Context, org string) (bool, error) {
	if !ValidOrg(org) {
		return false, nil
	}
	var raw struct {
		Login string `json:"login"`
	}
	err := c.do(ctx, http.MethodGet, "/orgs/"+url.PathEscape(org), "", nil, &raw)
	if err != nil && strings.HasSuffix(err.Error(), "HTTP 404") {
		return false, nil
	}
	// 그 밖의 거절(로그인 없는 요청의 횟수 제한 등)은 "없다" 가 아니라 "모른다" 다
	return err == nil, err
}

// PermissionsURL 은 앱의 권한을 바꾸는 GitHub 화면이다. 소유자가 조직이면 조직의 설정 아래에 있다.
func (c *Client) PermissionsURL(owner, slug string, org bool) string {
	if org {
		return c.Web + "/organizations/" + url.PathEscape(owner) + "/settings/apps/" + url.PathEscape(slug) + "/permissions"
	}
	return c.Web + "/settings/apps/" + url.PathEscape(slug) + "/permissions"
}

// InstallURL 은 앱을 저장소에 설치하는 화면이다.
func (c *Client) InstallURL(slug string) string {
	return c.Web + "/apps/" + url.PathEscape(slug) + "/installations/new"
}

// App 은 만들어진 앱이다. PEM, WebhookSecret, ClientSecret 은 Convert 가 돌려줄 때만 채워진다.
type App struct {
	ID            int64  `json:"id"`
	Slug          string `json:"slug"`
	Name          string `json:"name"`
	HTMLURL       string `json:"html_url"`
	PEM           string `json:"pem"`
	WebhookSecret string `json:"webhook_secret"`
	ClientID      string `json:"client_id"`
	ClientSecret  string `json:"client_secret"`
	Owner         struct {
		Login string `json:"login"`
	} `json:"owner"`
}

// Convert 는 매니페스트 흐름의 일회용 코드를 앱으로 바꾼다 (1시간 안에).
func (c *Client) Convert(ctx context.Context, code string) (App, error) {
	var app App
	if !codeShape.MatchString(code) {
		return app, fmt.Errorf("%w: 코드의 모양이 올바르지 않다", ErrRefused)
	}
	if err := c.do(ctx, http.MethodPost, "/app-manifests/"+code+"/conversions", "", nil, &app); err != nil {
		return app, err
	}
	if app.ID == 0 || app.Slug == "" {
		return app, fmt.Errorf("%w: 응답에 앱 ID 가 없다", ErrRefused)
	}
	if _, err := parseKey(app.PEM); err != nil {
		return app, fmt.Errorf("%w: 응답의 개인 키를 읽을 수 없다", ErrRefused)
	}
	return app, nil
}

// Installation 은 앱이 설치된 계정 하나다.
type Installation struct {
	ID      int64  `json:"id"`
	Account string `json:"account"`
	// Selection 은 all(그 계정의 모든 저장소) 또는 selected(고른 저장소만)다.
	Selection string   `json:"selection"`
	URL       string   `json:"url"`
	Suspended bool     `json:"suspended"`
	Repos     []string `json:"repos"`
	// Permissions 는 이 설치가 실제로 받은 권한이다 (앱의 권한을 늘려도 설치한 쪽이 받아들이기 전에는 예전 그대로다).
	Permissions map[string]string `json:"permissions"`
	// Org 는 설치된 계정이 조직인가.
	Org bool      `json:"org"`
	At  time.Time `json:"-"`
}

// Installations 는 앱이 설치된 곳과 거기서 읽을 수 있는 저장소다. 저장소는 설치마다 100개까지만 센다.
func (c *Client) Installations(ctx context.Context, appID int64, pemKey string) ([]Installation, error) {
	jwt, err := c.appJWT(appID, pemKey)
	if err != nil {
		return nil, err
	}
	var raw []struct {
		ID          int64             `json:"id"`
		HTMLURL     string            `json:"html_url"`
		Selection   string            `json:"repository_selection"`
		SuspendedAt any               `json:"suspended_at"`
		Permissions map[string]string `json:"permissions"`
		Account     struct {
			Login string `json:"login"`
			Type  string `json:"type"`
		} `json:"account"`
	}
	if err := c.do(ctx, http.MethodGet, "/app/installations?per_page=100", jwt, nil, &raw); err != nil {
		return nil, err
	}
	// 설치마다 토큰을 받고 저장소를 묻는다. 서로 기다릴 까닭이 없으므로 함께 묻는다.
	out := make([]Installation, len(raw))
	errs := make([]error, len(raw))
	slots := make(chan struct{}, 6)
	var wg sync.WaitGroup
	for i, in := range raw {
		item := Installation{ID: in.ID, Account: in.Account.Login, Selection: in.Selection, URL: in.HTMLURL, Suspended: in.SuspendedAt != nil, Repos: []string{}, Permissions: in.Permissions, Org: in.Account.Type == "Organization"}
		if item.Permissions == nil {
			item.Permissions = map[string]string{}
		}
		out[i] = item
		if item.Suspended {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			slots <- struct{}{}
			defer func() { <-slots }()
			out[i].Repos, errs[i] = c.installedRepos(ctx, appID, pemKey, item.ID)
		}()
	}
	wg.Wait()
	if err := errors.Join(errs...); err != nil {
		return nil, err
	}
	return out, nil
}

// installedRepos 는 설치 하나가 읽을 수 있는 저장소다.
func (c *Client) installedRepos(ctx context.Context, appID int64, pemKey string, installation int64) ([]string, error) {
	token, err := c.InstallationToken(ctx, appID, pemKey, installation)
	if err != nil {
		return nil, err
	}
	var repos struct {
		Repositories []struct {
			FullName string `json:"full_name"`
		} `json:"repositories"`
	}
	if err := c.do(ctx, http.MethodGet, "/installation/repositories?per_page=100", token, nil, &repos); err != nil {
		return nil, err
	}
	out := make([]string, 0, len(repos.Repositories))
	for _, r := range repos.Repositories {
		out = append(out, r.FullName)
	}
	return out, nil
}

// InstallationToken 은 설치 하나의 1시간짜리 토큰이다. 앱의 권한(읽기)을 넘지 않는다.
func (c *Client) InstallationToken(ctx context.Context, appID int64, pemKey string, installation int64) (string, error) {
	jwt, err := c.appJWT(appID, pemKey)
	if err != nil {
		return "", err
	}
	var out struct {
		Token string `json:"token"`
	}
	if err := c.do(ctx, http.MethodPost, fmt.Sprintf("/app/installations/%d/access_tokens", installation), jwt, map[string]any{}, &out); err != nil {
		return "", err
	}
	if out.Token == "" {
		return "", fmt.Errorf("%w: 토큰이 비었다", ErrRefused)
	}
	return out.Token, nil
}

func (c *Client) do(ctx context.Context, method, path, bearer string, body, into any) error {
	var rd io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.API+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	req.Header.Set("User-Agent", "kubescope")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("GitHub 에 닿지 못했다: %w", err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return fmt.Errorf("GitHub 응답 읽기: %w", err)
	}
	if res.StatusCode >= 500 { // GitHub 쪽 장애: 거절이 아니다 (기억하지 않고 다시 묻는다)
		return fmt.Errorf("GitHub 장애: %s %s → HTTP %d", method, strings.SplitN(path, "?", 2)[0], res.StatusCode)
	}
	if res.StatusCode/100 != 2 {
		return &HTTPError{Method: method, Path: strings.SplitN(path, "?", 2)[0], Status: res.StatusCode, Message: githubMessage(raw)}
	}
	if into == nil {
		return nil
	}
	if err := json.Unmarshal(raw, into); err != nil {
		return fmt.Errorf("%w: 응답이 JSON 이 아니다", ErrRefused)
	}
	return nil
}

// HTTPError 는 GitHub 가 받지 않은 요청이다 (ErrRefused). Message 는 GitHub 가 준 까닭의 앞부분이다 (쓰기의 422 를 알리려고).
type HTTPError struct {
	Method, Path string
	Status       int
	Message      string
}

func (e *HTTPError) Error() string {
	return fmt.Sprintf("%v: %s %s → HTTP %d", ErrRefused, e.Method, e.Path, e.Status)
}

func (e *HTTPError) Unwrap() error { return ErrRefused }

// githubMessage 는 오류 응답의 message 와 errors[].message 를 짧게 잇는다.
func githubMessage(raw []byte) string {
	var body struct {
		Message string `json:"message"`
		Errors  []any  `json:"errors"`
	}
	if json.Unmarshal(raw, &body) != nil {
		return ""
	}
	parts := []string{body.Message}
	for _, e := range body.Errors {
		switch v := e.(type) {
		case string:
			parts = append(parts, v)
		case map[string]any:
			if m, ok := v["message"].(string); ok {
				parts = append(parts, m)
			}
		}
	}
	return clip(strings.Join(parts, " · "), 200)
}

func parseKey(pemKey string) (*rsa.PrivateKey, error) {
	block, _ := pem.Decode([]byte(pemKey))
	if block == nil {
		return nil, errors.New("PEM 이 아니다")
	}
	if key, err := x509.ParsePKCS1PrivateKey(block.Bytes); err == nil {
		return key, nil
	}
	any, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	key, ok := any.(*rsa.PrivateKey)
	if !ok {
		return nil, errors.New("RSA 키가 아니다")
	}
	return key, nil
}

// appJWT 는 앱 자신으로 인증하는 9분짜리 서명이다 (RS256).
func (c *Client) appJWT(appID int64, pemKey string) (string, error) {
	key, err := parseKey(pemKey)
	if err != nil {
		return "", fmt.Errorf("앱의 개인 키를 읽을 수 없다: %w", err)
	}
	now := c.Now().Unix()
	enc := func(v any) string {
		raw, _ := json.Marshal(v)
		return base64.RawURLEncoding.EncodeToString(raw)
	}
	head := enc(map[string]string{"alg": "RS256", "typ": "JWT"}) + "." + enc(map[string]any{"iat": now - 30, "exp": now + 540, "iss": fmt.Sprint(appID)})
	sum := sha256.Sum256([]byte(head))
	sig, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, sum[:])
	if err != nil {
		return "", err
	}
	return head + "." + base64.RawURLEncoding.EncodeToString(sig), nil
}
