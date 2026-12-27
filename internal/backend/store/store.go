// Package store 는 에이전트가 보낸 두 스트림을 PostgreSQL 에 저장한다.
//
//   - runtime_event        쿠버네티스 Event. 같은 Event 는 한 행이고 count·마지막 시각이 갱신된다 (upsert).
//   - resource_observation 리소스 상태 관측. 추가만 한다. 임의 시각의 상태는 이 표를 그 시각까지 읽어 재구성한다.
//
// 에이전트는 at-least-once 로 보내므로 같은 레코드가 여러 번 올 수 있다. 두 표 모두 멱등 키로 중복을 흡수한다.
package store

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
)

//go:embed schema.sql
var schemaSQL string

// Store 는 수신 경로가 쓰는 저장소다.
type Store struct {
	pool *pgxpool.Pool
	// roles 면 권한을 읽을 때 역할과 할당도 읽는다. 스키마를 맞추는 백엔드(Open)만 쓴다: live 와 binder 는
	// 할당으로 생긴 권한(access_grant)만 보면 되고, 그 계정에는 역할 표의 권한이 없다.
	roles bool
}

// Open 은 연결 풀을 만들고 스키마를 맞춘다 (없으면 만들고, 있으면 그대로 둔다).
func Open(ctx context.Context, dsn string) (*Store, error) {
	s, err := connect(ctx, dsn, 2) // 쉬다가 여는 첫 화면이 연결 맺기를 기다리지 않게
	if err != nil {
		return nil, err
	}
	if err := s.Migrate(ctx); err != nil {
		s.Close()
		return nil, err
	}
	s.roles = true
	return s, nil
}

// Connect 는 스키마를 바꾸지 않고 연결만 한다. 표를 바꿀 권한이 없는 계정(live)이 쓴다.
func Connect(ctx context.Context, dsn string) (*Store, error) {
	return connect(ctx, dsn, 0)
}

func connect(ctx context.Context, dsn string, idle int32) (*Store, error) {
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("연결 풀 생성: %w", err)
	}
	// JIT 는 오래 도는 분석 질의를 위한 것이다. 화면의 짧은 질의에서는 컴파일이 실행보다 오래 걸리기도 한다.
	if _, set := cfg.ConnConfig.RuntimeParams["jit"]; !set {
		cfg.ConnConfig.RuntimeParams["jit"] = "off"
	}
	cfg.MinConns = max(cfg.MinConns, idle)
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("연결 풀 생성: %w", err)
	}
	return &Store{pool: pool}, nil
}

// Migrate 는 스키마를 적용한다. 여러 번 불러도 결과가 같다.
func (s *Store) Migrate(ctx context.Context) error {
	if _, err := s.pool.Exec(ctx, schemaSQL); err != nil {
		return fmt.Errorf("스키마 적용: %w", err)
	}
	if q := quarantineIndex(); q != "" {
		if _, err := s.pool.Exec(ctx, q); err != nil {
			return fmt.Errorf("격리 라벨 색인: %w", err)
		}
	}
	// 이 기능 전에 격리된 파드의 이벤트도 채운다 (있으면 그대로 둔다)
	if _, err := s.pool.Exec(ctx, quarantineEvents()+quarantineEventsEnd); err != nil {
		return fmt.Errorf("격리 이벤트 채우기: %w", err)
	}
	// 에이전트가 격리 라벨을 오류로 보기 전에 적은 관측도 같은 규칙으로 고친다 (지워지는 중은 그대로)
	if _, err := s.pool.Exec(ctx, quarantineStatusFix()); err != nil {
		return fmt.Errorf("격리 파드 상태 고치기: %w", err)
	}
	return nil
}

// Close 는 연결 풀을 닫는다.
func (s *Store) Close() { s.pool.Close() }

// Ping 은 DB 에 닿는지 본다 (준비 상태 확인용).
func (s *Store) Ping(ctx context.Context) error { return s.pool.Ping(ctx) }

// Counts 는 한 번의 Write 가 실제로 바꾼 행 수다. 중복으로 무시된 레코드는 들어가지 않는다.
type Counts struct {
	Events       int64
	Observations int64
}

const upsertEvent = `
insert into runtime_event (id, cluster_id, ts, observed_at, first_ts, last_ts, type, severity,
  object_kind, object_name, namespace, uid, reason, message, count, reporting_component, snapshot)
values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
on conflict (cluster_id, id) do update set
  ts = greatest(runtime_event.ts, excluded.ts),
  observed_at = greatest(runtime_event.observed_at, excluded.observed_at),
  last_ts = greatest(runtime_event.last_ts, excluded.last_ts),
  count = greatest(runtime_event.count, excluded.count),
  message = excluded.message
where excluded.count > runtime_event.count or excluded.ts > runtime_event.ts`

// 같은 resourceVersion 을 다시 받으면 버린다. 예외: 에이전트가 새 버전으로 뜨면서 같은 객체에서 뽑는 필드가 달라진 경우
// (스냅샷인데 내용이 다르다)에는 그 행의 내용만 새로 쓴다. 객체는 같으므로 시각과 종류는 그대로 둔다.
// 바뀐 키(changedKeys)는 두 버전을 비교해야 알 수 있어 스냅샷에는 없다. 먼저 적은 것을 지킨다.
const insertObservation = `
insert into resource_observation (cluster_id, idempotency_key, event_type, uid, resource_version, observed_at,
  kind, namespace, name, snapshot, derived_status, status_reason, owner_refs, status_json, truncated)
values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
on conflict (cluster_id, idempotency_key, deleted) do update
  set status_json = case when resource_observation.status_json ? 'changedKeys'
        then coalesce(excluded.status_json, '{}') || jsonb_strip_nulls(jsonb_build_object(
          'changedKeys', resource_observation.status_json->'changedKeys', 'changedKeysMore', resource_observation.status_json->'changedKeysMore'))
        else excluded.status_json end,
      derived_status = excluded.derived_status, status_reason = excluded.status_reason,
      owner_refs = excluded.owner_refs, truncated = excluded.truncated
where excluded.snapshot and resource_observation.status_json - 'changedKeys' - 'changedKeysMore' is distinct from excluded.status_json`

// Write 는 한 배치를 한 트랜잭션으로 저장한다. 전부 들어가거나 전부 안 들어간다:
// 실패하면 에이전트에 ack 를 보내지 않고, 에이전트가 같은 배치를 다시 보낸다.
func (s *Store) Write(ctx context.Context, events []normalizer.RuntimeEvent, obs []normalizer.ResourceObservation) (Counts, error) {
	var n Counts
	if len(events) == 0 && len(obs) == 0 {
		return n, nil
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return n, fmt.Errorf("트랜잭션 시작: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck // 커밋된 뒤의 Rollback 은 아무 일도 하지 않는다

	b := &pgx.Batch{}
	for i := range events {
		e := &events[i]
		b.Queue(upsertEvent, e.IdempotencyKey, clusterOf(e.ClusterID), e.Timestamp, orTime(e.ObservedAt, e.Timestamp),
			nullTime(e.FirstTimestamp), nullTime(e.LastTimestamp), e.Type, e.Severity,
			e.InvolvedObjectRef.Kind, e.InvolvedObjectRef.Name, e.InvolvedObjectRef.Namespace, e.InvolvedObjectRef.UID,
			e.Reason, e.Message, max64(e.Count, 1), e.ReportingComponent, e.Snapshot)
	}
	for i := range obs {
		o := &obs[i]
		owners, err := json.Marshal(o.OwnerReferences)
		if err != nil {
			return n, fmt.Errorf("소유자 참조 직렬화 (%s): %w", o.IdempotencyKey, err)
		}
		b.Queue(insertObservation, clusterOf(o.ClusterID), o.IdempotencyKey, string(o.EventType), o.UID, o.ResourceVersion,
			o.ObservedAt, o.Kind, o.Namespace, o.Name, o.Snapshot, string(o.DerivedStatus), o.StatusReason,
			owners, nullJSON(o.StatusJSON), o.Truncated)
	}
	res := tx.SendBatch(ctx, b)
	for range events {
		tag, err := res.Exec()
		if err != nil {
			res.Close() //nolint:errcheck
			return Counts{}, fmt.Errorf("이벤트 저장: %w", err)
		}
		n.Events += tag.RowsAffected()
	}
	for range obs {
		tag, err := res.Exec()
		if err != nil {
			res.Close() //nolint:errcheck
			return Counts{}, fmt.Errorf("관측 저장: %w", err)
		}
		n.Observations += tag.RowsAffected()
	}
	if err := res.Close(); err != nil {
		return Counts{}, fmt.Errorf("배치 종료: %w", err)
	}
	if jailed := quarantinedIn(obs); len(jailed) > 0 {
		tag, err := tx.Exec(ctx, quarantineEvents()+` and o.uid = any($1)`+quarantineEventsEnd, jailed)
		if err != nil {
			return Counts{}, fmt.Errorf("격리 이벤트 저장: %w", err)
		}
		n.Events += tag.RowsAffected()
	}
	if err := tx.Commit(ctx); err != nil {
		return Counts{}, fmt.Errorf("커밋: %w", err)
	}
	return n, nil
}

// Purge 는 보존 기간이 지난 행을 지우고 지운 수를 돌려준다.
// 관측은 리소스마다 가장 최근 것 하나는 남긴다: 오래 변하지 않은 리소스의 현재 상태가 사라지면 안 된다.
func (s *Store) Purge(ctx context.Context, olderThan time.Time) (Counts, error) {
	var n Counts
	tag, err := s.pool.Exec(ctx, `delete from runtime_event where ts < $1`, olderThan)
	if err != nil {
		return n, fmt.Errorf("이벤트 정리: %w", err)
	}
	n.Events = tag.RowsAffected()
	tag, err = s.pool.Exec(ctx, `
delete from resource_observation o
where o.observed_at < $1
  and exists (select 1 from resource_observation n
              where n.cluster_id = o.cluster_id and n.uid = o.uid
                and (n.observed_at, n.seq) > (o.observed_at, o.seq))`, olderThan)
	if err != nil {
		return n, fmt.Errorf("관측 정리: %w", err)
	}
	n.Observations = tag.RowsAffected()
	// 지워진 리소스는 마지막 관측(Deleted)만 남는다. 보존 기간이 지나면 그것도 지운다.
	tag, err = s.pool.Exec(ctx, `delete from resource_observation where observed_at < $1 and event_type = 'Deleted'`, olderThan)
	if err != nil {
		return n, fmt.Errorf("지워진 리소스 정리: %w", err)
	}
	n.Observations += tag.RowsAffected()
	// 처음 본 때는 남은 관측의 가장 이른 것으로 맞춘다. 마지막 관측까지 지운 리소스는 뺀다.
	if _, err := s.pool.Exec(ctx, `
delete from resource_latest c where observed_at < $1
  and not exists (select 1 from resource_observation o where o.cluster_id = c.cluster_id and o.uid = c.uid)`, olderThan); err != nil {
		return n, fmt.Errorf("마지막 관측 정리: %w", err)
	}
	if _, err := s.pool.Exec(ctx, `
update resource_latest c set first_seen = m.first_seen
  from (select o.cluster_id, o.uid, min(o.observed_at) as first_seen from resource_observation o
          join resource_latest x on x.cluster_id = o.cluster_id and x.uid = o.uid and x.first_seen < $1
         group by o.cluster_id, o.uid) m
 where c.cluster_id = m.cluster_id and c.uid = m.uid and c.first_seen <> m.first_seen`, olderThan); err != nil {
		return n, fmt.Errorf("처음 본 때 맞춤: %w", err)
	}
	if _, err := s.pool.Exec(ctx, `
delete from resource_owner w where observed_at < $1
  and not exists (select 1 from resource_observation o where o.cluster_id = w.cluster_id and o.uid = w.uid)`, olderThan); err != nil {
		return n, fmt.Errorf("소유 관계 정리: %w", err)
	}
	return n, nil
}

func clusterOf(id string) string {
	if id == "" {
		return "default"
	}
	return id
}

func nullTime(t time.Time) any {
	if t.IsZero() {
		return nil
	}
	return t
}

func orTime(t, fallback time.Time) time.Time {
	if t.IsZero() {
		return fallback
	}
	return t
}

func nullJSON(raw json.RawMessage) any {
	if len(raw) == 0 || !json.Valid(raw) {
		// 깨진 JSON 하나 때문에 배치 전체를 거절하면 에이전트가 같은 배치를 끝없이 다시 보낸다. 내용만 버린다.
		return nil
	}
	return []byte(raw)
}

func max64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

// Reconcile 은 에이전트가 보낸 "지금 살아 있는 것" 목록과 저장된 상태를 맞춘다. 주어진 종류에서, 저장된 마지막 상태가
// 살아 있는데 목록에 없는 리소스에 삭제 관측을 넣는다 (에이전트가 보지 못한 사이에 지워진 것). takenAt 이후에 관측된
// 리소스는 목록보다 새것이므로 건드리지 않는다. 삭제 시각은 알 수 없어 확인한 시각(takenAt)으로 적고 이유를 남긴다.
func (s *Store) Reconcile(ctx context.Context, cluster string, takenAt time.Time, kinds, uids []string) (int64, error) {
	if len(kinds) == 0 {
		return 0, nil
	}
	if uids == nil {
		uids = []string{}
	}
	tag, err := s.pool.Exec(ctx, `
insert into resource_observation (cluster_id, idempotency_key, event_type, uid, resource_version, observed_at,
  kind, namespace, name, snapshot, derived_status, status_reason, owner_refs, status_json, truncated)
select l.cluster_id, l.uid || '/gone', 'Deleted', l.uid, l.resource_version, $2,
  l.kind, l.namespace, l.name, true, l.derived_status, 'GoneWhileUnwatched', l.owner_refs, l.status_json - 'changedKeys' - 'changedKeysMore', l.truncated
from (select o.* from resource_latest c join resource_observation o
         on o.cluster_id = c.cluster_id and o.uid = c.uid and o.observed_at = c.observed_at and o.seq = c.seq
       where c.cluster_id = $1 and not c.deleted and o.kind = any($3)) l
where l.observed_at < $2 and not (l.uid = any($4))
on conflict do nothing`, clusterOf(cluster), takenAt, kinds, uids)
	if err != nil {
		return 0, fmt.Errorf("목록 대조: %w", err)
	}
	return tag.RowsAffected(), nil
}
