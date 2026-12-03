package store

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
)

func TestQuarantines(t *testing.T) {
	s, ctx := open(t)
	at := func(m int) time.Time { return t0.Add(time.Duration(m) * time.Minute) }
	const held = `{"meta":{"labels":{"security.kube-chatops/quarantine":"true"},"annotations":{"security.kube-chatops/reason":"웹셸"}},"status":{"phase":"Running"}}`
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
	got, err := s.Quarantines(ctx, "default", nil, at(-60), at(10), 10)
	if err != nil {
		t.Fatal(err)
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
