package store

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
)

func obsWith(uid, rv string, et normalizer.EventType, at time.Time, status normalizer.DerivedStatus, snapshot bool) normalizer.ResourceObservation {
	o := obs(uid, rv, et, at)
	o.DerivedStatus, o.Snapshot = status, snapshot
	return o
}

// 시나리오: a 는 스냅샷으로 처음 보이고 5분에 오류, 10분에 회복. b 는 2분에 생겨 7분에 지워진다.
// c 는 스냅샷으로만 두 번 보인다 (에이전트 재시작, 그 사이 상태가 바뀜).
func seed(t *testing.T) (*Store, func(m int) time.Time) {
	s, ctx := open(t)
	at := func(m int) time.Time { return t0.Add(time.Duration(m) * time.Minute) }
	H, E := normalizer.DerivedStatusHealthy, normalizer.DerivedStatus("error")
	o := []normalizer.ResourceObservation{
		obsWith("a", "1", normalizer.EventTypeCreated, at(0), H, true),
		obsWith("c", "1", normalizer.EventTypeCreated, at(0), H, true),
		obsWith("b", "1", normalizer.EventTypeCreated, at(2), H, false),
		obsWith("a", "2", normalizer.EventTypeUpdated, at(5), E, false),
		obsWith("b", "2", normalizer.EventTypeDeleted, at(7), H, false),
		obsWith("c", "2", normalizer.EventTypeCreated, at(8), E, true),
		obsWith("a", "3", normalizer.EventTypeUpdated, at(10), H, false),
		obsWith("a", "4", normalizer.EventTypeUpdated, at(11), H, false),
	}
	e1, e2, e3 := event("e1", 1, at(5)), event("e2", 3, at(6)), event("e3", 1, at(9))
	e2.InvolvedObjectRef.UID, e2.Message = "a", "Back-off 100% restarting"
	e3.Severity, e3.InvolvedObjectRef.Namespace = "INFO", "other"
	if _, err := s.Write(ctx, []normalizer.RuntimeEvent{e1, e2, e3}, o); err != nil {
		t.Fatal(err)
	}
	return s, at
}

func TestStateAt(t *testing.T) {
	s, at := seed(t)
	ctx := context.Background()
	uids := func(m int) map[string]string {
		rows, err := s.StateAt(ctx, "default", at(m))
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]string{}
		for _, r := range rows {
			out[r.UID] = r.Status
			if !r.FirstSeenAt.Equal(at(map[string]int{"a": 0, "b": 2, "c": 0}[r.UID])) {
				t.Errorf("%s 처음 본 시각 %s", r.UID, r.FirstSeenAt)
			}
		}
		return out
	}
	if got := uids(1); len(got) != 2 || got["a"] != "healthy" {
		t.Fatalf("1분: %v", got)
	}
	if got := uids(6); len(got) != 3 || got["a"] != "error" || got["b"] != "healthy" {
		t.Fatalf("6분: %v", got)
	}
	if got := uids(12); len(got) != 2 || got["a"] != "healthy" || got["c"] != "error" {
		t.Fatalf("12분 (b 는 지워졌다): %v", got)
	}
	rows, _ := s.StateAt(ctx, "default", at(12))
	if len(rows[0].OwnerRefs) != 1 || rows[0].OwnerRefs[0].UID != "rs-1" || !json.Valid(rows[0].StatusJSON) {
		t.Fatalf("소유자·상태 JSON: %+v", rows[0])
	}
	if rows, _ := s.StateAt(ctx, "other-cluster", at(12)); len(rows) != 0 {
		t.Fatal("다른 클러스터의 것이 나왔다")
	}
}

func TestResourceAtAndHistory(t *testing.T) {
	s, at := seed(t)
	ctx := context.Background()
	r, err := s.ResourceAt(ctx, "default", "b", at(12))
	if err != nil || !r.Deleted || !r.FirstSeenAt.Equal(at(2)) {
		t.Fatalf("지워진 리소스는 마지막 상태로: %+v %v", r, err)
	}
	if _, err := s.ResourceAt(ctx, "default", "b", at(1)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("생기기 전: %v", err)
	}
	if _, err := s.ResourceAt(ctx, "default", "zzz", at(12)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("없는 uid: %v", err)
	}
	h, err := s.History(ctx, "default", "a", at(10), 2)
	if err != nil || len(h) != 2 || !h[0].ObservedAt.Equal(at(10)) || h[1].Status != "error" {
		t.Fatalf("기록: %+v %v", h, err)
	}
}

func TestEventsFilterAndCursor(t *testing.T) {
	s, at := seed(t)
	ctx := context.Background()
	all, err := s.Events(ctx, "default", EventFilter{Limit: 10})
	if err != nil || len(all) != 3 || all[0].ID != "e3" || all[2].ID != "e1" {
		t.Fatalf("최신순: %+v %v", all, err)
	}
	if all[1].Count != 3 || all[1].Kind != "Pod" || all[1].Name != "web-1" {
		t.Fatalf("%+v", all[1])
	}
	demo := "demo"
	for name, c := range map[string]struct {
		f    EventFilter
		want int
	}{
		"네임스페이스":   {EventFilter{Namespace: &demo}, 2},
		"대상":       {EventFilter{UID: "a"}, 1},
		"심각도":      {EventFilter{Severities: []string{"WARN"}}, 2},
		"이유":       {EventFilter{Reason: "BackOff"}, 3},
		"메시지":      {EventFilter{Query: "back-off 100%"}, 1},
		"와일드카드 아님": {EventFilter{Query: "c_unt"}, 0},
		"범위":       {EventFilter{From: at(6), To: at(8)}, 1},
		"커서":       {EventFilter{BeforeTS: all[1].TS, BeforeID: all[1].ID}, 1},
	} {
		c.f.Limit = 10
		got, err := s.Events(ctx, "default", c.f)
		if err != nil || len(got) != c.want {
			t.Errorf("%s: %d건 (기대 %d) %v", name, len(got), c.want, err)
		}
	}
}

func TestChanges(t *testing.T) {
	s, at := seed(t)
	ctx := context.Background()
	all, err := s.Changes(ctx, "default", ChangeFilter{Limit: 20})
	if err != nil {
		t.Fatal(err)
	}
	// 처음 스냅샷 2건(a, c)은 빠진다. c 의 두 번째 스냅샷은 상태가 바뀌었으므로 남는다.
	if len(all) != 6 || !all[0].ObservedAt.Equal(at(11)) {
		t.Fatalf("%d건: %+v", len(all), all)
	}
	var c2 *ChangeRow
	for i := range all {
		if all[i].UID == "c" {
			c2 = &all[i]
		}
	}
	if c2 == nil || c2.Change != "Updated" || c2.PrevStatus == nil || *c2.PrevStatus != "healthy" || c2.Status != "error" {
		t.Fatalf("꺼져 있는 동안 바뀐 상태: %+v", c2)
	}
	only, _ := s.Changes(ctx, "default", ChangeFilter{OnlyStatus: true, Limit: 20})
	if len(only) != 5 { // a 의 11분 관측(상태 그대로)만 빠진다
		t.Fatalf("상태 변화만: %d건", len(only))
	}
	for _, r := range only {
		if r.UID == "b" && r.Change == "Created" && r.PrevStatus != nil {
			t.Fatal("첫 관측의 이전 상태는 없어야 한다")
		}
	}
	a, _ := s.Changes(ctx, "default", ChangeFilter{UID: "a", Limit: 20})
	if len(a) != 3 || *a[2].PrevStatus != "healthy" {
		t.Fatalf("a: %+v", a)
	}
	// 범위로 잘라도 이전 상태는 범위 밖의 관측에서 온다
	win, _ := s.Changes(ctx, "default", ChangeFilter{From: at(9), To: at(10), Limit: 20})
	if len(win) != 1 || *win[0].PrevStatus != "error" {
		t.Fatalf("범위: %+v", win)
	}
	page, _ := s.Changes(ctx, "default", ChangeFilter{BeforeTS: all[1].ObservedAt, BeforeSeq: all[1].Seq, Limit: 2})
	if len(page) != 2 || page[0].Seq != all[2].Seq {
		t.Fatalf("커서: %+v", page)
	}
	if k, _ := s.Changes(ctx, "default", ChangeFilter{Kinds: []string{"Deployment"}, Limit: 20}); len(k) != 0 {
		t.Fatal("종류 조건")
	}
}

func TestTimelineAndWarnings(t *testing.T) {
	s, at := seed(t)
	ctx := context.Background()
	b, err := s.Timeline(ctx, "default", nil, at(0), at(12), 12)
	if err != nil {
		t.Fatal(err)
	}
	by := map[int]Bucket{}
	for _, x := range b {
		by[x.Index] = x
	}
	if by[5].Warnings != 1 || by[5].Changes != 1 || by[5].Bad != 1 || by[9].Events != 1 || by[9].Warnings != 0 {
		t.Fatalf("%+v", by)
	}
	if by[0].Changes != 0 || by[8].Changes != 0 {
		t.Fatalf("스냅샷은 변화로 세지 않는다: %+v", by)
	}
	other := "other"
	if b, _ := s.Timeline(ctx, "default", &other, at(0), at(12), 12); len(b) != 1 || b[0].Index != 9 {
		t.Fatalf("네임스페이스: %+v", b)
	}
	w, err := s.WarningsByNamespace(ctx, "default", at(0), at(12))
	if err != nil || w["demo"] != 2 || w["other"] != 0 {
		t.Fatalf("%v %v", w, err)
	}
	oldest, newest, err := s.Range(ctx, "default")
	if err != nil || !oldest.Equal(at(0)) || !newest.Equal(at(11)) {
		t.Fatalf("%v %v %v", oldest, newest, err)
	}
	if o, n, err := s.Range(ctx, "nope"); err != nil || o != nil || n != nil {
		t.Fatalf("빈 범위: %v %v %v", o, n, err)
	}
}

// 에이전트가 새 버전으로 떠서 같은 resourceVersion 의 내용을 더 자세히 보내면 그 행의 내용만 바뀐다. 행은 늘지 않는다.
func TestSnapshotRefreshesExtractedFields(t *testing.T) {
	s, ctx := open(t)
	first := obs("a", "1", normalizer.EventTypeUpdated, t0)
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{first}); err != nil {
		t.Fatal(err)
	}
	again := obsWith("a", "1", normalizer.EventTypeCreated, t0.Add(time.Hour), normalizer.DerivedStatusHealthy, true)
	again.StatusJSON = json.RawMessage(`{"phase":"Running","targets":["p1"]}`)
	notSnapshot := again
	notSnapshot.Snapshot, notSnapshot.StatusJSON = false, json.RawMessage(`{"other":1}`)
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{notSnapshot, again, again}); err != nil {
		t.Fatal(err)
	}
	if n := count(t, s, ctx, "resource_observation"); n != 1 {
		t.Fatalf("행 %d개", n)
	}
	r, err := s.ResourceAt(ctx, "default", "a", t0)
	if err != nil || string(r.StatusJSON) != `{"phase": "Running", "targets": ["p1"]}` {
		t.Fatalf("내용은 바뀌고 시각은 그대로여야 한다: %s %v", r.StatusJSON, err)
	}
}

// 바뀐 키는 스냅샷에 없다. 에이전트가 다시 떠서 같은 버전을 보내도 남고, 자동으로 넣은 삭제에는 옮기지 않는다.
func TestSnapshotKeepsChangedKeys(t *testing.T) {
	s, ctx := open(t)
	first := obs("cm", "2", normalizer.EventTypeUpdated, t0)
	first.Kind, first.StatusJSON = "ConfigMap", json.RawMessage(`{"dataKeys":["a"],"changedKeys":["a"],"changedKeysMore":true}`)
	again := first
	again.EventType, again.Snapshot, again.ObservedAt = normalizer.EventTypeCreated, true, t0.Add(time.Minute)
	again.StatusJSON = json.RawMessage(`{"dataKeys":["a"]}`)
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{first}); err != nil {
		t.Fatal(err)
	}
	if n, err := s.Write(ctx, nil, []normalizer.ResourceObservation{again}); err != nil || n.Observations != 0 {
		t.Fatalf("내용이 같은데 다시 썼다: %+v %v", n, err)
	}
	again.StatusJSON = json.RawMessage(`{"dataKeys":["a"],"meta":{}}`)
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{again}); err != nil {
		t.Fatal(err)
	}
	r, err := s.ResourceAt(ctx, "default", "cm", t0)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"changedKeys": ["a"]`, `"changedKeysMore": true`, `"meta"`} {
		if !strings.Contains(string(r.StatusJSON), want) {
			t.Errorf("%s 가 없다: %s", want, r.StatusJSON)
		}
	}
	if n, err := s.Reconcile(ctx, "default", t0.Add(time.Hour), []string{"ConfigMap"}, nil); err != nil || n != 1 {
		t.Fatalf("삭제 %d건 %v", n, err)
	}
	seen, err := s.Observations(ctx, "default", nil, t0, t0.Add(2*time.Hour), 10)
	if err != nil || len(seen) != 2 || strings.Contains(string(seen[1].StatusJSON), "changedKeys") || !strings.Contains(string(seen[1].StatusJSON), "dataKeys") {
		t.Errorf("자동으로 넣은 삭제: %+v %v", seen, err)
	}
}

func TestObservations(t *testing.T) {
	s, at := seed(t)
	ctx := context.Background()
	demo := "demo"
	got, err := s.Observations(ctx, "default", &demo, at(2), at(8), 100)
	if err != nil || len(got) != 4 {
		t.Fatalf("%d건 %v", len(got), err)
	}
	if got[0].UID != "b" || got[2].Change != "Deleted" || !got[2].Deleted || !got[3].Snapshot || got[3].OwnerRefs[0].UID != "rs-1" {
		t.Fatalf("오래된 것부터, 지워진 것과 스냅샷 포함: %+v", got)
	}
	other := "other"
	if got, _ := s.Observations(ctx, "default", &other, at(0), at(20), 100); len(got) != 0 {
		t.Fatal("네임스페이스 조건")
	}
	if got, _ := s.Observations(ctx, "default", nil, at(0), at(20), 3); len(got) != 3 {
		t.Fatal("상한")
	}
}

// 보안 종류는 시점 조회에는 나오고 변화 기록·재연·시간 막대에는 나오지 않는다.
func TestSecurityKindsHiddenFromHistory(t *testing.T) {
	s, at := seed(t)
	ctx := context.Background()
	count := func() (changes, observations, bars int) {
		c, err := s.Changes(ctx, "default", ChangeFilter{Limit: 100})
		if err != nil {
			t.Fatal(err)
		}
		o, err := s.Observations(ctx, "default", nil, at(0), at(20), 100)
		if err != nil {
			t.Fatal(err)
		}
		b, err := s.Timeline(ctx, "default", nil, at(0), at(20), 10)
		if err != nil {
			t.Fatal(err)
		}
		for _, x := range b {
			bars += x.Changes
		}
		return len(c), len(o), bars
	}
	c0, o0, b0 := count()
	report := obsWith("report", "1", normalizer.EventTypeCreated, at(3), normalizer.DerivedStatusHealthy, false)
	report.Kind = "PolicyReport"
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{report}); err != nil {
		t.Fatal(err)
	}
	if c, o, b := count(); c != c0 || o != o0 || b != b0 {
		t.Fatalf("변화 %d→%d, 관측 %d→%d, 막대 %d→%d", c0, c, o0, o, b0, b)
	}
	rows, err := s.StateAt(ctx, "default", at(12))
	found := false
	for _, r := range rows {
		found = found || r.UID == "report"
	}
	if err != nil || !found {
		t.Fatalf("시점 조회에는 있어야 한다: %v", err)
	}
}

// 노드의 Pod 는 마지막 상태로 판단한다: 다른 노드로 옮겨진 것, 지워진 것, 다른 클러스터의 것은 빠진다.
func TestPodsOnNode(t *testing.T) {
	s, ctx := open(t)
	on := func(uid, rv, node string, et normalizer.EventType, m int) normalizer.ResourceObservation {
		o := obs(uid, rv, et, t0.Add(time.Duration(m)*time.Minute))
		o.StatusJSON = json.RawMessage(`{"spec":{"nodeName":"` + node + `"}}`)
		return o
	}
	other := on("x", "1", "n1", normalizer.EventTypeCreated, 0)
	other.ClusterID = "other"
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{
		on("a", "1", "n1", normalizer.EventTypeCreated, 0),
		on("b", "1", "n1", normalizer.EventTypeCreated, 0), on("b", "2", "n2", normalizer.EventTypeUpdated, 1),
		on("c", "1", "n1", normalizer.EventTypeCreated, 0), on("c", "2", "n1", normalizer.EventTypeDeleted, 2),
		other,
	}); err != nil {
		t.Fatal(err)
	}
	rows, err := s.PodsOnNode(ctx, "default", "n1")
	if err != nil || len(rows) != 1 || rows[0].UID != "a" {
		t.Fatalf("%+v %v", rows, err)
	}
}

// 앞의 상태에 바뀐 것을 더하면 전부 읽은 것과 같다.
func TestStateSince(t *testing.T) {
	s, ctx := open(t)
	now := time.Now().UTC().Truncate(time.Second)
	at := func(m int) time.Time { return now.Add(time.Duration(m-30) * time.Minute) }
	H, E := normalizer.DerivedStatusHealthy, normalizer.DerivedStatus("error")
	write := func(o ...normalizer.ResourceObservation) {
		t.Helper()
		if _, err := s.Write(ctx, nil, o); err != nil {
			t.Fatal(err)
		}
	}
	write(obsWith("a", "1", normalizer.EventTypeCreated, at(0), H, true), obsWith("b", "1", normalizer.EventTypeCreated, at(1), H, false), obsWith("c", "1", normalizer.EventTypeCreated, at(1), H, false))
	head, err := s.StateHead(ctx, "default")
	if err != nil || head.Count != 3 || head.Seq == 0 || !head.Newest.Equal(at(1)) {
		t.Fatalf("위치: %+v %v", head, err)
	}
	write(obsWith("a", "2", normalizer.EventTypeUpdated, at(5), E, false), obsWith("b", "2", normalizer.EventTypeDeleted, at(6), H, false), obsWith("d", "1", normalizer.EventTypeCreated, at(7), H, false))
	uids, rows, err := s.StateSince(ctx, "default", now, head.Seq+stateOverlap)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, r := range rows {
		got[r.UID] = r.Status
	}
	if len(uids) != 3 || len(got) != 2 || got["a"] != "error" || got["d"] != "healthy" {
		t.Errorf("바뀐 것: %v %v", uids, got)
	}
	// 볼 수 없는 것은 rows 에 없다
	sc, err := NamespaceScope("nowhere")
	if err != nil {
		t.Fatal(err)
	}
	if _, rows, err = s.StateSince(WithScope(ctx, sc), "default", now, 0); err != nil || len(rows) != 0 {
		t.Errorf("범위 밖: %v %v", rows, err)
	}
}

func TestRecentFirst(t *testing.T) {
	var asked []time.Time
	read := func(n int) func(time.Time) ([]int, error) {
		return func(from time.Time) ([]int, error) {
			asked = append(asked, from)
			if from.IsZero() {
				return make([]int, 9), nil
			}
			return make([]int, n), nil
		}
	}
	// 최근 구간에서 한 쪽이 차면 거기서 멈춘다. 끝은 to 와 커서 가운데 앞선 것이다
	if out, _ := recentFirst(time.Time{}, t0, t0.Add(-time.Hour), 5, read(5)); len(out) != 5 || len(asked) != 1 || !asked[0].Equal(t0.Add(-time.Hour-recentSpan)) {
		t.Errorf("최근만: %d %v", len(out), asked)
	}
	// 모자라면 전부에서 다시 읽는다
	asked = nil
	if out, _ := recentFirst(time.Time{}, t0, time.Time{}, 5, read(4)); len(out) != 9 || len(asked) != 2 {
		t.Errorf("모자람: %d %v", len(out), asked)
	}
	// 묻는 구간이 이미 짧으면 한 번만
	asked = nil
	if _, err := recentFirst(t0.Add(-time.Hour), t0, time.Time{}, 5, read(1)); err != nil || len(asked) != 1 {
		t.Errorf("짧은 구간: %v", asked)
	}
}
