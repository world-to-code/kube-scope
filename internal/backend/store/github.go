package store

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// GitHubStateTTL 은 앱 만들기를 시작하고 GitHub 에서 돌아올 때까지의 시간이다 (GitHub 의 코드도 1시간이다).
const GitHubStateTTL = time.Hour

// GitHubApp 은 연결한 GitHub App 이다. PrivateKey 는 잠근 값이다 (secretbox).
type GitHubApp struct {
	AppID      int64
	Slug       string
	Name       string
	Owner      string
	HTMLURL    string
	PrivateKey []byte
	// ClientID 와 잠근 ClientSecret 은 사용자 연결(사람마다 GitHub 계정)에 쓴다. 비어 있으면 사용자 연결을 쓸 수 없다.
	ClientID     string
	ClientSecret []byte
	CreatedAt    time.Time
	CreatedBy    string
}

// GitHubApps 는 연결한 앱들이다 (먼저 연결한 것부터).
func (s *Store) GitHubApps(ctx context.Context) ([]GitHubApp, error) {
	rows, err := s.pool.Query(ctx, `select app_id, slug, name, owner, html_url, private_key, client_id, client_secret, created_at, created_by from github_app order by created_at, app_id`)
	if err != nil {
		return nil, fmt.Errorf("GitHub App 읽기: %w", err)
	}
	defer rows.Close()
	out := []GitHubApp{}
	for rows.Next() {
		var a GitHubApp
		if err := rows.Scan(&a.AppID, &a.Slug, &a.Name, &a.Owner, &a.HTMLURL, &a.PrivateKey, &a.ClientID, &a.ClientSecret, &a.CreatedAt, &a.CreatedBy); err != nil {
			return nil, fmt.Errorf("GitHub App 읽기: %w", err)
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// NewGitHubState 는 앱 만들기를 시작하는 사람의 일회용 값을 만든다. 그 사람의 이전 값과 오래된 값은 지운다.
func (s *Store) NewGitHubState(ctx context.Context, who Actor, org string) (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	state := base64.RawURLEncoding.EncodeToString(raw)
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `delete from github_state where user_id = $1 or created_at < now() - $2::interval`, who.ID, GitHubStateTTL.String()); err != nil {
			return fmt.Errorf("GitHub state 정리: %w", err)
		}
		if _, err := tx.Exec(ctx, `insert into github_state (state_hash, user_id, org) values ($1, $2, $3)`, keyHash(state), who.ID, clean(org)); err != nil {
			return fmt.Errorf("GitHub state 저장: %w", err)
		}
		return audit(ctx, tx, who, change{action: "github.connect.start", target: clean(org)}, "allowed")
	})
	if err != nil {
		return "", err
	}
	return state, nil
}

// ClaimGitHubState 는 일회용 값을 쓰고, 시작할 때 적은 조직을 돌려준다 (본인 계정이면 빈 문자열).
// 시작한 사람의 것이 아니거나 이미 썼거나 오래됐으면 ErrNotFound.
func (s *Store) ClaimGitHubState(ctx context.Context, who Actor, state string) (string, error) {
	var org string
	err := s.pool.QueryRow(ctx, `delete from github_state where state_hash = $1 and user_id = $2 and created_at >= now() - $3::interval returning org`,
		keyHash(state), who.ID, GitHubStateTTL.String()).Scan(&org)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("GitHub state 확인: %w", err)
	}
	return org, nil
}

// SaveGitHubApp 은 연결한 앱을 둔다. 같은 앱이 이미 있으면 바꾼다 (키를 다시 받은 경우).
func (s *Store) SaveGitHubApp(ctx context.Context, who Actor, a GitHubApp) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			insert into github_app (app_id, slug, name, owner, html_url, private_key, client_id, client_secret, created_by)
			values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			on conflict (app_id) do update set slug = excluded.slug, name = excluded.name, owner = excluded.owner,
			  html_url = excluded.html_url, private_key = excluded.private_key, created_by = excluded.created_by, created_at = now(),
			  client_id = case when excluded.client_id <> '' then excluded.client_id else github_app.client_id end,
			  client_secret = coalesce(excluded.client_secret, github_app.client_secret)`,
			a.AppID, clean(a.Slug), clean(a.Name), clean(a.Owner), a.HTMLURL, a.PrivateKey, clean(a.ClientID), a.ClientSecret, clean(who.Name))
		if err != nil {
			return fmt.Errorf("GitHub App 저장: %w", err)
		}
		return audit(ctx, tx, who, change{action: "github.connect", target: a.Slug, detail: map[string]any{"appId": a.AppID, "owner": a.Owner}}, "allowed")
	})
}

// DeleteGitHubApp 은 앱 하나의 연결을 끊는다: 개인 키를 지운다. GitHub 에 있는 앱 자체는 그대로다.
func (s *Store) DeleteGitHubApp(ctx context.Context, who Actor, appID int64) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var slug string
		err := tx.QueryRow(ctx, `delete from github_app where app_id = $1 returning slug`, appID).Scan(&slug)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("GitHub App 지우기: %w", err)
		}
		return audit(ctx, tx, who, change{action: "github.disconnect", target: slug, detail: map[string]any{"appId": appID}}, "allowed")
	})
}
