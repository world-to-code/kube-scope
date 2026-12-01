package api

import (
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type storyOut struct {
	From         time.Time
	RecordedFrom *time.Time
	Workload     storyMember
	Members      []storyMember
	Steps        []storyStep
	Related      []storyMember
	Links        []storyLink
}

func (o storyOut) member(uid string) storyMember {
	for _, m := range append(append([]storyMember{o.Workload}, o.Members...), o.Related...) {
		if m.UID == uid {
			return m
		}
	}
	return storyMember{}
}

// 운영에서 본 것과 같은 흐름: 구간 중간에 수집이 시작되고, Pod 하나가 지워져 새 Pod 로 바뀐다.
// base 가 비어 있지 않게 하려고 fakeReader.State 대신 rows 를 시작 모습으로 쓴다.
func loadGen(at func(string) time.Time, message string) *fakeReader {
	obs := func(r store.ResourceRow, when, change string, snapshot bool) store.ObservationRow {
		r.ObservedAt = at(when)
		return store.ObservationRow{ResourceRow: r, Change: change, Snapshot: snapshot}
	}
	rs := ownedBy(row("rs", "ReplicaSet", "demo", "lg-1", "healthy", "dep"), "Deployment", "lg")
	old := func(status string) store.ResourceRow { return row("old", "Pod", "demo", "lg-1-a", status, "rs") }
	fresh := func(status string) store.ResourceRow { return row("new", "Pod", "demo", "lg-1-b", status, "rs") }
	failed := old("error")
	failed.Reason = "PodFailed"
	gone := failed
	gone.Deleted = true
	es := func(d map[string]any) store.ResourceRow {
		return withJSON(ownedBy(row("es", "EndpointSlice", "demo", "lg-x", "unknown", "svc"), "Service", "lg"), d)
	}
	blind := es(map[string]any{"readyEndpointCount": 1})
	f := &fakeReader{
		rows: []store.ResourceRow{row("dep", "Deployment", "demo", "lg", "healthy"), rs, old("healthy"), row("svc", "Service", "demo", "lg", "unknown"), blind},
		obs: []store.ObservationRow{
			obs(fresh("pending"), "10:39:39.627", "Created", false),
			obs(fresh("healthy"), "10:39:40.405", "Updated", false),
			obs(failed, "10:40:09.921", "Updated", false),
			obs(es(map[string]any{"targets": []string{"new"}}), "10:40:09.952", "Updated", false),
			obs(gone, "10:40:10.640", "Deleted", false),
		},
	}
	ev := func(uid, kind, name, reason, msg, when, seen string) store.EventRow {
		return store.EventRow{ID: reason, UID: uid, Kind: kind, Namespace: "demo", Name: name, Reason: reason, Message: msg, Component: "kubelet",
			TS: at(when), Count: 1, Severity: "INFO", ObservedAt: at(seen)}
	}
	// 같은 초의 Event 는 저장소가 id 순으로 준다. 순서를 일부러 섞었다.
	f.events = []store.EventRow{
		ev("new", "Pod", "lg-1-b", "Pulled", "already present", "10:39:40.000", "10:39:40.151"),
		ev("new", "Pod", "lg-1-b", "Started", "Container started", "10:39:40.000", "10:39:40.317"),
		ev("new", "Pod", "lg-1-b", "Created", "Container created", "10:39:40.000", "10:39:40.175"),
		ev("new", "Pod", "lg-1-b", "Scheduled", "assigned", "10:39:39.000", "10:39:39.649"),
		ev("rs", "ReplicaSet", "lg-1", "SuccessfulCreate", "Created pod: lg-1-b", "10:39:39.000", "10:39:39.640"),
		ev("old", "Pod", "lg-1-a", "Killing", message, "10:39:39.000", "10:39:39.580"),
	}
	return f
}

func clock(v string) time.Time {
	t, err := time.Parse("2006-01-02T15:04:05.000", "2026-11-30T"+v)
	if err != nil {
		panic(err)
	}
	return t
}

func getStory(t *testing.T, f *fakeReader) storyOut {
	t.Helper()
	s, h := newTestServer(f)
	s.now = func() time.Time { return clock("10:50:00.000") }
	var out storyOut
	if code := get(t, h, "/api/v1/resources/"+f.rows[0].UID+"/story?from=2026-11-30T10:30:00Z", &out); code != 200 {
		t.Fatal(code)
	}
	return out
}

func TestStoryReplacedPod(t *testing.T) {
	out := getStory(t, loadGen(clock, "Stopping container load-gen"))

	old := out.member("old")
	last := old.Points[len(old.Points)-1]
	if !old.TerminationInferred || last.Status != StatusTerminating || last.At.After(clock("10:39:39.627")) {
		t.Fatalf("종료가 시작된 뒤에는 정상도 오류도 아니다: %+v", old)
	}
	if old.CreatedAt != nil || out.member("new").CreatedAt == nil {
		t.Fatal("있던 Pod 와 새 Pod 를 구분해야 한다")
	}
	got := []string{}
	for i, st := range out.Steps {
		if st.Object.UID == "old" && st.Status == StatusError {
			t.Fatalf("종료 과정은 오류가 아니다: %+v", st)
		}
		if i > 0 && st.PlayAt.Before(out.Steps[i-1].PlayAt) {
			t.Fatalf("재생 시각은 뒤로 가지 않는다: %+v", out.Steps)
		}
		if d := st.PlayAt.Sub(st.At.Truncate(time.Second)); d < 0 || d > time.Second {
			t.Fatalf("재생 시각은 그 초를 벗어나지 않는다: %+v", st)
		}
		got = append(got, st.Object.UID+":"+st.Reason+st.Change)
	}
	want := []string{"old:Killing", "rs:SuccessfulCreate", "new:Created", "new:Scheduled", "new:Pulled", "new:Created", "new:Started", "new:Updated"}
	for i, w := range want {
		if i >= len(got) || got[i] != w {
			t.Fatalf("순서: %v", got)
		}
	}
	if !out.Steps[0].PlayAt.Equal(clock("10:39:39.580")) || !out.Steps[4].PlayAt.Equal(clock("10:39:40.151")) {
		t.Fatalf("받은 시각을 쓴다: %v", out.Steps[4].PlayAt)
	}
	for _, l := range out.Links {
		if l.Source == "svc" && l.Target == "new" && len(l.Spans) == 1 && l.Spans[0].FromApprox {
			return
		}
	}
	t.Fatalf("대상이 빠진 기록 뒤의 연결은 시작을 모른다: %+v", out.Links)
}

// 생존 검사에 실패해 컨테이너만 다시 시작한 것은 종료가 아니다.
func TestStoryRestartIsNotTermination(t *testing.T) {
	out := getStory(t, loadGen(clock, "Container lg failed liveness probe, will be restarted"))
	old := out.member("old")
	if old.TerminationInferred || len(old.Phases) != 0 && old.Phases[len(old.Phases)-1].Name == "killing" {
		t.Fatalf("%+v", old)
	}
}

func TestRecordStart(t *testing.T) {
	obs := func(uid, when string, snapshot bool) store.ObservationRow {
		r := row(uid, "Pod", "demo", uid, "healthy")
		r.ObservedAt = clock(when)
		return store.ObservationRow{ResourceRow: r, Change: "Created", Snapshot: snapshot}
	}
	empty := NewState(t0, nil)
	list := []store.ObservationRow{obs("dep", "10:38:25.576", true), obs("pod", "10:38:25.588", true), obs("new", "10:39:39.627", false), obs("x", "10:40:50.000", true)}
	if at, ok := recordStart(empty, list, "dep"); !ok || !at.Equal(clock("10:38:25.588")) {
		t.Fatal(at, ok)
	}
	if _, ok := recordStart(empty, list, "new"); ok {
		t.Fatal("구간 안에서 만들어진 워크로드는 만들어지는 것부터 보여 준다")
	}
	if _, ok := recordStart(NewState(t0, []store.ResourceRow{row("dep", "Deployment", "demo", "dep", "healthy")}), list, "dep"); ok {
		t.Fatal("시작할 때 있던 것")
	}
}

func TestArrival(t *testing.T) {
	from := clock("10:30:00.000")
	seenAt := clock("10:38:25.000")
	made := func(v string) store.ObservationRow {
		r := withJSON(row("p", "Pod", "demo", "p", "healthy"), map[string]any{"createdAt": "2026-11-30T" + v + "Z"})
		r.ObservedAt = seenAt
		return store.ObservationRow{ResourceRow: r, Change: "Created", Snapshot: true}
	}
	if c, s := arrival(made("09:00:00"), from); c != nil || s == nil || !s.Equal(seenAt) {
		t.Fatal("처음 본 것은 만들어진 것이 아니다", c, s)
	}
	if c, s := arrival(made("10:35:00"), from); s != nil || c == nil || !c.Equal(clock("10:35:00.000")) {
		t.Fatal("지켜보지 않는 사이에 만들어졌다", c, s)
	}
}

// 준비된 엔드포인트만 트래픽을 받는다.
func TestReceiving(t *testing.T) {
	ep := func(uid string, ready any) map[string]any {
		return map[string]any{"ready": ready, "target": map[string]any{"uid": uid}}
	}
	d := map[string]any{"targets": []string{"a", "b"}, "endpoints": []any{ep("a", true), ep("b", false)}}
	r, known := receiving(withJSON(row("es", "EndpointSlice", "demo", "es", "unknown"), d))
	if got := sliceTargets(r); !known || len(got) != 1 || got[0] != "a" {
		t.Fatal(got, known)
	}
	d["endpointsOmitted"] = 3
	r, _ = receiving(withJSON(row("es", "EndpointSlice", "demo", "es", "unknown"), d))
	if got := sliceTargets(r); len(got) != 2 {
		t.Fatal("일부만 기록됐으면 가리킨 것을 모두 쓴다", got)
	}
}

// 앞뒤 관계가 서로 어긋나도 단계를 잃지 않는다.
func TestOrderSecondCycle(t *testing.T) {
	pod := ResourceRef{UID: "p", Kind: "Pod", Name: "p"}
	steps := []storyStep{
		{At: clock("10:00:00.100"), Type: "change", Object: pod, Change: "Deleted"},
		{At: clock("10:00:00.200"), Type: "change", Object: pod, Change: "Created"},
		{At: clock("10:00:00.000"), Type: "event", Object: pod, Reason: "Started"},
	}
	placeSteps(steps, nil, clock("09:00:00.000"), clock("11:00:00.000"))
	if len(steps) != 3 {
		t.Fatal(steps)
	}
	for i, s := range steps {
		if s.PlayAt.IsZero() || (i > 0 && s.PlayAt.Before(steps[i-1].PlayAt)) {
			t.Fatalf("%+v", steps)
		}
	}
}
