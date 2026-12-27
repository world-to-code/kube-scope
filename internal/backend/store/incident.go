package store

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/incident"
)

// ProblemFilter 는 ProblemObservations 의 조건이다.
type ProblemFilter struct {
	Namespace *string
	UIDs      []string // 비면 전부
	From, To  time.Time
}

// Pod 의 컨테이너 상태 배열 (없으면 빈 배열). 준비·재시작·직전 종료 이유를 여기서 읽는다.
const containerStatuses = `(case when jsonb_typeof(status_json->'status'->'containerStatuses') = 'array'
  then status_json->'status'->'containerStatuses' else '[]'::jsonb end)`

// ProblemObservations 는 장애 판정에 쓸 관측을 리소스별 시각 순으로 돌려준다: (From, To] 안에서 상태·이유·준비·재시작 수가
// 바뀐 줄과 삭제, 그리고 리소스마다 From 직전의 마지막 관측 (그때의 상태와 재시작 수의 기준). 이력을 볼 수 있는 리소스만.
func (s *Store) ProblemObservations(ctx context.Context, cluster string, f ProblemFilter) ([]incident.Obs, error) {
	q := newQuery(`with w as (
  select uid, kind, namespace, name, observed_at, seq, derived_status, status_reason, deleted, case when kind = 'Pod' then status_json end as status_json,
         event_type = 'Created' and not snapshot as created
    from resource_observation where cluster_id = `, cluster)
	q.and("observed_at > ", f.From)
	q.and("observed_at <= ", f.To)
	q.and("kind <> all(", SecurityKinds, ")")
	if f.Namespace != nil {
		q.and("namespace = ", *f.Namespace)
	}
	if len(f.UIDs) > 0 {
		q.and("uid = any(", f.UIDs, ")")
	}
	q.sql.WriteString(scopeKinds(ctx, History, &q.args))
	// p: 리소스마다 From 직전의 마지막 관측 하나. 색인으로 한 줄씩 찾는다 (이력 전체를 정렬하지 않는다).
	// 상태 JSON 은 컨테이너 상태가 있는 Pod 만 읽는다.
	// a: 컨테이너 상태 배열은 한 번만 풀어 준비·재시작·직전 종료 이유를 함께 센다.
	q.sql.WriteString(`),
p as (
  select b.* from (select distinct uid from w) d cross join lateral (
    select uid, kind, namespace, name, observed_at, seq, derived_status, status_reason, deleted, case when kind = 'Pod' then status_json end as status_json,
           event_type = 'Created' and not snapshot as created
      from resource_observation where cluster_id = $1 and uid = d.uid`)
	q.and("observed_at <= ", f.From)
	q.sql.WriteString(` order by observed_at desc, seq desc limit 1) b),
a as (
  select u.*, j.ready, j.restarts, j.last_reasons
    from (select * from p union all select * from w) u
    cross join lateral (
      select bool_and(coalesce((c->>'ready')::boolean, false)) as ready,
             coalesce(sum((c->>'restartCount')::bigint), 0) as restarts,
             coalesce(string_agg(distinct c->'lastState'->'terminated'->>'reason', ','), '') as last_reasons
        from jsonb_array_elements(` + containerStatuses + `) c) j),
x as (
  select *, row_number() over u as rn, lag(derived_status) over u as ps, lag(status_reason) over u as pr,
         lag(ready) over u as pready, lag(restarts) over u as prest
    from a window u as (partition by uid order by observed_at, seq))
select uid, kind, namespace, name, observed_at, derived_status, status_reason, deleted, coalesce(ready, false), restarts, last_reasons, created
  from x
 where rn = 1 or deleted or derived_status is distinct from ps or status_reason is distinct from pr
    or ready is distinct from pready or restarts is distinct from prest
 order by uid, observed_at, seq`)
	rows, err := s.pool.Query(ctx, q.sql.String(), q.args...)
	if err != nil {
		return nil, fmt.Errorf("장애 관측 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (incident.Obs, error) {
		var o incident.Obs
		var last string
		if err := row.Scan(&o.UID, &o.Kind, &o.Namespace, &o.Name, &o.At, &o.Status, &o.Reason, &o.Deleted, &o.Ready, &o.Restarts, &last, &o.Created); err != nil {
			return o, err
		}
		o.At = o.At.UTC()
		if last != "" {
			o.LastReasons = strings.Split(last, ",")
		}
		return o, nil
	})
	if err != nil {
		return nil, fmt.Errorf("장애 관측 조회: %w", err)
	}
	return out, nil
}

// Creation 은 Pod 나 ReplicaSet 하나가 만들어진 때다.
type Creation struct {
	UID string
	At  time.Time
}

// Creations 는 [from, to] 에 만들어진 Pod 와 ReplicaSet 을 늦은 것부터 limit 개까지 준다 (배포가 있었는지 보는 데 쓴다).
func (s *Store) Creations(ctx context.Context, cluster string, from, to time.Time, limit int) ([]Creation, error) {
	args := []any{cluster, from, to, limit}
	scope := scopeKinds(ctx, History, &args)
	rows, err := s.pool.Query(ctx, `select uid, observed_at from resource_observation
 where cluster_id = $1 and observed_at >= $2 and observed_at <= $3 and event_type = 'Created' and not snapshot
   and kind in ('Pod', 'ReplicaSet')`+scope+`
 order by observed_at desc, seq desc limit $4`, args...)
	if err != nil {
		return nil, fmt.Errorf("생성 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Creation])
	if err != nil {
		return nil, fmt.Errorf("생성 조회: %w", err)
	}
	return out, nil
}

// WarningSum 은 리소스 하나의 경고 이벤트를 이유별로 모은 것이다.
type WarningSum struct {
	UID, Reason, Message string
	Probe                string // Unhealthy 면 실패한 검사: liveness, readiness, startup (그 밖엔 빈 문자열)
	Count                int64
	Last                 time.Time
}

// probeOf 는 Unhealthy 메시지("Liveness probe failed: …")의 검사 종류다.
const probeOf = `(case when reason = 'Unhealthy' and lower(split_part(message, ' ', 1)) in ('liveness', 'readiness', 'startup')
  then lower(split_part(message, ' ', 1)) else '' end)`

// Warnings 는 uids 의 [from, to] 경고 이벤트를 리소스·이유별로 센다 (Unhealthy 는 검사 종류별로 따로: 재시작과 트래픽 제외는 결과가 다르다). 메시지는 가장 최근 것. 배포 중의 정상적인 실패는 뺀다.
func (s *Store) Warnings(ctx context.Context, cluster string, uids []string, from, to time.Time) ([]WarningSum, error) {
	if len(uids) == 0 {
		return nil, nil
	}
	args := []any{cluster, uids, from, to}
	scope := scopeEvents(ctx, &args)
	rows, err := s.pool.Query(ctx, `
select uid, reason, `+probeOf+`, (array_agg(message order by ts desc))[1], sum(count)::bigint, max(ts) from runtime_event
 where cluster_id = $1 and uid = any($2) and severity = 'WARN' and coalesce(last_ts, ts) >= $3 and coalesce(first_ts, ts) <= $4
   and `+eventExpected+` = ''`+scope+`
 group by uid, reason, 3`, args...)
	if err != nil {
		return nil, fmt.Errorf("경고 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (WarningSum, error) {
		var w WarningSum
		err := row.Scan(&w.UID, &w.Reason, &w.Probe, &w.Message, &w.Count, &w.Last)
		w.Last = w.Last.UTC()
		return w, err
	})
	if err != nil {
		return nil, fmt.Errorf("경고 조회: %w", err)
	}
	return out, nil
}
