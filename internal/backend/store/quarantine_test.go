package store

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
)

func TestQuarantines(t *testing.T) {
	s, ctx := open(t)
	at := func(m int) time.Time { return t0.Add(time.Duration(m) * time.Minute) }
	const held = `{"meta":{"labels":{"kubescope.io/quarantine":"true"},"annotations":{"kubescope.io/reason":"웹셸"}},"status":{"phase":"Running"}}`
	pod := func(uid, ns, rv string, et normalizer.EventType, m int, status string, owner bool) normalizer.ResourceObservation {
		o := obs(uid, rv, et, at(m))
		o.Namespace, o.StatusJSON, o.OwnerReferences = ns, json.RawMessage(status), nil
		if owner {
			o.OwnerReferences = []normalizer.OwnerRef{{APIVersion: "apps/v1", Kind: "ReplicaSet", Name: "web-7c9", UID: "rs-1", Controller: true}}
		}
		return o
	}
	rs := obs("rs-1", "1", normalizer.EventTypeCreated, at(0))
	rs.Kind, rs.Name, rs.OwnerReferences = "ReplicaSet", "web-7c9", []normalizer.OwnerRef{{APIVersion: "apps/v1", Kind: "Deployment", Name: "web", UID: "dep-1", Controller: true}}
	plain := `{"meta":{"labels":{"app.kubernetes.io/name":"web"}},"status":{"phase":"Running"}}`
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{
		rs,
		pod("q1", "demo", "1", normalizer.EventTypeCreated, 0, plain, true),
		pod("q1", "demo", "2", normalizer.EventTypeUpdated, 5, held, false), // 격리하면 ReplicaSet 이 놓아 준다
		pod("q2", "demo", "1", normalizer.EventTypeUpdated, 3, held, false),
		pod("q2", "demo", "2", normalizer.EventTypeDeleted, 8, held, false),
		pod("n1", "demo", "1", normalizer.EventTypeCreated, 1, plain, true),
		pod("o1", "other", "1", normalizer.EventTypeUpdated, 2, held, false),
	}); err != nil {
		t.Fatal(err)
	}
	// 지운 사람: 지워진 시각 바로 앞의 KubeScope 리소스 삭제 기록 (다른 파드·거부된 것·한참 전 것은 아니다)
	for _, a := range []struct {
		m       int
		uid     string
		outcome string
	}{{7, "q2", "allowed"}, {7, "q1", "allowed"}, {6, "q2", "denied"}, {-30, "q2", "allowed"}} {
		if _, err := s.pool.Exec(ctx, `insert into audit_log (ts, actor_id, actor, action, target, outcome, detail) values ($1, 'u', $2, 'resource.delete', 'demo/x', $3, jsonb_build_object('uid', $4::text, 'phase', 'done'))`,
			at(a.m), fmt.Sprintf("관리자-%d", a.m), a.outcome, a.uid); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.Quarantines(ctx, "default", nil, at(-60), at(10), 10)
	if err != nil {
		t.Fatal(err)
	}
	if got[0].DeletedVia != "관리자-7 (KubeScope 에서 삭제)" || got[1].DeletedVia != "" {
		t.Errorf("지운 사람: %q / %q", got[0].DeletedVia, got[1].DeletedVia)
	}
	if len(got) != 3 || got[0].Pod.UID != "q2" || got[1].Pod.UID != "q1" || got[2].Pod.UID != "o1" {
		t.Fatalf("순서·대상: %+v", got)
	}
	if !got[0].Last.Deleted || got[1].Last.Deleted {
		t.Errorf("지워짐: %+v / %+v", got[0].Last, got[1].Last)
	}
	if o, w := got[1].Owner, got[1].Workload; o == nil || o.UID != "rs-1" || w == nil || w.UID != "dep-1" || w.Kind != "Deployment" {
		t.Errorf("격리 전 소유자: %+v %+v", o, w)
	}
	// 그 시각에는 아직 격리되지 않았다
	if got, _ := s.Quarantines(ctx, "default", nil, at(-60), at(4), 10); len(got) != 2 || got[0].Pod.UID != "q2" || got[0].Last.Deleted {
		t.Errorf("4분: %+v", got)
	}
	// 네임스페이스와 권한 범위
	ns := "other"
	if got, _ := s.Quarantines(ctx, "default", &ns, at(-60), at(10), 10); len(got) != 1 || got[0].Pod.UID != "o1" {
		t.Errorf("네임스페이스: %+v", got)
	}
	sc, err := NewScope([]Grant{{Resource: "pods", Kind: "Pod", Namespaces: []string{"demo"}}})
	if err != nil {
		t.Fatal(err)
	}
	if got, err := s.Quarantines(WithScope(ctx, sc), "default", nil, at(-60), at(10), 10); err != nil || len(got) != 2 {
		t.Errorf("demo 만 볼 때: %+v %v", got, err)
	}
	if ok, err := s.Allowed(WithScope(ctx, sc), "default", "q1", Logs); err != nil || ok {
		t.Errorf("쿠버네티스 권한에는 로그가 없다: %v %v", ok, err)
	}
	if ok, err := s.Allowed(ctx, "default", "q1", Logs); err != nil || !ok {
		t.Errorf("제한 없음: %v %v", ok, err)
	}
	none, _ := NewScope(nil)
	if got, err := s.Quarantines(WithScope(ctx, none), "default", nil, at(-60), at(10), 10); err != nil || len(got) != 0 {
		t.Errorf("권한 없음: %+v %v", got, err)
	}
}

// 격리 라벨이 처음 보인 관측에서 파드마다 경고 이벤트 하나. 다시 받아도, 다시 시작해도 하나. 어노테이션이 이상해도 수집은 멈추지 않는다.
func TestQuarantineEvents(t *testing.T) {
	s, ctx := open(t)
	jail := func(uid, rv, at string, ts time.Time) normalizer.ResourceObservation {
		o := obs(uid, rv, normalizer.EventTypeUpdated, ts)
		o.OwnerReferences = nil
		o.StatusJSON = json.RawMessage(`{"meta":{"labels":{"` + QuarantineLabel + `":"true"},"annotations":{"` + quarantineAt + `":"` + at + `","` + quarantineReason + `":"DemoCompromiseBlocked"}}}`)
		return o
	}
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{obs("a", "1", normalizer.EventTypeCreated, t0), jail("a", "2", "2026-11-30T09:00:30.123Z", t0.Add(time.Minute))}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{jail("a", "3", "2026-11-30T09:00:30.123Z", t0.Add(2*time.Minute)), jail("b", "1", "not-a-time", t0)}); err != nil {
		t.Fatal(err)
	}
	if err := s.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	evs, err := s.Events(ctx, "default", EventFilter{From: t0.Add(-time.Hour), To: t0.Add(time.Hour), Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(evs) != 2 {
		t.Fatalf("격리 이벤트: %+v", evs)
	}
	for _, e := range evs {
		if e.Reason != "Quarantined" || e.Severity != "WARN" || !strings.Contains(e.Message, "DemoCompromiseBlocked") {
			t.Errorf("%+v", e)
		}
		if e.UID == "a" && !e.TS.Equal(time.Date(2026, 11, 30, 9, 0, 30, 123e6, time.UTC)) {
			t.Errorf("격리 시각: %v", e.TS)
		}
		if e.UID == "b" && !e.TS.Equal(t0) {
			t.Errorf("이상한 시각은 관측 시각으로: %v", e.TS)
		}
	}
	// 예전 에이전트가 정상으로 적은 격리 관측은 오류(Quarantined)로, 격리 전 관측과 지워지는 중은 그대로
	if _, err := s.pool.Exec(ctx, `update resource_observation set derived_status = 'healthy', status_reason = '' where uid = 'a'`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.pool.Exec(ctx, `update resource_observation set derived_status = 'terminating', status_reason = '' where uid = 'b'`); err != nil {
		t.Fatal(err)
	}
	if err := s.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	rows, err := s.pool.Query(ctx, `select uid || '/' || resource_version || '=' || derived_status || ':' || status_reason from resource_observation order by uid, resource_version`)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"a/1=healthy:", "a/2=error:Quarantined", "a/3=error:Quarantined", "b/1=terminating:"}; !slices.Equal(got, want) {
		t.Errorf("상태 고치기: %v", got)
	}
}

func TestSetQuarantineLabel(t *testing.T) {
	t.Cleanup(func() { _ = SetQuarantineLabel("") })
	for _, bad := range []string{"quarantine", "x/y'; drop table z; --", "Sec.io/q", "a/b/c", "/q", "sec.io/"} {
		if err := SetQuarantineLabel(bad); err == nil {
			t.Errorf("%q 를 받았다", bad)
		}
	}
	if QuarantineLabel != DefaultQuarantineLabel {
		t.Fatalf("틀린 값이 라벨을 바꿨다: %s", QuarantineLabel)
	}
	// 예전 판이 해시 없이 만든 색인을 schema.sql 이 그 라벨의 해시 이름으로 바꾼다: Migrate 가 만들 이름과 같아야 한다
	if err := SetQuarantineLabel("security.kube-chatops/quarantine"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(quarantineIndex(), "resource_observation_quarantine_8ffba2b8 ") || !strings.Contains(schemaSQL, "rename to resource_observation_quarantine_8ffba2b8;") {
		t.Errorf("schema.sql 의 예전 색인 이름이 Migrate 의 이름과 다르다: %.80s", quarantineIndex())
	}
	if err := SetQuarantineLabel("sec.example.io/isolated"); err != nil {
		t.Fatal(err)
	}
	reason, at, original := QuarantineAnnotations()
	if reason != "sec.example.io/reason" || at != "sec.example.io/quarantined-at" || original != "sec.example.io/original-labels" {
		t.Errorf("어노테이션: %s %s %s", reason, at, original)
	}
	for _, q := range []string{hasQuarantine(), quarantineEvents(), quarantineStatusFix(), quarantineIndex()} {
		if !strings.Contains(q, "sec.example.io/") || strings.Contains(q, DefaultQuarantineLabel) {
			t.Errorf("바꾼 라벨이 문장에 반영되지 않았다: %.80s", q)
		}
	}
}
