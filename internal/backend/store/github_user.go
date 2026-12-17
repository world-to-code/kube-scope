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

// GitHubUserStateTTL 은 GitHub 계정 연결을 시작하고 돌아올 때까지의 시간이다.
const GitHubUserStateTTL = 10 * time.Minute

// GitHubUser 는 KubeScope 사용자 한 사람이 앱 하나로 이은 GitHub 계정이다. 토큰은 잠근 값이다 (secretbox).
type GitHubUser struct {
	UserID         string
	AppID          int64
	Login          string
	Access         []byte
	AccessExpires  *time.Time
	Refresh        []byte
	RefreshExpires *time.Time
	CreatedAt      time.Time
	UpdatedAt      time.Time
}

// SetGitHubClient 는 앱의 client id 와 잠근 client secret 을 둔다 (사용자 연결을 켠다).
func (s *Store) SetGitHubClient(ctx context.Context, who Actor, appID int64, clientID string, secret []byte) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var slug string
		err := tx.QueryRow(ctx, `update github_app set client_id = $2, client_secret = $3 where app_id = $1 returning slug`, appID, clean(clientID), secret).Scan(&slug)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("GitHub App client 저장: %w", err)
		}
		return audit(ctx, tx, who, change{action: "github.client", target: slug, detail: map[string]any{"appId": appID}}, "allowed")
	})
}

// NewGitHubUserState 는 GitHub 계정 연결을 시작하는 일회용 값을 만든다. 그 사람의 이전 값과 오래된 값은 지운다.
func (s *Store) NewGitHubUserState(ctx context.Context, who Actor, appID int64, returnTo string) (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	state := base64.RawURLEncoding.EncodeToString(raw)
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `delete from github_user_state where user_id = $1 or created_at < now() - $2::interval`, who.ID, GitHubUserStateTTL.String()); err != nil {
			return fmt.Errorf("GitHub 사용자 state 정리: %w", err)
		}
		if _, err := tx.Exec(ctx, `insert into github_user_state (state_hash, user_id, app_id, return_to) values ($1, $2, $3, $4)`, keyHash(state), who.ID, appID, returnTo); err != nil {
			return fmt.Errorf("GitHub 사용자 state 저장: %w", err)
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	return state, nil
}

// ClaimGitHubUserState 는 일회용 값을 쓰고 앱과 돌아갈 곳을 준다. 시작한 사람의 것이 아니거나 이미 썼거나 오래됐으면 ErrNotFound.
func (s *Store) ClaimGitHubUserState(ctx context.Context, who Actor, state string) (int64, string, error) {
	var appID int64
	var returnTo string
	err := s.pool.QueryRow(ctx, `delete from github_user_state where state_hash = $1 and user_id = $2 and created_at >= now() - $3::interval returning app_id, return_to`,
		keyHash(state), who.ID, GitHubUserStateTTL.String()).Scan(&appID, &returnTo)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, "", ErrNotFound
	}
	if err != nil {
		return 0, "", fmt.Errorf("GitHub 사용자 state 확인: %w", err)
	}
	return appID, returnTo, nil
}

// SaveGitHubUser 는 이은 계정을 둔다 (같은 앱으로 다시 이으면 바꾼다).
func (s *Store) SaveGitHubUser(ctx context.Context, who Actor, u GitHubUser) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			insert into github_user (user_id, app_id, login, access_token, access_expires, refresh_token, refresh_expires)
			values ($1, $2, $3, $4, $5, $6, $7)
			on conflict (user_id, app_id) do update set login = excluded.login, access_token = excluded.access_token, access_expires = excluded.access_expires,
			  refresh_token = excluded.refresh_token, refresh_expires = excluded.refresh_expires, updated_at = now()`,
			who.ID, u.AppID, clean(u.Login), u.Access, u.AccessExpires, u.Refresh, u.RefreshExpires)
		if err != nil {
			return fmt.Errorf("GitHub 사용자 저장: %w", err)
		}
		return audit(ctx, tx, who, change{action: "github.user.link", target: u.Login, detail: map[string]any{"appId": u.AppID}}, "allowed")
	})
}

// GitHubUsers 는 한 사람이 이은 계정들이다.
func (s *Store) GitHubUsers(ctx context.Context, userID string) ([]GitHubUser, error) {
	rows, err := s.pool.Query(ctx, `select user_id, app_id, login, access_token, access_expires, refresh_token, refresh_expires, created_at, updated_at
		from github_user where user_id = $1 order by created_at`, userID)
	if err != nil {
		return nil, fmt.Errorf("GitHub 사용자 읽기: %w", err)
	}
	defer rows.Close()
	out := []GitHubUser{}
	for rows.Next() {
		var u GitHubUser
		if err := rows.Scan(&u.UserID, &u.AppID, &u.Login, &u.Access, &u.AccessExpires, &u.Refresh, &u.RefreshExpires, &u.CreatedAt, &u.UpdatedAt); err != nil {
			return nil, fmt.Errorf("GitHub 사용자 읽기: %w", err)
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// UpdateGitHubUserTokens 는 갱신한 토큰을 둔다 (감사 기록 없음: 사람이 한 일이 아니다).
func (s *Store) UpdateGitHubUserTokens(ctx context.Context, u GitHubUser) error {
	_, err := s.pool.Exec(ctx, `update github_user set access_token = $3, access_expires = $4, refresh_token = $5, refresh_expires = $6, updated_at = now()
		where user_id = $1 and app_id = $2`, u.UserID, u.AppID, u.Access, u.AccessExpires, u.Refresh, u.RefreshExpires)
	if err != nil {
		return fmt.Errorf("GitHub 사용자 토큰 갱신: %w", err)
	}
	return nil
}

// DeleteGitHubUser 는 이은 계정을 끊고, 지운 것을 돌려준다 (GitHub 에서도 허락을 거두려고).
func (s *Store) DeleteGitHubUser(ctx context.Context, who Actor, appID int64) (GitHubUser, error) {
	var u GitHubUser
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `delete from github_user where user_id = $1 and app_id = $2 returning user_id, app_id, login, access_token, refresh_token`,
			who.ID, appID).Scan(&u.UserID, &u.AppID, &u.Login, &u.Access, &u.Refresh)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("GitHub 사용자 끊기: %w", err)
		}
		return audit(ctx, tx, who, change{action: "github.user.unlink", target: u.Login, detail: map[string]any{"appId": appID}}, "allowed")
	})
	return u, err
}
