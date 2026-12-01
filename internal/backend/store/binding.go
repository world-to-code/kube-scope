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
