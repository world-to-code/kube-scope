package incident

import (
	"testing"
	"time"
)

var t0 = time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)

func at(min float64) time.Time { return t0.Add(time.Duration(min * float64(time.Minute))) }

func pod(uid string, min float64, status, reason string, ready bool, restarts int64, last ...string) Obs {
	return Obs{UID: uid, Kind: "Pod", Namespace: "demo", Name: uid, At: at(min), Status: status, Reason: reason, Ready: ready, Restarts: restarts, LastReasons: last}
}

func TestRolloutNoiseIsNotAnIncident(t *testing.T) {
	obs := []Obs{
		// 새 Pod: 30초 동안 준비 전, 그다음 정상
		pod("new", 0, "pending", "Pending", false, 0),
		pod("new", 0.2, "degraded", "ContainersNotReady", false, 0),
		pod("new", 0.5, "healthy", "", true, 0),
		// 예전 Pod: 지워지는 중 → 삭제
		pod("old", 0, "healthy", "", true, 0),
		pod("old", 0.6, "terminating", "Terminating", false, 0),
		{UID: "old", Kind: "Pod", At: at(0.7), Deleted: true, Status: "terminating"},
		// 새 ReplicaSet: 쓸 수 있는 Pod 이 30초 동안 없음
		{UID: "rs", Kind: "ReplicaSet", At: at(0), Status: "error", Reason: "NoAvailableReplicas"},
		{UID: "rs", Kind: "ReplicaSet", At: at(0.5), Status: "healthy"},
	}
	ss := Stretches(obs, at(60))
	if len(ss) != 2 {
		t.Fatalf("구간 2개(new, rs)여야 한다: %+v", ss)
	}
	for _, s := range ss {
		if s.Significant() {
			t.Errorf("배포 중 잠깐의 전환은 장애가 아니다: %+v", s)
		}
	}
	if got := Group(ss, func(string) (Ref, bool) { return Ref{UID: "deploy"}, true }); len(got) != 0 {
		t.Errorf("장애가 없어야 한다: %+v", got)
	}
}

func TestLongNotReadyIsAnIncident(t *testing.T) {
	ss := Stretches([]Obs{
		pod("p", 0, "degraded", "ContainersNotReady", false, 0),
		pod("p", 7, "healthy", "", true, 0),
	}, at(60))
	if len(ss) != 1 || !ss[0].Significant() || ss[0].End != at(7) {
		t.Fatalf("7분 이어진 준비 전은 장애다: %+v", ss)
	}
	in := Group(ss, func(string) (Ref, bool) { return Ref{}, false })
	if len(in) != 1 || in[0].Severe() || in[0].Root.UID != "p" {
		t.Fatalf("root 를 모르면 자신, 저하는 경고: %+v", in)
	}
}

func TestOOMCountsRestartsAndEndsWhenReady(t *testing.T) {
	obs := []Obs{
		pod("p", -30, "healthy", "", true, 2), // 구간 앞의 기준
		pod("p", 1, "degraded", "OOMKilled", false, 3, "OOMKilled"),
		pod("p", 1.2, "degraded", "OOMKilled", true, 3, "OOMKilled"), // 다시 떠서 준비됨 → 끝
		// 다시 볼 틈 없이 재시작만 보인 경우
		pod("p", 20, "degraded", "OOMKilled", true, 4, "OOMKilled"),
	}
	ss := Stretches(obs, at(60))
	if len(ss) != 2 {
		t.Fatalf("구간 2개: %+v", ss)
	}
	if ss[0].OOMKills != 1 || ss[0].End != at(1.2) || ss[0].Open {
		t.Errorf("첫 OOM: %+v", ss[0])
	}
	if ss[1].Start != at(20) || ss[1].End != at(20) || ss[1].OOMKills != 1 || !ss[1].Significant() {
		t.Errorf("재시작 순간: %+v", ss[1])
	}
	in := Group(ss, func(string) (Ref, bool) { return Ref{UID: "d", Kind: "Deployment"}, true })
	if len(in) != 2 {
		t.Fatalf("19분 떨어진 두 OOM 은 따로: %+v", in)
	}
	if r, o := in[0].Totals(); r != 1 || o != 1 || !in[0].Severe() || in[0].Reasons()[0].Reason != "OOMKilled" {
		t.Errorf("늦은 것이 먼저, OOM 1회: %+v", in[0])
	}
}

func TestCrashLoopOngoingMergesWithinGap(t *testing.T) {
	obs := []Obs{
		pod("a", 0, "healthy", "", true, 0),
		pod("a", 1, "error", "CrashLoopBackOff", false, 1),
		pod("a", 2, "error", "CrashLoopBackOff", false, 2),
		pod("b", 5, "error", "CrashLoopBackOff", false, 0),
		{UID: "n", Kind: "Node", Name: "n", At: at(3), Status: "error", Reason: "NodeNotReady"},
	}
	ss := Stretches(obs, at(30))
	roots := map[string]Ref{"a": {UID: "d"}, "b": {UID: "d"}}
	in := Group(ss, func(uid string) (Ref, bool) { r, ok := roots[uid]; return r, ok })
	if len(in) != 2 {
		t.Fatalf("Deployment 하나와 Node 하나: %+v", in)
	}
	var d Incident
	for _, x := range in {
		if x.Root.UID == "d" {
			d = x
		}
	}
	if !d.Open || d.Start != at(1) || d.End != at(30) || len(d.Stretches) != 2 {
		t.Errorf("진행 중인 크래시 루프: %+v", d)
	}
	if r, _ := d.Totals(); r != 2 {
		t.Errorf("재시작 2회: %d", r)
	}
	if rs := d.Reasons(); rs[0].Reason != "CrashLoopBackOff" || rs[0].Resources != 2 {
		t.Errorf("대표 이유: %+v", rs)
	}
}

func TestFind(t *testing.T) {
	ss := Stretches([]Obs{pod("p", 0, "degraded", "ContainersNotReady", false, 0), pod("p", 0.5, "healthy", "", true, 0)}, at(10))
	if s, ok := Find(ss, "p", at(0.5)); !ok || s.Significant() {
		t.Errorf("회복한 순간도 그 구간에 든다: %+v %v", s, ok)
	}
	if _, ok := Find(ss, "p", at(1)); ok {
		t.Error("구간 밖")
	}
}

// 새 Pod 는 뜨는 데 10분까지 기다린다. 한 번 준비된 뒤의 준비 안 됨은 5분이다.
func TestNewPodGetsLonger(t *testing.T) {
	born := pod("new", 0, "pending", "Pending", false, 0)
	born.Created = true
	stuck := pod("stuck", 0, "pending", "Pending", false, 0)
	stuck.Created = true
	crash := pod("crash", 0, "pending", "Pending", false, 0)
	crash.Created = true
	ss := Stretches([]Obs{
		born, pod("new", 8, "healthy", "", true, 0), pod("new", 20, "degraded", "ContainersNotReady", false, 0), pod("new", 27, "healthy", "", true, 0),
		stuck, pod("stuck", 11, "healthy", "", true, 0),
		crash, pod("crash", 1, "error", "CrashLoopBackOff", false, 2),
	}, at(30))
	want := []struct {
		uid              string
		new, significant bool
	}{{"new", true, false}, {"new", false, true}, {"stuck", true, true}, {"crash", true, true}}
	if len(ss) != len(want) {
		t.Fatalf("구간 %d개: %+v", len(ss), ss)
	}
	for i, w := range want {
		if ss[i].UID != w.uid || ss[i].New != w.new || ss[i].Significant() != w.significant {
			t.Errorf("%d: %+v 장애=%v, 기대 %+v", i, ss[i], ss[i].Significant(), w)
		}
	}
}

func TestNotIncidents(t *testing.T) {
	ss := Stretches([]Obs{
		{UID: "pv", Kind: "PersistentVolume", At: at(0), Status: "degraded", Reason: "Released"},
		{UID: "app", Kind: "Application", At: at(0), Status: "degraded", Reason: "OutOfSync"},
		{UID: "app2", Kind: "Application", At: at(0), Status: "pending", Reason: "Progressing"},
		{UID: "app2", Kind: "Application", At: at(8), Status: "healthy"},
		{UID: "app3", Kind: "Application", At: at(0), Status: "error", Reason: "Degraded"},
		{UID: "app3", Kind: "Application", At: at(12), Status: "healthy"},
	}, at(300))
	var got []string
	for _, s := range ss {
		if s.Significant() {
			got = append(got, s.UID)
		}
	}
	if len(got) != 1 || got[0] != "app3" {
		t.Errorf("남은 볼륨·Git 과 다름은 장애가 아니고, 앱은 10분 넘게: %v", got)
	}
}
