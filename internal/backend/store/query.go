package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// ResourceRow 는 어느 시각에 본 리소스 하나의 상태다 (그 시각 이전의 마지막 관측).
type ResourceRow struct {
	UID             string
	Kind            string
	Namespace       string
	Name            string
	Status          string
	Reason          string
	ObservedAt      time.Time
	FirstSeenAt     time.Time
	ResourceVersion string
	Deleted         bool
	Truncated       bool
	OwnerRefs       []OwnerRef
	StatusJSON      json.RawMessage
}

// OwnerRef 는 저장된 ownerReference 다.
type OwnerRef struct {
	Kind       string `json:"kind"`
	Name       string `json:"name"`
	UID        string `json:"uid"`
	Controller bool   `json:"controller,omitempty"`
}

const stateColumns = `l.uid, l.kind, l.namespace, l.name, l.derived_status, l.status_reason, l.observed_at,
  f.first_seen, l.resource_version, l.deleted, l.truncated, l.owner_refs, l.status_json`

func scanResource(row pgx.Row) (ResourceRow, error) {
	var r ResourceRow
	var owners, status []byte
	if err := row.Scan(&r.UID, &r.Kind, &r.Namespace, &r.Name, &r.Status, &r.Reason, &r.ObservedAt,
		&r.FirstSeenAt, &r.ResourceVersion, &r.Deleted, &r.Truncated, &owners, &status); err != nil {
		return r, err
	}
	if len(owners) > 0 && string(owners) != "null" {
		if err := json.Unmarshal(owners, &r.OwnerRefs); err != nil {
			return r, fmt.Errorf("소유자 참조 해석 (%s): %w", r.UID, err)
		}
	}
	r.StatusJSON = status
	return r, nil
}

// StateAt 은 at 시각에 살아 있던 리소스 전부를 돌려준다: 리소스마다 at 이전의 마지막 관측을 고르고, 그것이 삭제면 뺀다.
func (s *Store) StateAt(ctx context.Context, cluster string, at time.Time) ([]ResourceRow, error) {
	args := []any{cluster, at}
	scope := scopeKinds(ctx, StateAction(at), &args)
	// 리소스마다 at 이전의 마지막 관측을 색인으로 하나씩 찾는다. at 전에 이미 지워진 것과 at 뒤에 생긴 것은 건너뛴다.
	// 마지막 관측이 at 이전이면 그것이 답이라 resource_latest 의 seq 로 바로 잇는다.
	rows, err := s.pool.Query(ctx, `
with c as (
  select uid, seq, observed_at, first_seen from resource_latest
   where cluster_id = $1 and first_seen <= $2 and not (deleted and observed_at <= $2)),
l as (
  select o.*, c.first_seen from c join resource_observation o
      on o.cluster_id = $1 and o.uid = c.uid and o.observed_at = c.observed_at and o.seq = c.seq
   where c.observed_at <= $2
  union all
  select o.*, c.first_seen from c cross join lateral (
    select * from resource_observation o
     where o.cluster_id = $1 and o.uid = c.uid and o.observed_at <= $2
     order by observed_at desc, seq desc limit 1) o
   where c.observed_at > $2)
select `+stateColumns+` from l cross join lateral (select l.first_seen) f where not l.deleted`+scope, args...)
	if err != nil {
		return nil, fmt.Errorf("상태 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (ResourceRow, error) {
		r, err := scanResource(row)
		hideKeys(ctx, &r)
		return r, err
	})
	if err != nil {
		return nil, fmt.Errorf("상태 조회: %w", err)
	}
	return out, nil
}

// StateHead 는 지금 상태가 어디까지 왔는지다. 상태를 읽기 전에 읽어 둔다.
type StateHead struct {
	Seq    int64
	Count  int
	Newest time.Time
}

// StateHead 는 클러스터의 지금 위치다.
func (s *Store) StateHead(ctx context.Context, cluster string) (StateHead, error) {
	var h StateHead
	err := s.pool.QueryRow(ctx, `select coalesce(max(seq), 0), count(*)::int, coalesce(max(observed_at), 'epoch') from resource_latest where cluster_id = $1`, cluster).
		Scan(&h.Seq, &h.Count, &h.Newest)
	if err != nil {
		return h, fmt.Errorf("상태 위치 조회: %w", err)
	}
	return h, nil
}

// stateOverlap 만큼 앞의 번호부터 다시 읽는다: 먼저 번호를 받은 쓰기가 나중에 끝나기도 한다.
const stateOverlap = 200

// StateSince 는 seq 뒤로 바뀐 리소스다. uids 는 바뀐 것 모두(지워졌거나 볼 수 없는 것 포함, 화면에 내보내지 않는다),
// rows 는 그 가운데 살아 있고 볼 수 있는 것의 지금 모습이다. 앞의 상태에서 uids 를 빼고 rows 를 더하면 지금 상태가 된다.
func (s *Store) StateSince(ctx context.Context, cluster string, at time.Time, seq int64) (uids []string, rows []ResourceRow, err error) {
	found, err := s.pool.Query(ctx, `select uid from resource_latest where cluster_id = $1 and seq > $2`, cluster, seq-stateOverlap)
	if err != nil {
		return nil, nil, fmt.Errorf("바뀐 상태 조회: %w", err)
	}
	if uids, err = pgx.CollectRows(found, pgx.RowTo[string]); err != nil {
		return nil, nil, fmt.Errorf("바뀐 상태 조회: %w", err)
	}
	if len(uids) == 0 {
		return nil, nil, nil
	}
	args := []any{cluster, uids}
	scope := scopeKinds(ctx, StateAction(at), &args)
	live, err := s.pool.Query(ctx, `
with l as (
  select o.*, c.first_seen from resource_latest c join resource_observation o
      on o.cluster_id = c.cluster_id and o.uid = c.uid and o.observed_at = c.observed_at and o.seq = c.seq
   where c.cluster_id = $1 and c.uid = any($2) and not c.deleted)
select `+stateColumns+` from l cross join lateral (select l.first_seen) f where not l.deleted`+scope, args...)
	if err != nil {
		return nil, nil, fmt.Errorf("바뀐 상태 조회: %w", err)
	}
	rows, err = pgx.CollectRows(live, func(row pgx.CollectableRow) (ResourceRow, error) {
		r, err := scanResource(row)
		hideKeys(ctx, &r)
		return r, err
	})
	if err != nil {
		return nil, nil, fmt.Errorf("바뀐 상태 조회: %w", err)
	}
	return uids, rows, nil
}

// ErrNotFound 는 찾는 것이 없을 때다.
var ErrNotFound = errors.New("not found")

// ResourceAt 은 리소스 하나의 at 시각 상태를 돌려준다. 지워진 리소스도 마지막 상태로 돌려준다 (Deleted=true).
// 지워진 리소스는 과거의 것이므로 이력을 볼 수 있어야 한다.
func (s *Store) ResourceAt(ctx context.Context, cluster, uid string, at time.Time) (ResourceRow, error) {
	args := []any{cluster, uid, at}
	scope := scopeKinds(ctx, StateAction(at), &args)
	if ScopeFrom(ctx) != nil {
		scope += " and (not l.deleted or (true" + scopeKinds(ctx, History, &args) + "))"
	}
	row := s.pool.QueryRow(ctx, `
with l as (
  select * from resource_observation where cluster_id = $1 and uid = $2 and observed_at <= $3
   order by observed_at desc, seq desc limit 1),
f as (
  select uid, min(observed_at) as first_seen from resource_observation where cluster_id = $1 and uid = $2 group by uid)
select `+stateColumns+` from l join f using (uid) where true`+scope, args...)
	r, err := scanResource(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return r, ErrNotFound
	}
	if err != nil {
		return r, fmt.Errorf("리소스 조회: %w", err)
	}
	hideKeys(ctx, &r)
	return r, nil
}

// HistoryRow 는 리소스 하나의 관측 기록 한 줄이다.
type HistoryRow struct {
	ObservedAt time.Time
	Change     string
	Status     string
	Reason     string
}

// History 는 리소스의 관측 기록을 최신순으로 돌려준다.
func (s *Store) History(ctx context.Context, cluster, uid string, until time.Time, limit int) ([]HistoryRow, error) {
	args := []any{cluster, uid, until, limit}
	scope := scopeKinds(ctx, History, &args)
	rows, err := s.pool.Query(ctx, `
select observed_at, event_type, derived_status, status_reason from resource_observation
 where cluster_id = $1 and uid = $2 and observed_at <= $3`+scope+`
 order by observed_at desc, seq desc limit $4`, args...)
	if err != nil {
		return nil, fmt.Errorf("기록 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[HistoryRow])
	if err != nil {
		return nil, fmt.Errorf("기록 조회: %w", err)
	}
	return out, nil
}

// EventRow 는 저장된 Event 하나다.
type EventRow struct {
	ID        string
	TS        time.Time
	FirstTS   *time.Time
	Count     int64
	Severity  string
	Reason    string
	Message   string
	Component string
	UID       string
	Kind      string
	Namespace string
	Name      string
	// ObservedAt 은 에이전트가 마지막으로 받은 시각이다. TS 와 달리 초보다 정밀하다.
	ObservedAt time.Time
	Snapshot   bool
	// Expected 는 배포 중의 정상적인 실패다 (starting, stopping). 그러면 Severity 는 INFO 다.
	Expected string
}

// eventExpected 와 eventSeverity 는 읽을 때 정하는 값이다 (schema.sql 의 event_expected).
const (
	eventExpected = `event_expected(cluster_id, uid, object_kind, reason, message, coalesce(first_ts, ts), coalesce(last_ts, ts), count)`
	eventSeverity = `(case when severity = 'WARN' and ` + eventExpected + ` = '' then 'WARN' else 'INFO' end)`
)

// EventFilter 는 Events 의 조건이다. 빈 값은 조건 없음.
type EventFilter struct {
	Namespace  *string // nil: 전체. 빈 문자열: 클러스터 범위
	UID        string
	Severities []string
	Reason     string
	Query      string
	From, To   time.Time // 0 이면 제한 없음
	// 커서: 이 (시각, id) 보다 앞선 것부터
	BeforeTS time.Time
	BeforeID string
	Limit    int
}

// recentSpan 은 최신순 목록이 먼저 읽어 보는 구간이다.
const recentSpan = 3 * time.Hour

// recentFirst 는 최신순 목록을 최근 구간에서 먼저 읽고, 한 쪽이 차지 않을 때만 전부에서 읽는다.
// 볼 수 있는 범위의 조건은 계획기가 결과를 한 줄로 어림하게 만들어, limit 이 있어도 보존 기간 전체를 거르고 정렬한다.
func recentFirst[T any](from, to, before time.Time, limit int, read func(from time.Time) ([]T, error)) ([]T, error) {
	end := time.Now()
	for _, t := range []time.Time{to, before} {
		if !t.IsZero() && t.Before(end) {
			end = t
		}
	}
	if start := end.Add(-recentSpan); from.Before(start) {
		if out, err := read(start); err != nil || len(out) >= limit {
			return out, err
		}
	}
	return read(from)
}

// Events 는 조건에 맞는 Event 를 최신순으로 돌려준다.
func (s *Store) Events(ctx context.Context, cluster string, f EventFilter) ([]EventRow, error) {
	if f.UID != "" { // 리소스 하나는 색인으로 바로 찾는다
		return s.eventsIn(ctx, cluster, f)
	}
	return recentFirst(f.From, f.To, f.BeforeTS, f.Limit, func(from time.Time) ([]EventRow, error) {
		f.From = from
		return s.eventsIn(ctx, cluster, f)
	})
}

func (s *Store) eventsIn(ctx context.Context, cluster string, f EventFilter) ([]EventRow, error) {
	q := newQuery(`select id, ts, first_ts, count, `+eventSeverity+`, reason, message, reporting_component, uid, object_kind, namespace, object_name, observed_at, snapshot,
 case when severity = 'WARN' then `+eventExpected+` else '' end
 from runtime_event where cluster_id = `, cluster)
	if f.Namespace != nil {
		q.and("namespace = ", *f.Namespace)
	}
	if f.UID != "" {
		q.and("uid = ", f.UID)
	}
	if len(f.Severities) > 0 {
		q.and(eventSeverity+" = any(", f.Severities, ")")
	}
	if f.Reason != "" {
		q.and("reason = ", f.Reason)
	}
	if f.Query != "" {
		q.and("message ilike ", "%"+escapeLike(f.Query)+"%")
	}
	if !f.From.IsZero() {
		q.and("ts >= ", f.From)
	}
	if !f.To.IsZero() {
		q.and("ts <= ", f.To)
	}
	if !f.BeforeTS.IsZero() {
		q.and("(ts, id) < (", f.BeforeTS, ", ", f.BeforeID, ")")
	}
	q.sql.WriteString(scopeEvents(ctx, &q.args))
	q.sql.WriteString(" order by ts desc, id desc limit ")
	q.arg(f.Limit)
	rows, err := s.pool.Query(ctx, q.sql.String(), q.args...)
	if err != nil {
		return nil, fmt.Errorf("이벤트 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[EventRow])
	if err != nil {
		return nil, fmt.Errorf("이벤트 조회: %w", err)
	}
	return out, nil
}

// ChangeRow 는 리소스 변화 한 건이다.
type ChangeRow struct {
	Seq        int64
	ObservedAt time.Time
	Change     string
	UID        string
	Kind       string
	Namespace  string
	Name       string
	Status     string
	Reason     string
	PrevStatus *string
}

// SecurityKinds 는 보안 보기에서만 쓰는 종류다. 정책 검사 보고서는 리소스마다 하나씩 생겼다 사라지므로,
// 변화 기록·재연·시간 막대에 넣으면 정작 볼 것이 묻힌다.
var SecurityKinds = []string{"NetworkPolicy", "CiliumNetworkPolicy", "CiliumClusterwideNetworkPolicy", "AdminNetworkPolicy", "BaselineAdminNetworkPolicy",
	"NetworkPolicy.crd.projectcalico.org", "GlobalNetworkPolicy.crd.projectcalico.org", "Tier.crd.projectcalico.org",
	"ClusterNetworkPolicy.crd.antrea.io", "NetworkPolicy.crd.antrea.io", "Tier.crd.antrea.io",
	"ValidatingPolicy", "ImageValidatingPolicy", "NamespacedValidatingPolicy", "NamespacedImageValidatingPolicy", "ClusterPolicy", "Policy", "PolicyReport"}

// SecurityGateKinds 는 보안 화면을 열려면 클러스터 전체에서 볼 수 있어야 하는 종류다. 네트워크 정책을 일부만 보면
// 보호된 Pod 가 "정책 없음" 으로 나오므로 모두 봐야 한다. 나중에 더한 Kyverno 정책(ClusterPolicy 등)은 판단에 쓰지 않으므로
// 조건에 넣지 않고, 볼 수 있는 것만 싣는다 (예전에 화면을 보던 사람이 막히지 않게).
var SecurityGateKinds = []string{"NetworkPolicy", "CiliumNetworkPolicy", "CiliumClusterwideNetworkPolicy",
	"ValidatingPolicy", "ImageValidatingPolicy", "PolicyReport"}

// PolicyKinds 는 SecurityKinds 가운데 사람이 배포하는 정책이다 (검사 보고서 PolicyReport 는 빠진다). 배포 기록의 동기화에 쓴다.
var PolicyKinds = []string{"NetworkPolicy", "CiliumNetworkPolicy", "CiliumClusterwideNetworkPolicy", "AdminNetworkPolicy", "BaselineAdminNetworkPolicy",
	"NetworkPolicy.crd.projectcalico.org", "GlobalNetworkPolicy.crd.projectcalico.org", "Tier.crd.projectcalico.org",
	"ClusterNetworkPolicy.crd.antrea.io", "NetworkPolicy.crd.antrea.io", "Tier.crd.antrea.io", "ValidatingPolicy", "ImageValidatingPolicy",
	"NamespacedValidatingPolicy", "NamespacedImageValidatingPolicy", "ClusterPolicy", "Policy"}

// ChangeFilter 는 Changes 의 조건이다.
type ChangeFilter struct {
	Namespace  *string
	UID        string
	Kinds      []string
	From, To   time.Time
	OnlyStatus bool
	BeforeTS   time.Time
	BeforeSeq  int64
	Limit      int
}

// Changes 는 리소스 변화를 최신순으로 돌려준다.
// 에이전트가 뜰 때 보내는 현재 상태(스냅샷)는 변화가 아니므로 뺀다. 다만 에이전트가 꺼져 있는 동안 상태가 바뀐 것은
// 변경(Updated)으로 남긴다.
func (s *Store) Changes(ctx context.Context, cluster string, f ChangeFilter) ([]ChangeRow, error) {
	if f.UID != "" {
		return s.changesIn(ctx, cluster, f)
	}
	return recentFirst(f.From, f.To, f.BeforeTS, f.Limit, func(from time.Time) ([]ChangeRow, error) {
		f.From = from
		return s.changesIn(ctx, cluster, f)
	})
}

func (s *Store) changesIn(ctx context.Context, cluster string, f ChangeFilter) ([]ChangeRow, error) {
	// 직전 상태는 줄마다 색인으로 하나만 찾는다.
	q := newQuery(`select seq, observed_at, case when snapshot and prev is not null then 'Updated' else event_type end, uid, kind, namespace, name, derived_status, status_reason, prev
  from resource_observation o left join lateral (
    select p.derived_status as prev from resource_observation p
     where p.cluster_id = o.cluster_id and p.uid = o.uid and (p.observed_at, p.seq) < (o.observed_at, o.seq)
     order by p.observed_at desc, p.seq desc limit 1) pv on true
 where o.cluster_id = `, cluster)
	if f.UID != "" {
		q.and("uid = ", f.UID)
	}
	q.sql.WriteString(` and (not snapshot or (prev is not null and prev <> derived_status))`)
	q.and("kind <> all(", SecurityKinds, ")")
	if f.Namespace != nil {
		q.and("namespace = ", *f.Namespace)
	}
	if len(f.Kinds) > 0 {
		q.and("kind = any(", f.Kinds, ")")
	}
	if !f.From.IsZero() {
		q.and("observed_at >= ", f.From)
	}
	if !f.To.IsZero() {
		q.and("observed_at <= ", f.To)
	}
	if f.OnlyStatus {
		q.sql.WriteString(` and ((event_type in ('Created','Deleted') and not snapshot) or prev is distinct from derived_status)`)
	}
	if !f.BeforeTS.IsZero() {
		q.and("(observed_at, seq) < (", f.BeforeTS, ", ", f.BeforeSeq, ")")
	}
	q.sql.WriteString(scopeKinds(ctx, History, &q.args))
	q.sql.WriteString(" order by observed_at desc, seq desc limit ")
	q.arg(f.Limit)
	rows, err := s.pool.Query(ctx, q.sql.String(), q.args...)
	if err != nil {
		return nil, fmt.Errorf("변화 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[ChangeRow])
	if err != nil {
		return nil, fmt.Errorf("변화 조회: %w", err)
	}
	return out, nil
}

// Bucket 은 시간 막대의 한 칸이다.
type Bucket struct {
	Index    int
	Warnings int
	Events   int
	Changes  int
	Bad      int
}

// Timeline 은 [from, to) 를 n 칸으로 나눠 칸마다 이벤트와 변화를 센다. 빈 칸은 돌려주지 않는다.
func (s *Store) Timeline(ctx context.Context, cluster string, namespace *string, from, to time.Time, n int) ([]Bucket, error) {
	width := to.Sub(from).Seconds() / float64(n)
	if width <= 0 {
		return nil, errors.New("범위가 비어 있다")
	}
	byIndex := map[int]*Bucket{}
	get := func(i int) *Bucket {
		if byIndex[i] == nil {
			byIndex[i] = &Bucket{Index: i}
		}
		return byIndex[i]
	}
	ev := newQuery(`select floor(extract(epoch from ts - $2::timestamptz) / $3)::int, count(*) filter (where `+eventSeverity+` = 'WARN'), count(*)
 from runtime_event where cluster_id = `, cluster)
	ev.arg0(from, width)
	ev.and("ts >= ", from)
	ev.and("ts < ", to)
	if namespace != nil {
		ev.and("namespace = ", *namespace)
	}
	ev.sql.WriteString(scopeEvents(ctx, &ev.args))
	ev.sql.WriteString(" group by 1")
	rows, err := s.pool.Query(ctx, ev.sql.String(), ev.args...)
	if err != nil {
		return nil, fmt.Errorf("시간 막대(이벤트): %w", err)
	}
	var i, a, b int
	if _, err := pgx.ForEachRow(rows, []any{&i, &a, &b}, func() error {
		bk := get(i)
		bk.Warnings, bk.Events = a, b
		return nil
	}); err != nil {
		return nil, fmt.Errorf("시간 막대(이벤트): %w", err)
	}
	ch := newQuery(`select floor(extract(epoch from observed_at - $2::timestamptz) / $3)::int, count(*),
  count(*) filter (where derived_status in ('error','degraded','pending'))
 from resource_observation where cluster_id = `, cluster)
	ch.arg0(from, width)
	ch.and("observed_at >= ", from)
	ch.and("observed_at < ", to)
	ch.and("kind <> all(", SecurityKinds, ")")
	ch.sql.WriteString(" and not snapshot")
	if namespace != nil {
		ch.and("namespace = ", *namespace)
	}
	ch.sql.WriteString(scopeKinds(ctx, History, &ch.args))
	ch.sql.WriteString(" group by 1")
	rows, err = s.pool.Query(ctx, ch.sql.String(), ch.args...)
	if err != nil {
		return nil, fmt.Errorf("시간 막대(변화): %w", err)
	}
	if _, err := pgx.ForEachRow(rows, []any{&i, &a, &b}, func() error {
		bk := get(i)
		bk.Changes, bk.Bad = a, b
		return nil
	}); err != nil {
		return nil, fmt.Errorf("시간 막대(변화): %w", err)
	}
	out := make([]Bucket, 0, len(byIndex))
	for _, bk := range byIndex {
		if bk.Index >= 0 && bk.Index < n {
			out = append(out, *bk)
		}
	}
	return out, nil
}

// WarningsByNamespace 는 [from, to] 의 WARN 이벤트 수를 네임스페이스별로 센다.
func (s *Store) WarningsByNamespace(ctx context.Context, cluster string, from, to time.Time) (map[string]int, error) {
	args := []any{cluster, from, to}
	scope := scopeEvents(ctx, &args)
	rows, err := s.pool.Query(ctx, `select namespace, count(*) from runtime_event
 where cluster_id = $1 and severity = 'WARN' and `+eventExpected+` = '' and ts > $2 and ts <= $3`+scope+` group by 1`, args...)
	if err != nil {
		return nil, fmt.Errorf("경고 수 조회: %w", err)
	}
	out := map[string]int{}
	var ns string
	var n int
	if _, err := pgx.ForEachRow(rows, []any{&ns, &n}, func() error { out[ns] = n; return nil }); err != nil {
		return nil, fmt.Errorf("경고 수 조회: %w", err)
	}
	return out, nil
}

// Range 는 저장된 관측의 가장 이른 시각과 가장 늦은 시각이다. 비어 있으면 둘 다 nil.
func (s *Store) Range(ctx context.Context, cluster string) (oldest, newest *time.Time, err error) {
	err = s.pool.QueryRow(ctx, `select min(observed_at), max(observed_at) from resource_observation where cluster_id = $1`, cluster).Scan(&oldest, &newest)
	if err != nil {
		return nil, nil, fmt.Errorf("범위 조회: %w", err)
	}
	return oldest, newest, nil
}

// query 는 자리표시자 번호를 세어 주는 작은 조립기다. 값은 항상 인자로 넘긴다 (문자열로 붙이지 않는다).
type query struct {
	sql  strings.Builder
	args []any
}

func newQuery(prefix string, first any) *query {
	q := &query{}
	q.sql.WriteString(prefix)
	q.args = append(q.args, first)
	q.sql.WriteString("$1")
	return q
}

// arg0 는 SQL 본문이 이미 $2, $3 … 로 가리키는 인자를 순서대로 넣는다.
func (q *query) arg0(vals ...any) { q.args = append(q.args, vals...) }

func (q *query) arg(v any) {
	q.args = append(q.args, v)
	fmt.Fprintf(&q.sql, "$%d", len(q.args))
}

// and 는 " and " 뒤에 조각을 잇는다. 문자열 조각은 SQL 그대로, 나머지는 인자다.
// 첫 조각은 항상 SQL 이다. 값을 SQL 로 넣지 않으려고 문자열 값은 반드시 두 번째 이후 자리에 둔다.
func (q *query) and(first string, parts ...any) {
	q.sql.WriteString(" and ")
	q.sql.WriteString(first)
	sqlNext := false
	for _, p := range parts {
		if sqlNext {
			if frag, ok := p.(string); ok {
				q.sql.WriteString(frag)
				sqlNext = false
				continue
			}
		}
		q.arg(p)
		sqlNext = true
	}
}

func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

// ObservationRow 는 관측 한 건이다 (지워진 것 포함, 시간순 조회용).
type ObservationRow struct {
	ResourceRow
	Change   string
	Snapshot bool
}

// Observations 는 [from, to] 의 관측을 오래된 것부터 돌려준다. namespace 가 nil 이면 전체.
func (s *Store) Observations(ctx context.Context, cluster string, namespace *string, from, to time.Time, limit int) ([]ObservationRow, error) {
	return s.observations(ctx, cluster, namespace, from, to, limit, "kind <> all(", SecurityKinds)
}

// PolicyObservations 는 [from, to] 의 정책(PolicyKinds) 관측이다. Observations 는 보안 종류를 빼므로, 배포 기록이 Argo 동기화로
// 바뀐 정책도 보이려고 따로 읽는다.
func (s *Store) PolicyObservations(ctx context.Context, cluster string, namespace *string, from, to time.Time, limit int) ([]ObservationRow, error) {
	return s.observations(ctx, cluster, namespace, from, to, limit, "kind = any(", PolicyKinds)
}

// RolloutObservations 는 Observations 와 같되 Pod 의 상태 JSON 은 싣지 않는다. 배포 기록은 Pod 의 소유자만 보는데,
// 관측 대부분이 Pod 라 그 JSON 을 읽고 보내는 데 시간이 가장 많이 든다.
func (s *Store) RolloutObservations(ctx context.Context, cluster string, namespace *string, from, to time.Time, limit int) ([]ObservationRow, error) {
	return s.observationsCols(ctx, cluster, namespace, from, to, limit, "kind <> all(", SecurityKinds, "case when kind = 'Pod' then null else status_json end")
}

func (s *Store) observations(ctx context.Context, cluster string, namespace *string, from, to time.Time, limit int, kindCond string, kinds []string) ([]ObservationRow, error) {
	return s.observationsCols(ctx, cluster, namespace, from, to, limit, kindCond, kinds, "status_json")
}

func (s *Store) observationsCols(ctx context.Context, cluster string, namespace *string, from, to time.Time, limit int, kindCond string, kinds []string, statusCol string) ([]ObservationRow, error) {
	q := newQuery(`select uid, kind, namespace, name, derived_status, status_reason, observed_at, resource_version, deleted, truncated,
  owner_refs, `+statusCol+`, event_type, snapshot from resource_observation where cluster_id = `, cluster)
	q.and("observed_at >= ", from)
	q.and("observed_at <= ", to)
	q.and(kindCond, kinds, ")")
	if namespace != nil {
		q.and("namespace = ", *namespace)
	}
	q.sql.WriteString(scopeKinds(ctx, History, &q.args))
	q.sql.WriteString(" order by observed_at, seq limit ")
	q.arg(limit)
	rows, err := s.pool.Query(ctx, q.sql.String(), q.args...)
	if err != nil {
		return nil, fmt.Errorf("관측 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (ObservationRow, error) {
		var o ObservationRow
		var owners, status []byte
		if err := row.Scan(&o.UID, &o.Kind, &o.Namespace, &o.Name, &o.Status, &o.Reason, &o.ObservedAt, &o.ResourceVersion,
			&o.Deleted, &o.Truncated, &owners, &status, &o.Change, &o.Snapshot); err != nil {
			return o, err
		}
		if len(owners) > 0 && string(owners) != "null" {
			if err := json.Unmarshal(owners, &o.OwnerRefs); err != nil {
				return o, fmt.Errorf("소유자 참조 해석 (%s): %w", o.UID, err)
			}
		}
		o.StatusJSON, o.FirstSeenAt = status, o.ObservedAt
		hideKeys(ctx, &o.ResourceRow)
		return o, nil
	})
	if err != nil {
		return nil, fmt.Errorf("관측 조회: %w", err)
	}
	return out, nil
}

// NamespaceNames 는 기록에 나오는 모든 네임스페이스다. 권한을 물어볼 대상이며 사용자에게 그대로 보여 주지 않는다.
func (s *Store) NamespaceNames(ctx context.Context, cluster string) ([]string, error) {
	rows, err := s.pool.Query(ctx, `
with recursive o(ns) as (
  -- 관측·이벤트는 수십만 줄이라, 네임스페이스 색인을 다음 이름으로 건너뛰며 읽는다 (네임스페이스 수만큼만 찾는다)
  select min(namespace) from resource_observation where cluster_id = $1 and namespace > ''
  union all
  select (select min(namespace) from resource_observation where cluster_id = $1 and namespace > o.ns) from o where o.ns is not null),
e(ns) as (
  select min(namespace) from runtime_event where cluster_id = $1 and namespace > ''
  union all
  select (select min(namespace) from runtime_event where cluster_id = $1 and namespace > e.ns) from e where e.ns is not null)
select ns from o where ns is not null
union select ns from e where ns is not null
union select namespace from catalog_object where cluster_id = $1 and namespace <> ''`, cluster)
	if err != nil {
		return nil, fmt.Errorf("네임스페이스 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, fmt.Errorf("네임스페이스 조회: %w", err)
	}
	return out, nil
}

// PodsOnNode 는 지금 그 노드에 배정된 Pod 다 (수집한 마지막 상태, 지워진 것은 뺀다). 노드를 비울 때 쓴다.
// 사용자 신원에 클러스터 전체의 Pod 목록 권한을 주지 않으려고, 실시간이 아니라 수집한 기록에서 읽는다.
func (s *Store) PodsOnNode(ctx context.Context, cluster, node string) ([]ResourceRow, error) {
	rows, err := s.pool.Query(ctx, `
with f as (
  select uid, seq, observed_at, first_seen from resource_latest where cluster_id = $1 and not deleted),
l as (
  select o.* from f join resource_observation o
      on o.cluster_id = $1 and o.uid = f.uid and o.observed_at = f.observed_at and o.seq = f.seq
   where o.kind = 'Pod')
select `+stateColumns+` from l join f using (uid)
 where l.status_json #>> '{spec,nodeName}' = $2
 order by l.namespace, l.name`, cluster, node)
	if err != nil {
		return nil, fmt.Errorf("노드의 Pod 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (ResourceRow, error) { return scanResource(row) })
	if err != nil {
		return nil, fmt.Errorf("노드의 Pod 조회: %w", err)
	}
	return out, nil
}
