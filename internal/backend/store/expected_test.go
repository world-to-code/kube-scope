package store

import (
	"context"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
)

// 배포 중의 readiness 실패만 정보로 바꾸고, 나머지는 경고 그대로다.
func TestExpectedProbeFailures(t *testing.T) {
	s, ctx := open(t)
	sec := func(n int) time.Time { return t0.Add(time.Duration(n) * time.Second) }
	P, D := normalizer.DerivedStatus("pending"), normalizer.DerivedStatus("degraded")
	H, T := normalizer.DerivedStatusHealthy, normalizer.DerivedStatus("terminating")
	o := []normalizer.ResourceObservation{
		// start: 뜨는 동안 실패하고 Ready 가 된다
		obsWith("start", "1", normalizer.EventTypeCreated, sec(0), P, false), obsWith("start", "2", normalizer.EventTypeUpdated, sec(8), D, false),
		obsWith("start", "3", normalizer.EventTypeUpdated, sec(20), H, false),
		// stop: Ready 였다가 종료를 시작한 뒤 실패한다
		obsWith("stop", "1", normalizer.EventTypeCreated, sec(0), H, false), obsWith("stop", "2", normalizer.EventTypeUpdated, sec(30), T, false),
		// flap: Ready 였다가 실패한다
		obsWith("flap", "1", normalizer.EventTypeCreated, sec(0), H, false), obsWith("flap", "2", normalizer.EventTypeUpdated, sec(40), D, false),
		// never: 아직 Ready 가 아니다
		obsWith("never", "1", normalizer.EventTypeCreated, sec(0), D, false),
		// late: Ready 가 된 뒤에도 실패가 이어졌다
		obsWith("late", "1", normalizer.EventTypeCreated, sec(0), P, false), obsWith("late", "2", normalizer.EventTypeUpdated, sec(10), H, false),
		// both: 시작 때와 종료 때의 실패가 한 이벤트로 합쳐졌다. many 는 같지만 너무 많이 반복됐다
		obsWith("both", "1", normalizer.EventTypeCreated, sec(0), P, false), obsWith("both", "2", normalizer.EventTypeUpdated, sec(10), H, false),
		obsWith("both", "3", normalizer.EventTypeUpdated, sec(300), T, false),
		obsWith("many", "1", normalizer.EventTypeCreated, sec(0), P, false), obsWith("many", "2", normalizer.EventTypeUpdated, sec(10), H, false),
		obsWith("many", "3", normalizer.EventTypeUpdated, sec(300), T, false),
		// slow: 10분이 넘어서야 Ready 가 됐다
		obsWith("slow", "1", normalizer.EventTypeCreated, sec(0), P, false), obsWith("slow", "2", normalizer.EventTypeUpdated, sec(700), H, false),
	}
	probe := func(uid string, first, last int, msg string) normalizer.RuntimeEvent {
		e := event("ev-"+uid, 2, sec(last))
		e.InvolvedObjectRef.UID, e.Reason, e.Message = uid, "Unhealthy", msg
		e.FirstTimestamp, e.LastTimestamp = sec(first), sec(last)
		return e
	}
	ready := "Readiness probe failed: HTTP probe failed with statuscode: 503"
	events := []normalizer.RuntimeEvent{
		probe("start", 10, 15, ready), probe("stop", 31, 33, ready), probe("flap", 41, 45, ready), probe("never", 5, 9, ready),
		probe("late", 5, 30, ready), probe("slow", 5, 600, ready), probe("both", 5, 302, ready), probe("many", 5, 302, ready),
	}
	events[len(events)-1].Count = 40
	live := probe("start", 10, 15, "Liveness probe failed: timeout") // liveness 는 언제나 경고다
	live.IdempotencyKey = "ev-live"
	events = append(events, live)
	if _, err := s.Write(ctx, events, o); err != nil {
		t.Fatal(err)
	}
	rows, err := s.Events(ctx, "default", EventFilter{Limit: 20})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"ev-start": "INFO starting", "ev-stop": "INFO stopping", "ev-flap": "WARN ", "ev-never": "WARN ",
		"ev-late": "WARN ", "ev-slow": "WARN ", "ev-live": "WARN ", "ev-both": "INFO starting", "ev-many": "WARN "}
	for _, r := range rows {
		if got := r.Severity + " " + r.Expected; got != want[r.ID] {
			t.Errorf("%s: %q, 기대 %q", r.ID, got, want[r.ID])
		}
		delete(want, r.ID)
	}
	if len(want) > 0 {
		t.Errorf("없는 이벤트: %v", want)
	}
	warn, err := s.Events(ctx, "default", EventFilter{Severities: []string{"WARN"}, Limit: 20})
	if err != nil || len(warn) != 6 {
		t.Errorf("경고만: %d %v", len(warn), err)
	}
	w, err := s.WarningsByNamespace(ctx, "default", t0.Add(-time.Hour), t0.Add(time.Hour))
	if err != nil || w["demo"] != 6 {
		t.Errorf("네임스페이스별 경고: %v %v", w, err)
	}
	b, err := s.Timeline(context.Background(), "default", nil, t0.Add(-time.Minute), t0.Add(20*time.Minute), 1)
	if err != nil || len(b) != 1 || b[0].Warnings != 6 {
		t.Errorf("시간대별 경고: %+v %v", b, err)
	}
}
