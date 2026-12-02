package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// Session 은 로그인한 사용자다. 그룹은 로그인한 때의 값이라, 바뀐 그룹은 다시 로그인해야 적용된다.
type Session struct {
	Issuer    string
	Subject   string
	Username  string
	Groups    []string
	ExpiresAt time.Time
}

// CreateSession 은 세션을 저장하고, 끝난 세션을 함께 지운다.
func (s *Store) CreateSession(ctx context.Context, idHash []byte, v Session) error {
	return s.inTx(ctx, func(tx pgx.Tx) error { return createSession(ctx, tx, idHash, v) })
}

func createSession(ctx context.Context, tx pgx.Tx, idHash []byte, v Session) error {
	groups := v.Groups
	if groups == nil {
		groups = []string{}
	}
	raw, err := json.Marshal(groups)
	if err != nil {
		return fmt.Errorf("그룹 변환: %w", err)
	}
	if _, err := tx.Exec(ctx, `delete from auth_session where expires_at <= now()`); err != nil {
		return fmt.Errorf("끝난 세션 정리: %w", err)
	}
	_, err = tx.Exec(ctx, `
insert into auth_session (id_hash, issuer, subject, username, groups, expires_at) values ($1,$2,$3,$4,$5::jsonb,$6)`,
		idHash, v.Issuer, v.Subject, v.Username, string(raw), v.ExpiresAt)
	if err != nil {
		return fmt.Errorf("세션 저장: %w", err)
	}
	return nil
}

// GetSession 은 now 에 유효한 세션을 준다. 없거나 끝났으면 ErrNotFound.
func (s *Store) GetSession(ctx context.Context, idHash []byte, now time.Time) (Session, error) {
	var v Session
	var raw []byte
	err := s.pool.QueryRow(ctx, `
select issuer, subject, username, groups, expires_at from auth_session where id_hash = $1 and expires_at > $2`, idHash, now).
		Scan(&v.Issuer, &v.Subject, &v.Username, &raw, &v.ExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Session{}, ErrNotFound
	}
	if err != nil {
		return Session{}, fmt.Errorf("세션 조회: %w", err)
	}
	if err := json.Unmarshal(raw, &v.Groups); err != nil {
		return Session{}, fmt.Errorf("세션 그룹 해석: %w", err)
	}
	return v, nil
}

// DeleteSession 은 세션을 끝낸다. 없는 세션이면 아무 일도 하지 않는다.
func (s *Store) DeleteSession(ctx context.Context, idHash []byte) error {
	if _, err := s.pool.Exec(ctx, `delete from auth_session where id_hash = $1`, idHash); err != nil {
		return fmt.Errorf("세션 삭제: %w", err)
	}
	return nil
}

// TouchSession 은 세션의 마지막 요청 때를 적는다. 1분 안에 이미 적었으면 쓰지 않는다.
func (s *Store) TouchSession(ctx context.Context, idHash []byte, now time.Time) error {
	if _, err := s.pool.Exec(ctx, `
update auth_session set seen_at = $2::timestamptz where id_hash = $1 and (seen_at is null or seen_at < $2::timestamptz - interval '1 minute')`, idHash, now); err != nil {
		return fmt.Errorf("세션 활동 기록: %w", err)
	}
	return nil
}
