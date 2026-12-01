package store

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// BindingApplied 는 쿠버네티스에 바인딩이 있다는 뜻이다. 나머지 상태는 없는 이유다.
const (
	BindingApplied  = "applied"
	BindingDenied   = "denied"   // 정책이나 RBAC 이 막았다
	BindingMissing  = "missing"  // 네임스페이스가 없다
	BindingConflict = "conflict" // 같은 이름으로 내용이 다른 바인딩이 있다
	BindingError    = "error"
)

// 관리기가 한 번 맞추는 데 실패한 이유다. 성공이면 빈 값이다.
const (
	SyncRead   = "read"   // 클러스터를 읽지 못해 아무것도 바꾸지 않았다
	SyncDB     = "db"     // DB 를 읽거나 쓰지 못했다
	SyncRevoke = "revoke" // 거두지 못한 바인딩이 있다
)

// StaleBindings 보다 오래 확인하지 않은 상태는 쓰지 않는다. 관리기는 10초마다 확인하고, 한 번은 1분 안에 끝난다.
const StaleBindings = 2 * time.Minute

// BinderStatus 는 관리기의 상태다. 기록이 없으면 TriedAt 이 nil 이다.
type BinderStatus struct {
	TriedAt   *time.Time `json:"triedAt"`
	OKAt      *time.Time `json:"okAt"` // 마지막으로 모두 성공한 시각
	Stopped   bool       `json:"stopped"`
	Problem   string     `json:"problem"`
	Unrevoked int        `json:"unrevoked"` // SyncRevoke 일 때만 뜻이 있다
	Applied   int        `json:"applied"`
	Failed    int        `json:"failed"` // 있어야 하는데 없는 바인딩
}

// SaveSync 는 관리기가 시도한 결과를 남긴다. 시각은 DB 의 시계만 쓴다.
func (s *Store) SaveSync(ctx context.Context, problem string, unrevoked int) error {
	_, err := s.pool.Exec(ctx, `
		insert into binder_status as b (tried_at, ok_at, problem, unrevoked)
		values (now(), case when $1::text = '' then now() end, $1, $2)
		on conflict (id) do update set tried_at = excluded.tried_at, ok_at = coalesce(excluded.ok_at, b.ok_at),
			problem = excluded.problem, unrevoked = excluded.unrevoked`, problem, unrevoked)
	if err != nil {
		return fmt.Errorf("관리기 상태 저장: %w", err)
	}
	return nil
}

// BinderStatus 는 관리기의 상태다. 바인딩 수는 오래되지 않은 것만 센다.
func (s *Store) BinderStatus(ctx context.Context) (BinderStatus, error) {
	var v BinderStatus
	err := s.pool.QueryRow(ctx, `
		select tried_at, ok_at, coalesce(tried_at <= now() - $1::interval, false), coalesce(problem, ''), coalesce(unrevoked, 0), applied, failed
		from (select count(*) filter (where state = $2) as applied, count(*) filter (where state <> $2) as failed
			from cluster_binding where checked_at > now() - $1::interval) c
		left join binder_status on true`, StaleBindings, BindingApplied).
		Scan(&v.TriedAt, &v.OKAt, &v.Stopped, &v.Problem, &v.Unrevoked, &v.Applied, &v.Failed)
	if err != nil {
		return v, fmt.Errorf("관리기 상태 조회: %w", err)
	}
	return v, nil
}

// SaveBindings 는 관리기가 마지막으로 확인한 상태를 모두 바꾼다. 화면에 보여 주는 데만 쓰고, 판정에는 쓰지 않는다.
func (s *Store) SaveBindings(ctx context.Context, states map[access.Binding]string) error {
	rows := make([][]any, 0, len(states))
	now := time.Now()
	for b, state := range states {
		rows = append(rows, []any{b.User, b.Namespace, b.Role, state, now})
	}
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `delete from cluster_binding`); err != nil {
			return fmt.Errorf("바인딩 상태 지우기: %w", err)
		}
		if _, err := tx.CopyFrom(ctx, pgx.Identifier{"cluster_binding"},
			[]string{"user_id", "namespace", "role", "state", "checked_at"}, pgx.CopyFromRows(rows)); err != nil {
			return fmt.Errorf("바인딩 상태 저장: %w", err)
		}
		return nil
	})
}

// BindingStates 는 since 뒤에 확인한 상태다. 관리기가 멈췄으면 예전 상태를 지금 것처럼 주지 않는다.
func (s *Store) BindingStates(ctx context.Context, since time.Time) (map[access.Binding]string, error) {
	rows, err := s.pool.Query(ctx, `select user_id, namespace, role, state from cluster_binding where checked_at > $1`, since)
	if err != nil {
		return nil, fmt.Errorf("바인딩 상태 조회: %w", err)
	}
	out := map[access.Binding]string{}
	var b access.Binding
	var state string
	if _, err := pgx.ForEachRow(rows, []any{&b.User, &b.Namespace, &b.Role, &state}, func() error {
		out[b] = state
		return nil
	}); err != nil {
		return nil, fmt.Errorf("바인딩 상태 해석: %w", err)
	}
	return out, nil
}
