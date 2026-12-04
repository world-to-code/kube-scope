package store

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// MaxSubtreeRows 는 Subtree 가 돌려주는 관측의 최대 수다. 넘으면 앞쪽(오래된 것)을 덜어 낸다.
const MaxSubtreeRows = 4000

// Subtree 는 root 와 root 가 (몇 단계를 거쳐서든) 만든 리소스의 (from, to] 관측을, 리소스마다 from 직전의 마지막 관측과 함께
// 리소스별 시각 순으로 돌려준다. 이력을 볼 수 있는 리소스만. 장애의 근거(재시작, 한도, 바뀐 설정)를 찾는 데 쓴다.
func (s *Store) Subtree(ctx context.Context, cluster, root string, from, to time.Time) ([]ResourceRow, bool, error) {
	args := []any{cluster, root, from, to}
	scope := scopeKinds(ctx, History, &args)
	rows, err := s.pool.Query(ctx, `
with recursive made as (
  select $2::text as u
  union
  select o.uid from made join resource_owner o on o.cluster_id = $1 and o.owner_uid = made.u),
w as (
  select * from resource_observation where cluster_id = $1 and uid in (select u from made) and observed_at > $3 and observed_at <= $4`+scope+`
  order by observed_at desc, seq desc limit `+fmt.Sprint(MaxSubtreeRows+1)+`),
p as (
  select distinct on (uid) * from resource_observation
   where cluster_id = $1 and uid in (select u from made) and observed_at <= $3`+scope+`
   order by uid, observed_at desc, seq desc),
l as (select * from p union all select * from w),
f as (select uid, min(observed_at) as first_seen from resource_observation where cluster_id = $1 and uid in (select uid from l) group by uid)
select `+stateColumns+` from l join f using (uid) order by l.uid, l.observed_at, l.seq`, args...)
	if err != nil {
		return nil, false, fmt.Errorf("하위 리소스 관측 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (ResourceRow, error) {
		r, err := scanResource(row)
		hideKeys(ctx, &r)
		r.ObservedAt = r.ObservedAt.UTC()
		return r, err
	})
	if err != nil {
		return nil, false, fmt.Errorf("하위 리소스 관측 조회: %w", err)
	}
	return out, len(out) > MaxSubtreeRows, nil
}
