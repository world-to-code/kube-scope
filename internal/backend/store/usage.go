package store

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
)

// UsageFilter 는 Pod 사용량을 고르는 조건이다.
type UsageFilter struct {
	Namespace *string
	Root      string   // 이 리소스와, 이것이 (몇 단계를 거쳐서든) 만든 것만. 빈 문자열이면 모두
	UIDs      []string // 이 Pod 들만 (Root 보다 앞선다). 지금의 소유 관계에서 빠진 Pod(격리)도 짚을 수 있다
	Alive     bool     // 지금 있는 Pod 만
	From, To  time.Time
	Step      time.Duration // 이 간격마다 가장 큰 값 하나로 줄인다
	Pods      int           // 최대 Pod 수
}

// PodUsage 는 Pod 하나의 사용량이다. 측정값이 없는 때는 점도 없다.
type PodUsage struct {
	UID, Namespace, Name string
	Deleted              bool
	Points               []UsagePoint
}

// UsagePoint 는 구간 하나다. At 은 구간의 마지막 측정 시각이고, 값은 각각 구간에서 가장 큰 값이다.
type UsagePoint struct {
	At                    time.Time
	CPUMicro, MemoryBytes int64
}

// WritePodUsage 는 측정값을 저장한다. 이미 받은 것은 무시한다.
func (s *Store) WritePodUsage(ctx context.Context, cluster string, items []flusher.PodUsage) error {
	var uids []string
	var at []time.Time
	var cpu, mem []int64
	for _, u := range items {
		if u.UID != "" && !u.At.IsZero() && u.CPUMicro >= 0 && u.MemoryBytes >= 0 {
			uids, at, cpu, mem = append(uids, u.UID), append(at, u.At.UTC()), append(cpu, u.CPUMicro), append(mem, u.MemoryBytes)
		}
	}
	if len(uids) == 0 {
		return nil
	}
	if _, err := s.pool.Exec(ctx, `
insert into pod_usage (cluster_id, uid, at, cpu_micro, memory_bytes)
select $1, * from unnest($2::text[], $3::timestamptz[], $4::bigint[], $5::bigint[])
on conflict do nothing`, clusterOf(cluster), uids, at, cpu, mem); err != nil {
		return fmt.Errorf("사용량 저장: %w", err)
	}
	return nil
}

// PurgePodUsage 는 오래된 측정값을 지우고 그 수를 돌려준다.
func (s *Store) PurgePodUsage(ctx context.Context, olderThan time.Time) (int64, error) {
	tag, err := s.pool.Exec(ctx, `delete from pod_usage where at < $1`, olderThan)
	if err != nil {
		return 0, fmt.Errorf("사용량 정리: %w", err)
	}
	return tag.RowsAffected(), nil
}

// PodUsage 는 구간 안에 측정값이 있는 Pod 들의 사용량이다. 지금 있는 Pod, 최근에 관측된 Pod 순서로 f.Pods 개까지 주고,
// 더 있으면 more 가 true 다. 지워진 Pod 는 이력 권한도 있어야 보인다.
func (s *Store) PodUsage(ctx context.Context, cluster string, f UsageFilter) (out []PodUsage, more bool, err error) {
	args := []any{cluster, f.From, f.To, f.Step.Seconds()}
	arg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	only, where := "", ""
	if len(f.UIDs) > 0 {
		only = " and uid = any(" + arg(f.UIDs) + ")"
	} else if f.Root != "" {
		only = ` and uid in (with recursive made as (
      select ` + arg(f.Root) + `::text as u
      union
      select o.uid from made join resource_owner o on o.cluster_id = $1 and o.owner_uid = made.u)
    select u from made)`
	}
	if f.Namespace != nil {
		where += " and namespace = " + arg(*f.Namespace)
	}
	if f.Alive {
		where += " and not deleted"
	}
	where += scopeKinds(ctx, Metrics, &args)
	if ScopeFrom(ctx) != nil {
		where += " and (not deleted or (true" + scopeKinds(ctx, History, &args) + "))"
	}
	rows, err := s.pool.Query(ctx, `
with l as (`+podLatest(only)+`),
v as (select * from l where exists (
        select 1 from pod_usage m where m.cluster_id = l.cluster_id and m.uid = l.uid and m.at > $2 and m.at <= $3)`+where+`
      order by deleted, observed_at desc, uid limit `+arg(f.Pods+1)+`)
select v.uid, v.namespace, v.name, v.deleted, max(m.at), max(m.cpu_micro), max(m.memory_bytes)
  from v join pod_usage m on m.cluster_id = v.cluster_id and m.uid = v.uid and m.at > $2 and m.at <= $3
 group by v.uid, v.namespace, v.name, v.deleted, v.observed_at, floor(extract(epoch from m.at) / $4::float8)
 order by v.deleted, v.observed_at desc, v.uid, max(m.at)`, args...)
	if err != nil {
		return nil, false, fmt.Errorf("사용량 조회: %w", err)
	}
	var p PodUsage
	var pt UsagePoint
	if _, err = pgx.ForEachRow(rows, []any{&p.UID, &p.Namespace, &p.Name, &p.Deleted, &pt.At, &pt.CPUMicro, &pt.MemoryBytes}, func() error {
		if n := len(out); n == 0 || out[n-1].UID != p.UID {
			out = append(out, PodUsage{UID: p.UID, Namespace: p.Namespace, Name: p.Name, Deleted: p.Deleted})
		}
		last := &out[len(out)-1]
		last.Points = append(last.Points, pt)
		return nil
	}); err != nil {
		return nil, false, fmt.Errorf("사용량 조회: %w", err)
	}
	if len(out) > f.Pods {
		return out[:f.Pods], true, nil
	}
	return out, false, nil
}

// UsagePods 는 기간 안에 있었고 사용자가 사용량을 볼 수 있는 Pod 들이다. Prometheus 에서 읽을 때 쓴다.
// 고르는 조건과 순서는 PodUsage 와 같지만, DB 의 측정값이 없어도 된다 (48시간보다 오래된 기간).
// 지워진 Pod 는 기간이 시작한 뒤에 지워진 것만 넣는다.
func (s *Store) UsagePods(ctx context.Context, cluster string, f UsageFilter) (out []PodUsage, more bool, err error) {
	args := []any{cluster, f.From, f.To}
	arg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	only, where := "", ""
	if len(f.UIDs) > 0 {
		only = " and uid = any(" + arg(f.UIDs) + ")"
	} else if f.Root != "" {
		only = ` and uid in (with recursive made as (
      select ` + arg(f.Root) + `::text as u
      union
      select o.uid from made join resource_owner o on o.cluster_id = $1 and o.owner_uid = made.u)
    select u from made)`
	}
	if f.Namespace != nil {
		where += " and namespace = " + arg(*f.Namespace)
	}
	if f.Alive {
		where += " and not deleted"
	}
	where += scopeKinds(ctx, Metrics, &args)
	if ScopeFrom(ctx) != nil {
		where += " and (not deleted or (true" + scopeKinds(ctx, History, &args) + "))"
	}
	rows, err := s.pool.Query(ctx, `
with l as (`+podLatest(only)+`)
select uid, namespace, name, deleted from (select * from l where born <= $3) l
 where (not deleted or observed_at >= $2)`+where+`
 order by deleted, observed_at desc, uid limit `+arg(f.Pods+1), args...)
	if err != nil {
		return nil, false, fmt.Errorf("사용량 Pod 조회: %w", err)
	}
	var p PodUsage
	if _, err = pgx.ForEachRow(rows, []any{&p.UID, &p.Namespace, &p.Name, &p.Deleted}, func() error {
		out = append(out, p)
		return nil
	}); err != nil {
		return nil, false, fmt.Errorf("사용량 Pod 조회: %w", err)
	}
	if len(out) > f.Pods {
		return out[:f.Pods], true, nil
	}
	return out, false, nil
}

// podLatest 는 Pod 마다 마지막 관측 한 줄이다 (지워진 것 포함). only 는 uid 로 거르는 조건 (" and uid = any(...)").
// resource_latest 의 seq 로 바로 이어, 모든 관측을 정렬하지 않는다. 열: cluster_id, uid, kind, namespace, name, deleted, observed_at, born
func podLatest(only string) string {
	return `
  select o.cluster_id, o.uid, o.kind, o.namespace, o.name, o.deleted, o.observed_at, c.first_seen as born
    from (select * from resource_latest where cluster_id = $1` + only + `) c join resource_observation o
      on o.cluster_id = c.cluster_id and o.uid = c.uid and o.observed_at = c.observed_at and o.seq = c.seq
   where o.kind = 'Pod'`
}
