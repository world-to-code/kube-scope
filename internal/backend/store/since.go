package store

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// ProblemStatuses 는 문제로 세는 상태다.
var ProblemStatuses = []string{"error", "degraded", "pending"}

// ProblemSince 는 at 시각까지 끊기지 않고 이어진 문제가 시작된 시각을 돌려준다: 마지막으로 문제가 아니던 관측 다음의 첫 관측.
// 내용만 바뀐 관측(재시작 횟수 등)이 시작 시각을 옮기지 않는다. 지난 일이므로 이력을 볼 수 있는 리소스만 나온다.
func (s *Store) ProblemSince(ctx context.Context, cluster string, uids []string, at time.Time) (map[string]time.Time, error) {
	out := make(map[string]time.Time, len(uids))
	if len(uids) == 0 {
		return out, nil
	}
	args := []any{cluster, uids, at, ProblemStatuses}
	scope := scopeKinds(ctx, History, &args)
	rows, err := s.pool.Query(ctx, `
with fine as (
  select distinct on (uid) uid, observed_at as fine_at, seq as fine_seq from resource_observation
   where cluster_id = $1 and uid = any($2) and observed_at <= $3 and derived_status <> all($4)
   order by uid, observed_at desc, seq desc)
select uid, min(observed_at) from resource_observation left join fine using (uid)
 where cluster_id = $1 and uid = any($2) and observed_at <= $3
   and (fine_at is null or (observed_at, seq) > (fine_at, fine_seq))`+scope+`
 group by uid`, args...)
	if err != nil {
		return nil, fmt.Errorf("문제 시작 시각 조회: %w", err)
	}
	var uid string
	var since time.Time
	if _, err := pgx.ForEachRow(rows, []any{&uid, &since}, func() error {
		out[uid] = since.UTC()
		return nil
	}); err != nil {
		return nil, fmt.Errorf("문제 시작 시각 조회: %w", err)
	}
	return out, nil
}
