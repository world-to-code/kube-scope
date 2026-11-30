package store

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
)

// 실제 PostgreSQL 이 필요하다. KUBESCOPE_TEST_DSN 이 없으면 건너뛴다 (CI 는 서비스 컨테이너로 준다).
// 시험마다 스키마를 새로 만들어 서로 섞이지 않게 한다.
func open(t *testing.T) (*Store, context.Context) {
	t.Helper()
	dsn := os.Getenv("KUBESCOPE_TEST_DSN")
	if dsn == "" {
		t.Skip("KUBESCOPE_TEST_DSN 없음")
	}
	ctx := context.Background()
	schema := fmt.Sprintf("t_%d", time.Now().UnixNano())
	admin, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, "create schema "+schema); err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	s, err := Open(ctx, u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		s.Close()
		admin.Exec(ctx, "drop schema "+schema+" cascade") //nolint:errcheck
		admin.Close(ctx)                                  //nolint:errcheck
	})
	return s, ctx
}

var t0 = time.Date(2026, 11, 30, 9, 0, 0, 0, time.UTC)

func event(id string, count int64, ts time.Time) normalizer.RuntimeEvent {
	return normalizer.RuntimeEvent{IdempotencyKey: id, ClusterID: "default", Timestamp: ts, ObservedAt: ts, LastTimestamp: ts,
		InvolvedObjectRef: normalizer.ObjectRef{Kind: "Pod", Namespace: "demo", Name: "web-1", UID: "pod-1"},
		Reason:            "BackOff", Message: fmt.Sprintf("count %d", count), Type: "Warning", Severity: "WARN", Count: count}
}

func obs(uid, rv string, et normalizer.EventType, at time.Time) normalizer.ResourceObservation {
	return normalizer.ResourceObservation{ClusterID: "default", UID: uid, Kind: "Pod", Namespace: "demo", Name: "web-" + uid,
		ResourceVersion: rv, ObservedAt: at, EventType: et, IdempotencyKey: uid + "/" + rv, DerivedStatus: normalizer.DerivedStatusHealthy,
		OwnerReferences: []normalizer.OwnerRef{{Kind: "ReplicaSet", Name: "web", UID: "rs-1"}}, StatusJSON: json.RawMessage(`{"phase":"Running"}`)}
}

func count(t *testing.T, s *Store, ctx context.Context, table string) int {
	t.Helper()
	var n int
	if err := s.pool.QueryRow(ctx, "select count(*) from "+table).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestMigrateTwice(t *testing.T) {
	s, ctx := open(t)
	if err := s.Migrate(ctx); err != nil {
		t.Fatalf("스키마를 두 번 적용해도 돼야 한다: %v", err)
	}
}

// 에이전트가 같은 배치를 다시 보내도 행이 늘지 않는다 (재연결, 재시작 뒤의 스냅샷).
func TestSameBatchTwice(t *testing.T) {
	s, ctx := open(t)
	ev := []normalizer.RuntimeEvent{event("ev-1", 1, t0)}
	ob := []normalizer.ResourceObservation{obs("pod-1", "10", normalizer.EventTypeCreated, t0)}
	n, err := s.Write(ctx, ev, ob)
	if err != nil || n.Events != 1 || n.Observations != 1 {
		t.Fatalf("첫 저장: %+v %v", n, err)
	}
	n, err = s.Write(ctx, ev, ob)
	if err != nil || n.Events != 0 || n.Observations != 0 {
		t.Fatalf("같은 배치는 0건이어야 한다: %+v %v", n, err)
	}
	if count(t, s, ctx, "runtime_event") != 1 || count(t, s, ctx, "resource_observation") != 1 {
		t.Fatal("행이 늘었다")
	}
}

// 같은 Event 가 반복되면 한 행의 count 와 시각이 오른다. 늦게 도착한 옛 값은 덮어쓰지 않는다.
func TestEventCountBump(t *testing.T) {
	s, ctx := open(t)
	for _, e := range []normalizer.RuntimeEvent{event("ev-1", 1, t0), event("ev-1", 5, t0.Add(5*time.Minute)), event("ev-1", 3, t0.Add(2*time.Minute))} {
		if _, err := s.Write(ctx, []normalizer.RuntimeEvent{e}, nil); err != nil {
			t.Fatal(err)
		}
	}
	var n int64
	var ts time.Time
	var msg string
	if err := s.pool.QueryRow(ctx, "select count, ts, message from runtime_event where id = 'ev-1'").Scan(&n, &ts, &msg); err != nil {
		t.Fatal(err)
	}
	if n != 5 || !ts.Equal(t0.Add(5*time.Minute)) || msg != "count 5" {
		t.Fatalf("count=%d ts=%s message=%q", n, ts, msg)
	}
	if count(t, s, ctx, "runtime_event") != 1 {
		t.Fatal("같은 Event 가 여러 행이 됐다")
	}
}

// 삭제 관측은 마지막 수정과 resourceVersion 이 같아도 따로 남는다.
func TestDeleteWithSameResourceVersion(t *testing.T) {
	s, ctx := open(t)
	n, err := s.Write(ctx, nil, []normalizer.ResourceObservation{
		obs("pod-1", "10", normalizer.EventTypeUpdated, t0), obs("pod-1", "10", normalizer.EventTypeDeleted, t0.Add(time.Minute))})
	if err != nil || n.Observations != 2 {
		t.Fatalf("%+v %v", n, err)
	}
}

// 한 레코드가 실패하면 배치 전체가 들어가지 않는다 (ack 를 안 보내고 에이전트가 다시 보낸다).
func TestBatchIsAtomic(t *testing.T) {
	s, ctx := open(t)
	bad := obs("pod-2", "1", normalizer.EventTypeCreated, t0)
	bad.Name = "nul\x00byte" // PostgreSQL 의 text 는 NUL 을 받지 않는다
	if _, err := s.Write(ctx, []normalizer.RuntimeEvent{event("ev-1", 1, t0)}, []normalizer.ResourceObservation{obs("pod-1", "1", normalizer.EventTypeCreated, t0), bad}); err == nil {
		t.Fatal("저장할 수 없는 레코드는 오류여야 한다")
	}
	if count(t, s, ctx, "runtime_event") != 0 || count(t, s, ctx, "resource_observation") != 0 {
		t.Fatal("실패한 배치의 일부가 남았다")
	}
}

// 깨진 status_json 은 배치를 막지 않는다: 그 레코드의 내용만 버리고 저장한다 (거절하면 에이전트가 같은 배치를 끝없이 다시 보낸다).
func TestBrokenStatusJSONIsDropped(t *testing.T) {
	s, ctx := open(t)
	bad := obs("pod-2", "1", normalizer.EventTypeCreated, t0)
	bad.StatusJSON = json.RawMessage(`{broken`)
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{obs("pod-1", "1", normalizer.EventTypeCreated, t0), bad}); err != nil {
		t.Fatal(err)
	}
	r, err := s.ResourceAt(ctx, "default", "pod-2", t0)
	if err != nil || len(r.StatusJSON) != 0 || count(t, s, ctx, "resource_observation") != 2 {
		t.Fatalf("%q %v", r.StatusJSON, err)
	}
}

func TestDefaultsForMissingFields(t *testing.T) {
	s, ctx := open(t)
	e := event("ev-1", 0, t0)
	e.ClusterID, e.ObservedAt, e.LastTimestamp = "", time.Time{}, time.Time{}
	o := obs("pod-1", "1", normalizer.EventTypeCreated, t0)
	o.ClusterID, o.StatusJSON, o.OwnerReferences = "", nil, nil
	if _, err := s.Write(ctx, []normalizer.RuntimeEvent{e}, []normalizer.ResourceObservation{o}); err != nil {
		t.Fatal(err)
	}
	var cluster string
	var n int64
	var last *time.Time
	if err := s.pool.QueryRow(ctx, "select cluster_id, count, last_ts from runtime_event").Scan(&cluster, &n, &last); err != nil {
		t.Fatal(err)
	}
	if cluster != "default" || n != 1 || last != nil {
		t.Fatalf("cluster=%q count=%d last=%v", cluster, n, last)
	}
}

// 보존 기간 정리: 오래된 것은 지우되, 살아 있는 리소스의 가장 최근 관측은 오래됐어도 남긴다.
func TestPurge(t *testing.T) {
	s, ctx := open(t)
	old, recent := t0.Add(-10*24*time.Hour), t0
	_, err := s.Write(ctx,
		[]normalizer.RuntimeEvent{event("old", 1, old), event("new", 1, recent)},
		[]normalizer.ResourceObservation{
			obs("quiet", "1", normalizer.EventTypeCreated, old), // 오래 변하지 않은 리소스: 남는다
			obs("busy", "1", normalizer.EventTypeCreated, old),  // 뒤에 새 관측이 있다: 지운다
			obs("busy", "2", normalizer.EventTypeUpdated, recent),
			obs("gone", "1", normalizer.EventTypeCreated, old), // 오래전에 지워진 리소스: 전부 지운다
			obs("gone", "1", normalizer.EventTypeDeleted, old.Add(time.Minute)),
		})
	if err != nil {
		t.Fatal(err)
	}
	n, err := s.Purge(ctx, t0.Add(-7*24*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if n.Events != 1 || n.Observations != 3 {
		t.Fatalf("지운 수가 다르다: %+v", n)
	}
	rows, err := s.pool.Query(ctx, "select uid || '/' || resource_version from resource_observation order by 1")
	if err != nil {
		t.Fatal(err)
	}
	left, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(left) != "[busy/2 quiet/1]" {
		t.Fatalf("남은 관측: %v", left)
	}
}

// 에이전트가 다시 뜨면 현재 상태를 Created(스냅샷)로 다시 보낸다. 같은 resourceVersion 을 이미 받았으면 행이 늘지 않는다.
// (11-30 클러스터에서 에이전트를 재시작했더니 종류만 다른 중복 행이 생겨 찾았다.)
func TestSnapshotAfterRestartIsNotDuplicated(t *testing.T) {
	s, ctx := open(t)
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{obs("pod-1", "10", normalizer.EventTypeUpdated, t0)}); err != nil {
		t.Fatal(err)
	}
	snap := obs("pod-1", "10", normalizer.EventTypeCreated, t0.Add(time.Hour))
	snap.Snapshot = true
	n, err := s.Write(ctx, nil, []normalizer.ResourceObservation{snap})
	if err != nil || n.Observations != 0 {
		t.Fatalf("같은 resourceVersion 의 스냅샷은 0건이어야 한다: %+v %v", n, err)
	}
}

// 예전 키로 만들어진 표(종류가 키에 들어 있어 중복이 있는 상태)를 새 스키마가 정리한다.
func TestMigrateFromOldKey(t *testing.T) {
	s, ctx := open(t)
	for _, q := range []string{
		"drop index resource_observation_key",
		"alter table resource_observation add primary key (cluster_id, idempotency_key, event_type)",
		`insert into resource_observation (idempotency_key, event_type, uid, observed_at, kind, name) values
		   ('pod-1/10','Updated','pod-1',now(),'Pod','a'), ('pod-1/10','Created','pod-1',now(),'Pod','a'), ('pod-1/10','Deleted','pod-1',now(),'Pod','a')`,
	} {
		if _, err := s.pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	rows, err := s.pool.Query(ctx, "select event_type from resource_observation order by seq")
	if err != nil {
		t.Fatal(err)
	}
	left, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(left) != "[Updated Deleted]" {
		t.Fatalf("남은 행: %v", left)
	}
}

// 에이전트가 보지 못한 사이에 지워진 리소스: 살아 있는 목록에 없으면 삭제로 기록한다.
// 목록보다 나중에 관측된 것, 대조하지 않는 종류, 이미 지워진 것은 건드리지 않는다. 다시 해도 한 번만 기록된다.
func TestReconcileMarksMissingAsDeleted(t *testing.T) {
	s, ctx := open(t)
	taken := t0.Add(10 * time.Minute)
	late := obs("pod-late", "1", normalizer.EventTypeCreated, taken.Add(time.Second))
	cm := obs("cm-1", "1", normalizer.EventTypeCreated, t0)
	cm.Kind = "ConfigMap"
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{
		obs("pod-live", "1", normalizer.EventTypeCreated, t0), obs("pod-gone", "1", normalizer.EventTypeCreated, t0),
		obs("pod-del", "1", normalizer.EventTypeCreated, t0), obs("pod-del", "2", normalizer.EventTypeDeleted, t0.Add(time.Minute)),
		late, cm,
	}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		n, err := s.Reconcile(ctx, "", taken, []string{"Pod"}, []string{"pod-live"})
		if want := int64(1 - i); err != nil || n != want {
			t.Fatalf("%d번째: %d건, %v", i+1, n, err)
		}
	}
	rows, err := s.StateAt(ctx, "default", taken.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	alive := map[string]bool{}
	for _, r := range rows {
		alive[r.UID] = true
	}
	if !alive["pod-live"] || !alive["pod-late"] || !alive["cm-1"] || alive["pod-gone"] || alive["pod-del"] {
		t.Fatalf("%v", alive)
	}
	if before, _ := s.StateAt(ctx, "default", taken.Add(-time.Second)); len(before) != 3 { // 확인한 시각 전에는 살아 있던 것으로 남는다
		t.Fatalf("확인 전 상태 %d", len(before))
	}
	r, err := s.ResourceAt(ctx, "default", "pod-gone", taken)
	if err != nil || !r.Deleted || r.Reason != "GoneWhileUnwatched" {
		t.Fatalf("%+v %v", r, err)
	}
}
