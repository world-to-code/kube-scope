package store

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// QuarantineLabel 은 kube-chatops 가 격리한 파드에 붙이는 라벨이다. 이 라벨만 남기고 원래 라벨을 모두 떼므로
// 서비스·컨트롤러에서 빠지고, 네트워크 정책이 모든 통신을 막는다. 근거는 어노테이션에 남는다.
const QuarantineLabel = "security.kube-chatops/quarantine"

const hasQuarantine = "(status_json->'meta'->'labels') ? '" + QuarantineLabel + "'"

// QuarantineRow 는 격리된 파드 하나의 기록이다. Last 는 to 까지의 마지막 관측(라벨·어노테이션·상태)이다.
type QuarantineRow struct {
	Pod      ResourceRow // 격리 라벨이 붙은 마지막 관측
	Last     ResourceRow // 마지막 관측 (풀렸거나 지워졌는지 본다)
	Owner    *OwnerRef   // 격리 전의 컨트롤러 (격리하면 ReplicaSet 이 놓아 준다)
	Workload *OwnerRef   // 그 컨트롤러의 컨트롤러 (Deployment 등). 없으면 nil
}

// Quarantines 는 from~to 사이에 격리 라벨이 붙어 있던 파드다. 볼 수 있는 Pod 만, 최근 것부터.
func (s *Store) Quarantines(ctx context.Context, cluster string, namespace *string, from, to time.Time, limit int) ([]QuarantineRow, error) {
	// 범위 조건은 열 이름을 그대로 쓰므로 표 하나만 읽는 안쪽 질의에 둔다.
	q := newQuery(`select uid from resource_observation where cluster_id = `, cluster)
	q.and("kind = 'Pod'")
	q.and("observed_at >= ", from)
	q.and("observed_at <= ", to)
	q.and(hasQuarantine) // 상수로 써야 부분 색인(resource_observation_quarantine)을 탄다
	if namespace != nil {
		q.and("namespace = ", *namespace)
	}
	q.sql.WriteString(scopeKinds(ctx, History, &q.args))
	inner := q.sql.String()
	q.sql.Reset()
	fmt.Fprintf(&q.sql, `
with hit as (select distinct uid from (%[1]s) h)
select p.uid, p.namespace, p.name, p.derived_status, p.status_reason, p.observed_at, p.deleted, p.status_json,
       l.derived_status, l.status_reason, l.observed_at, l.deleted, l.status_json,
       coalesce(c.owner_uid, ''), coalesce(c.owner_kind, ''), coalesce(c.owner_name, ''),
       coalesce(w.owner_uid, ''), coalesce(w.owner_kind, ''), coalesce(w.owner_name, '')
  from hit
  cross join lateral (select * from resource_observation o where o.cluster_id = $1 and o.uid = hit.uid and o.observed_at <= $3
                         and (o.status_json->'meta'->'labels') ? '%[2]s' order by o.observed_at desc, o.seq desc limit 1) p
  cross join lateral (select * from resource_observation o where o.cluster_id = $1 and o.uid = hit.uid and o.observed_at <= $3
                         order by o.observed_at desc, o.seq desc limit 1) l
  left join lateral (select x.owner_uid, x.owner_kind, x.owner_name
                       from resource_observation o, resource_owner_of(o.owner_refs) x
                      where o.cluster_id = $1 and o.uid = hit.uid and o.observed_at <= $3 and x.owner_uid <> ''
                      order by o.observed_at desc, o.seq desc limit 1) c on true
  left join resource_owner w on w.cluster_id = $1 and w.uid = c.owner_uid and w.owner_uid <> ''
 order by p.observed_at desc limit `, inner, QuarantineLabel)
	q.arg(limit)
	rows, err := s.pool.Query(ctx, q.sql.String(), q.args...)
	if err != nil {
		return nil, fmt.Errorf("격리 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (QuarantineRow, error) {
		var r QuarantineRow
		var ou, ok, on, wu, wk, wn string
		var ps, ls []byte
		if err := row.Scan(&r.Pod.UID, &r.Pod.Namespace, &r.Pod.Name, &r.Pod.Status, &r.Pod.Reason, &r.Pod.ObservedAt, &r.Pod.Deleted, &ps,
			&r.Last.Status, &r.Last.Reason, &r.Last.ObservedAt, &r.Last.Deleted, &ls, &ou, &ok, &on, &wu, &wk, &wn); err != nil {
			return r, err
		}
		r.Pod.Kind, r.Pod.StatusJSON = "Pod", ps
		r.Last.UID, r.Last.Kind, r.Last.Namespace, r.Last.Name, r.Last.StatusJSON = r.Pod.UID, "Pod", r.Pod.Namespace, r.Pod.Name, ls
		if ou != "" {
			r.Owner = &OwnerRef{UID: ou, Kind: ok, Name: on}
		}
		if wu != "" {
			r.Workload = &OwnerRef{UID: wu, Kind: wk, Name: wn}
		}
		return r, nil
	})
	if err != nil {
		return nil, fmt.Errorf("격리 조회: %w", err)
	}
	return out, nil
}

// Allowed 는 리소스 하나에 그 동작(예: Logs)이 허용되는지 알려 준다. 워크로드로 준 권한까지 DB 에서 판정한다.
func (s *Store) Allowed(ctx context.Context, cluster, uid string, a Action) (bool, error) {
	args := []any{cluster, uid}
	scope := scopeKinds(ctx, a, &args)
	var ok bool
	err := s.pool.QueryRow(ctx, `select exists (select 1 from resource_observation where cluster_id = $1 and uid = $2`+scope+`)`, args...).Scan(&ok)
	if err != nil {
		return false, fmt.Errorf("권한 확인: %w", err)
	}
	return ok, nil
}
