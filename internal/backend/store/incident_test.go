package store

import (
	"encoding/json"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/incident"
)

func podStatus(ready bool, restarts int, last string) json.RawMessage {
	cs := map[string]any{"name": "app", "ready": ready, "restartCount": restarts}
	if last != "" {
		cs["lastState"] = map[string]any{"terminated": map[string]any{"reason": last, "exitCode": 137}}
	}
	raw, _ := json.Marshal(map[string]any{"status": map[string]any{"containerStatuses": []any{cs}}})
	return raw
}

func TestProblemObservations(t *testing.T) {
	s, ctx := open(t)
	at := func(m int) time.Time { return t0.Add(time.Duration(m) * time.Minute) }
	var all []normalizer.ResourceObservation
	rv := 0
	add := func(uid string, m int, st normalizer.DerivedStatus, reason string, status json.RawMessage) {
		rv++
		o := obsWith(uid, fmt.Sprint(rv), normalizer.EventTypeUpdated, at(m), st, false)
		o.StatusReason, o.StatusJSON = reason, status
		all = append(all, o)
	}
	add("p", 0, normalizer.DerivedStatusHealthy, "", podStatus(true, 2, ""))  // 더 앞의 관측 → 빠짐
	add("p", 20, normalizer.DerivedStatusHealthy, "", podStatus(true, 2, "")) // 구간 바로 앞: 상태와 재시작 수의 기준
	add("p", 31, normalizer.DerivedStatusDegraded, "OOMKilled", podStatus(false, 3, "OOMKilled"))
	add("p", 32, normalizer.DerivedStatusDegraded, "OOMKilled", podStatus(true, 3, "OOMKilled")) // 준비만 바뀜
	add("q", 40, normalizer.DerivedStatusDegraded, "ContainersNotReady", podStatus(false, 0, ""))
	add("q", 40, normalizer.DerivedStatusHealthy, "", podStatus(true, 0, ""))
	if _, err := s.Write(ctx, nil, all); err != nil {
		t.Fatal(err)
	}
	got, err := s.ProblemObservations(ctx, "default", ProblemFilter{From: at(30), To: at(60)})
	if err != nil {
		t.Fatal(err)
	}
	var p []incident.Obs
	for _, o := range got {
		if o.UID == "p" {
			p = append(p, o)
		}
	}
	if slices.ContainsFunc(got, func(o incident.Obs) bool { return o.Created }) {
		t.Errorf("변경 관측은 생성이 아니다: %+v", got)
	}
	if len(p) != 3 || !p[0].At.Equal(at(20)) || p[0].Restarts != 2 || !p[2].Ready || p[1].Ready || p[2].LastReasons[0] != "OOMKilled" {
		t.Fatalf("p 의 관측 (기준 1줄 + 바뀐 2줄): %+v", p)
	}
	ss := incident.Stretches(got, at(60))
	in := incident.Group(ss, func(string) (incident.Ref, bool) { return incident.Ref{}, false })
	if len(in) != 1 || in[0].Root.UID != "p" {
		t.Fatalf("q 의 잠깐 준비 전은 장애가 아니다: %+v", in)
	}
	if r, o := in[0].Totals(); r != 1 || o != 1 {
		t.Errorf("OOM 1회: %d %d", r, o)
	}
	// 이력 권한이 없는 리소스는 보이지 않는다
	sc := scopeFor(t, stateOf(access.Grant{Permission: access.ResourceView, Scope: access.Scope{Namespace: access.Any, Resource: "pods", Name: access.Any}}), "u")
	if got, err := s.ProblemObservations(WithScope(ctx, sc), "default", ProblemFilter{From: at(30), To: at(60)}); err != nil || len(got) != 0 {
		t.Errorf("이력 권한 없음: %v %v", got, err)
	}
	ns := "other"
	if got, err := s.ProblemObservations(ctx, "default", ProblemFilter{Namespace: &ns, From: at(30), To: at(60)}); err != nil || len(got) != 0 {
		t.Errorf("다른 네임스페이스: %v %v", got, err)
	}
	if got, err := s.ProblemObservations(ctx, "default", ProblemFilter{UIDs: []string{"q"}, From: at(30), To: at(60)}); err != nil || len(got) != 2 {
		t.Errorf("uid 로 좁히기: %v %v", got, err)
	}
}

func TestCreations(t *testing.T) {
	s, ctx := open(t)
	made := obsWith("made", "1", normalizer.EventTypeCreated, t0.Add(time.Minute), normalizer.DerivedStatusPending, false)
	made.StatusReason = "Pending"
	snap := obsWith("snap", "2", normalizer.EventTypeCreated, t0.Add(time.Minute), normalizer.DerivedStatusPending, true) // 에이전트가 다시 뜨며 보낸 현재 상태
	upd := obsWith("upd", "3", normalizer.EventTypeUpdated, t0.Add(time.Minute), normalizer.DerivedStatusPending, false)
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{made, snap, upd}); err != nil {
		t.Fatal(err)
	}
	got, err := s.Creations(ctx, "default", t0, t0.Add(time.Hour), 10)
	if err != nil || len(got) != 1 || got[0].UID != "made" || !got[0].At.Equal(t0.Add(time.Minute)) {
		t.Fatalf("새로 만들어진 것만: %+v %v", got, err)
	}
	obs, err := s.ProblemObservations(ctx, "default", ProblemFilter{UIDs: []string{"made", "snap"}, From: t0, To: t0.Add(time.Hour)})
	if err != nil || len(obs) != 2 {
		t.Fatalf("관측: %+v %v", obs, err)
	}
	for _, o := range obs {
		if o.Created != (o.UID == "made") {
			t.Errorf("생성 표시: %+v", o)
		}
	}
}

func TestWarnings(t *testing.T) {
	s, ctx := open(t)
	e1 := event("e1", 3, t0.Add(time.Minute))
	e1.Reason, e1.Message = "FailedMount", "MountVolume.SetUp failed"
	e2 := event("e2", 1, t0.Add(2*time.Minute))
	e2.Reason, e2.Message = "FailedMount", "timed out waiting"
	if _, err := s.Write(ctx, []normalizer.RuntimeEvent{e1, e2, event("old", 1, t0.Add(-time.Hour))}, nil); err != nil {
		t.Fatal(err)
	}
	got, err := s.Warnings(ctx, "default", []string{"pod-1"}, t0, t0.Add(10*time.Minute))
	if err != nil || len(got) != 1 || got[0].Count != 4 || got[0].Message != "timed out waiting" || got[0].Reason != "FailedMount" {
		t.Fatalf("이유별로 합치고 최근 메시지: %+v %v", got, err)
	}
	// Unhealthy 는 검사 종류별로 따로 센다.
	u1 := event("u1", 4, t0.Add(3*time.Minute))
	u1.Reason, u1.Message = "Unhealthy", "Readiness probe failed: HTTP probe failed with statuscode: 503"
	u2 := event("u2", 2, t0.Add(4*time.Minute))
	u2.Reason, u2.Message = "Unhealthy", "Liveness probe failed: timeout"
	if _, err := s.Write(ctx, []normalizer.RuntimeEvent{u1, u2}, nil); err != nil {
		t.Fatal(err)
	}
	got, err = s.Warnings(ctx, "default", []string{"pod-1"}, t0, t0.Add(10*time.Minute))
	probes := map[string]int64{}
	for _, w := range got {
		if w.Reason == "Unhealthy" {
			probes[w.Probe] = w.Count
		}
	}
	if err != nil || probes["readiness"] != 4 || probes["liveness"] != 2 || len(probes) != 2 {
		t.Fatalf("검사 종류별: %+v %v", got, err)
	}
}

func TestSubtree(t *testing.T) {
	s, ctx := open(t)
	at := func(m int) time.Time { return t0.Add(time.Duration(m) * time.Minute) }
	dep := obsWith("dep", "1", normalizer.EventTypeCreated, at(0), normalizer.DerivedStatusHealthy, false)
	dep.Kind, dep.OwnerReferences = "Deployment", nil
	rs := obsWith("rs-1", "1", normalizer.EventTypeCreated, at(1), normalizer.DerivedStatusHealthy, false)
	rs.Kind, rs.OwnerReferences = "ReplicaSet", []normalizer.OwnerRef{{Kind: "Deployment", Name: "dep", UID: "dep", Controller: true}}
	pod := obsWith("p1", "1", normalizer.EventTypeCreated, at(2), normalizer.DerivedStatusHealthy, false)
	pod2 := obsWith("p1", "2", normalizer.EventTypeUpdated, at(40), normalizer.DerivedStatusError, false)
	for _, o := range []*normalizer.ResourceObservation{&pod, &pod2} {
		o.OwnerReferences = []normalizer.OwnerRef{{Kind: "ReplicaSet", Name: "rs-1", UID: "rs-1", Controller: true}}
	}
	// 격리: 라벨을 떼자 ReplicaSet 이 놓아 지금은 소유자가 없다. 구간 안에서는 하위였으므로 넣는다.
	q1 := obsWith("q", "1", normalizer.EventTypeUpdated, at(35), normalizer.DerivedStatusError, false)
	q1.OwnerReferences = []normalizer.OwnerRef{{Kind: "ReplicaSet", Name: "rs-1", UID: "rs-1", Controller: true}}
	q2 := obsWith("q", "2", normalizer.EventTypeUpdated, at(36), normalizer.DerivedStatusError, false)
	q2.OwnerReferences = nil
	// 오래 떠 있던 Pod: 소유자가 있던 마지막 관측은 구간 앞, 구간 안에서 격리로 소유자를 잃었다.
	old1 := obsWith("old", "1", normalizer.EventTypeCreated, at(3), normalizer.DerivedStatusHealthy, false)
	old1.OwnerReferences = []normalizer.OwnerRef{{Kind: "ReplicaSet", Name: "rs-1", UID: "rs-1", Controller: true}}
	old2 := obsWith("old", "2", normalizer.EventTypeUpdated, at(45), normalizer.DerivedStatusError, false)
	old2.OwnerReferences = nil
	other := obsWith("x", "1", normalizer.EventTypeCreated, at(41), normalizer.DerivedStatusHealthy, false)
	other.OwnerReferences = nil
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{dep, rs, pod, pod2, q1, q2, old1, old2, other}); err != nil {
		t.Fatal(err)
	}
	rows, more, err := s.Subtree(ctx, "default", "dep", at(30), at(60))
	if err != nil || more {
		t.Fatal(err, more)
	}
	var got []string
	for _, r := range rows {
		got = append(got, r.UID+"@"+r.ObservedAt.Sub(t0).String())
	}
	want := []string{"dep@0s", "old@3m0s", "old@45m0s", "p1@2m0s", "p1@40m0s", "q@35m0s", "q@36m0s", "rs-1@1m0s"}
	if len(got) != len(want) {
		t.Fatalf("구간 앞의 마지막 관측과 구간 안의 관측, 하위만: %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("%v", got)
		}
	}
}
