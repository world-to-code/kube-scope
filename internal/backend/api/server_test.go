package api

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/backend/incident"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type fakeReader struct {
	rows           []store.ResourceRow
	catalogChanges []store.CatalogChange
	policyObs      []store.ObservationRow // PolicyObservations (Observations 는 정책을 빼는 DB 와 달리 obs 를 그대로 준다)
	bornAt         map[string]time.Time   // 이 시각 앞의 ResourceAt 은 없다고 답한다
	scoped         bool                   // DB 처럼 요청의 범위로 거른다
	stateCalls     int
	lastEvents     store.EventFilter
	lastUsage      store.UsageFilter
	lastChange     store.ChangeFilter
	events         []store.EventRow
	changes        []store.ChangeRow
	buckets        []store.Bucket
	actors         []store.ChangeActor
	k8sAudit       []store.K8sAudit
	obs            []store.ObservationRow
	owners         map[string]store.OwnerRow
	quarantine     []store.QuarantineRow
	problems       []incident.Obs
	lastProb       store.ProblemFilter
	warnings       []store.WarningSum
	creations      []store.Creation
	subtree        []store.ResourceRow
	usage          []store.PodUsage
	noLogs         bool
	commands       []store.TerminalCommand
	kinds          []store.CatalogKind
	err            error
}

func (f *fakeReader) StateAt(ctx context.Context, _ string, _ time.Time) ([]store.ResourceRow, error) {
	f.stateCalls++
	if !f.scoped {
		return f.rows, f.err
	}
	var out []store.ResourceRow // DB 처럼 범위로 거른다
	for _, r := range f.rows {
		if store.ScopeFrom(ctx).Sees(store.View, r.Kind, r.Namespace, r.Name) {
			out = append(out, r)
		}
	}
	return out, f.err
}
func (f *fakeReader) ResourceAt(ctx context.Context, _, uid string, at time.Time) (store.ResourceRow, error) {
	if b, ok := f.bornAt[uid]; ok && at.Before(b) {
		return store.ResourceRow{}, store.ErrNotFound
	}
	if uid == "deleted" {
		return store.ResourceRow{UID: uid, Kind: "Pod", Namespace: "demo", Name: "old", Status: "error", Deleted: true, ObservedAt: t0, FirstSeenAt: t0}, nil
	}
	for _, r := range f.rows {
		if r.UID == uid && (!f.scoped || store.ScopeFrom(ctx).Sees(store.View, r.Kind, r.Namespace, r.Name)) {
			return r, nil
		}
	}
	return store.ResourceRow{}, store.ErrNotFound
}
func (f *fakeReader) History(context.Context, string, string, time.Time, int) ([]store.HistoryRow, error) {
	return []store.HistoryRow{{ObservedAt: t0, Change: "Updated", Status: "", Reason: ""}}, nil
}
func (f *fakeReader) Events(_ context.Context, _ string, flt store.EventFilter) ([]store.EventRow, error) {
	f.lastEvents = flt
	if len(f.events) > flt.Limit {
		return f.events[:flt.Limit], nil
	}
	return f.events, nil
}
func (f *fakeReader) Changes(_ context.Context, _ string, flt store.ChangeFilter) ([]store.ChangeRow, error) {
	f.lastChange = flt
	return f.changes, nil
}
func (f *fakeReader) Owners(_ context.Context, _ string, uids []string) (map[string]store.OwnerRow, error) {
	out := map[string]store.OwnerRow{}
	for _, uid := range uids {
		if r, ok := f.owners[uid]; ok {
			out[uid] = r
		}
	}
	return out, nil
}
func (f *fakeReader) ProblemSince(context.Context, string, []string, time.Time) (map[string]time.Time, error) {
	return map[string]time.Time{}, nil
}
func (f *fakeReader) ConfigChanges(context.Context, string, []string, time.Time, time.Time) ([]store.ConfigChange, error) {
	return nil, nil
}
func (f *fakeReader) Creations(_ context.Context, _ string, from, to time.Time, _ int) ([]store.Creation, error) {
	var out []store.Creation
	for _, c := range f.creations {
		if !c.At.Before(from) && !c.At.After(to) {
			out = append(out, c)
		}
	}
	return out, f.err
}
func (f *fakeReader) ProblemObservations(_ context.Context, _ string, flt store.ProblemFilter) ([]incident.Obs, error) {
	if len(flt.UIDs) == 0 {
		f.lastProb = flt // 목록의 조회 (실제 시작을 거슬러 찾는 조회는 uid 를 짚는다)
	}
	// 저장소처럼: 구간 (From, To] 의 관측과, 리소스마다 From 직전의 관측 하나. 시각이 없으면 언제나 든다.
	var out []incident.Obs
	last := map[string]int{}
	for i, o := range f.problems {
		if len(flt.UIDs) > 0 && !slices.Contains(flt.UIDs, o.UID) {
			continue
		}
		switch {
		case o.At.IsZero() || flt.From.IsZero():
			out = append(out, o)
		case !o.At.After(flt.From):
			last[o.UID] = i + 1
		case flt.To.IsZero() || !o.At.After(flt.To):
			out = append(out, o)
		}
	}
	for _, i := range last {
		out = append(out, f.problems[i-1])
	}
	slices.SortStableFunc(out, func(a, b incident.Obs) int { return cmp.Or(cmp.Compare(a.UID, b.UID), a.At.Compare(b.At)) })
	return out, f.err
}
func (f *fakeReader) Subtree(_ context.Context, _ string, root string, _, _ time.Time) ([]store.ResourceRow, bool, error) {
	return f.subtree, false, f.err
}
func (f *fakeReader) Warnings(context.Context, string, []string, time.Time, time.Time) ([]store.WarningSum, error) {
	return f.warnings, f.err
}
func (f *fakeReader) K8sAuditFor(_ context.Context, _ string, targets []store.K8sTarget, from, to time.Time) ([]store.K8sAudit, error) {
	var out []store.K8sAudit
	for _, a := range f.k8sAudit {
		if !a.At.Before(from) && !a.At.After(to) && slices.Contains(targets, store.K8sTarget{Namespace: a.Namespace, Name: a.Name}) {
			out = append(out, a)
		}
	}
	return out, nil
}

func (f *fakeReader) K8sAuditLastUse(_ context.Context, _ string, users []string, since time.Time) (store.K8sAuditUse, error) {
	out := store.K8sAuditUse{Last: map[string]time.Time{}}
	for _, a := range f.k8sAudit {
		if out.Oldest == nil || a.At.Before(*out.Oldest) {
			t := a.At
			out.Oldest = &t
		}
		if a.At.After(since) && slices.Contains(users, a.User) && a.At.After(out.Last[a.User]) {
			out.Last[a.User] = a.At
		}
	}
	return out, nil
}

func (f *fakeReader) ChangeActors(_ context.Context, uids, cms []string, from, to time.Time) ([]store.ChangeActor, error) {
	var out []store.ChangeActor
	for _, a := range f.actors {
		if !a.At.Before(from) && !a.At.After(to) && (slices.Contains(uids, a.UID) || slices.Contains(cms, a.Target)) {
			out = append(out, a)
		}
	}
	return out, nil
}

func (f *fakeReader) TerminalCommands(context.Context, string, time.Time, time.Time, int) ([]store.TerminalCommand, error) {
	return f.commands, nil
}
func (f *fakeReader) Allowed(context.Context, string, string, store.Action) (bool, error) {
	return !f.noLogs, f.err
}
func (f *fakeReader) Quarantines(context.Context, string, *string, time.Time, time.Time, int) ([]store.QuarantineRow, error) {
	return f.quarantine, f.err
}
func (f *fakeReader) Observations(_ context.Context, _ string, ns *string, _, _ time.Time, _ int) ([]store.ObservationRow, error) {
	var out []store.ObservationRow
	for _, o := range f.obs {
		if ns == nil || o.Namespace == *ns {
			out = append(out, o)
		}
	}
	return out, nil
}

// RolloutObservations 는 가짜에서 Observations 와 같다 (Pod 상태 JSON 을 빼는 것은 DB 의 일).
func (f *fakeReader) RolloutObservations(ctx context.Context, cluster string, ns *string, from, to time.Time, limit int) ([]store.ObservationRow, error) {
	return f.Observations(ctx, cluster, ns, from, to, limit)
}

func (f *fakeReader) PolicyObservations(_ context.Context, _ string, ns *string, _, _ time.Time, _ int) ([]store.ObservationRow, error) {
	var out []store.ObservationRow
	for _, o := range f.policyObs {
		if ns == nil || o.Namespace == *ns {
			out = append(out, o)
		}
	}
	return out, nil
}
func (f *fakeReader) Timeline(context.Context, string, *string, time.Time, time.Time, int) ([]store.Bucket, error) {
	return f.buckets, nil
}
func (f *fakeReader) WarningsByNamespace(context.Context, string, time.Time, time.Time) (map[string]int, error) {
	return map[string]int{"demo": 2}, nil
}
func (f *fakeReader) PodUsage(_ context.Context, _ string, flt store.UsageFilter) ([]store.PodUsage, bool, error) {
	f.lastUsage = flt
	if f.usage != nil {
		return f.usage, false, f.err
	}
	return []store.PodUsage{{UID: "p", Namespace: "demo", Name: "web", Points: []store.UsagePoint{{At: t0, CPUMicro: 1500, MemoryBytes: 2 << 20}}}}, true, f.err
}
func (f *fakeReader) UsagePods(_ context.Context, _ string, flt store.UsageFilter) ([]store.PodUsage, bool, error) {
	f.lastUsage = flt
	return []store.PodUsage{{UID: "11111111-2222-3333-4444-555555555555", Namespace: "demo", Name: "web.1"}, {UID: "gone", Namespace: "demo", Name: "old", Deleted: true}}, false, f.err
}
func (f *fakeReader) CatalogKinds(context.Context, string) ([]store.CatalogKind, error) {
	return f.kinds, nil
}

func (f *fakeReader) CatalogChanges(context.Context, string, time.Time, time.Time, int) ([]store.CatalogChange, error) {
	return f.catalogChanges, nil
}

func (f *fakeReader) CatalogObjects(_ context.Context, _ string, q store.CatalogFilter) ([]store.CatalogObject, error) {
	var out []store.CatalogObject
	for _, name := range []string{"a", "b", "c"} {
		if (q.After == nil || name > q.After.Name) && len(out) < q.Limit {
			out = append(out, store.CatalogObject{Resource: "pods", Name: name})
		}
	}
	return out, nil
}

func (f *fakeReader) Range(context.Context, string) (*time.Time, *time.Time, error) {
	a, b := t0.Add(-time.Hour), t0
	return &a, &b, nil
}

func newTestServer(f *fakeReader) (*Server, http.Handler) {
	s := New(f, "default", 7, slog.New(slog.NewTextHandler(io.Discard, nil)))
	s.now = func() time.Time { return t0 }
	mux := http.NewServeMux()
	s.Routes(mux)
	return s, mux
}

func get(t *testing.T, h http.Handler, url string, out any) int {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, url, nil))
	if out != nil {
		if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
			t.Fatalf("%s: JSON 이 아니다: %v\n%s", url, err, rec.Body.String())
		}
	}
	return rec.Code
}

func TestResourcesPaginationAndCache(t *testing.T) {
	f := &fakeReader{rows: sample().Rows}
	_, h := newTestServer(f)
	var page struct {
		Items      []Resource `json:"items"`
		NextCursor *string    `json:"nextCursor"`
		Total      int        `json:"total"`
	}
	if code := get(t, h, "/api/v1/resources?namespace=demo&limit=4", &page); code != 200 {
		t.Fatalf("code %d", code)
	}
	if len(page.Items) != 4 || page.Total != 9 || page.NextCursor == nil || page.Items[0].Status != StatusError {
		t.Fatalf("%+v", page)
	}
	seen := map[string]bool{}
	for n := 0; ; n++ {
		for _, it := range page.Items {
			if seen[it.UID] {
				t.Fatalf("쪽을 넘기다 같은 것이 또 나왔다: %s", it.UID)
			}
			seen[it.UID] = true
		}
		if page.NextCursor == nil || n > 5 {
			break
		}
		cur := *page.NextCursor
		page.NextCursor = nil
		get(t, h, "/api/v1/resources?namespace=demo&limit=4&cursor="+cur, &page)
	}
	if len(seen) != 9 {
		t.Fatalf("모두 9개여야 한다: %d", len(seen))
	}
	// 같은 시각의 요청은 상태를 한 번만 읽는다 (화면 하나가 여러 엔드포인트를 같이 부른다)
	get(t, h, "/api/v1/namespaces", nil)
	get(t, h, "/api/v1/graph?namespace=demo", nil)
	if f.stateCalls != 1 {
		t.Fatalf("상태를 %d 번 읽었다", f.stateCalls)
	}
}

// 지금을 보는 요청은 2초 칸 안에서 상태 하나를 함께 쓰고, 칸이 바뀌면 새로 읽는다. 과거 시각은 초마다 따로다.
func TestLiveStateShared(t *testing.T) {
	f := &fakeReader{}
	s, _ := newTestServer(f)
	now := t0
	s.now = func() time.Time { return now }
	ctx := context.Background()
	for _, step := range []struct {
		at    time.Time
		now   time.Time
		calls int
	}{
		{t0, t0, 1},
		{t0.Add(time.Second), t0.Add(time.Second), 1}, // 같은 칸
		{t0.Add(2 * time.Second), t0.Add(2 * time.Second), 2},
		{t0.Add(-time.Hour), t0.Add(2 * time.Second), 3},
		{t0.Add(-time.Hour + time.Second), t0.Add(2 * time.Second), 4}, // 과거는 묶지 않는다
	} {
		now = step.now
		if _, err := s.state(ctx, step.at); err != nil {
			t.Fatal(err)
		}
		if f.stateCalls != step.calls {
			t.Fatalf("%s: 상태를 %d 번 읽었다, 기대 %d", step.at, f.stateCalls, step.calls)
		}
	}
}

func TestClusterScopeNamespace(t *testing.T) {
	_, h := newTestServer(&fakeReader{rows: sample().Rows})
	var page struct{ Total int }
	get(t, h, "/api/v1/resources?namespace=_cluster", &page)
	if page.Total != 3 {
		t.Fatalf("클러스터 범위 리소스 3개: %d", page.Total)
	}
}

func TestResourceDetail(t *testing.T) {
	_, h := newTestServer(&fakeReader{rows: sample().Rows})
	var d struct {
		Resource struct {
			UID     string
			Deleted bool
			Status  string
			Detail  json.RawMessage
		}
		Owners   []Resource
		Children []Resource
		Related  []Related
		History  []historyItem
	}
	if code := get(t, h, "/api/v1/resources/p2", &d); code != 200 {
		t.Fatal(code)
	}
	if len(d.Owners) != 2 || len(d.Related) != 2 || d.Resource.Deleted || len(d.History) != 1 || d.History[0].Status != StatusUnknown {
		t.Fatalf("%+v", d)
	}
	if code := get(t, h, "/api/v1/resources/deleted", &d); code != 200 || !d.Resource.Deleted || d.Owners == nil || string(d.Resource.Detail) != "null" {
		t.Fatalf("지워진 리소스는 마지막 상태로: %d %+v", code, d)
	}
	var e struct{ Error struct{ Code string } }
	if code := get(t, h, "/api/v1/resources/nope", &e); code != 404 || e.Error.Code != "not_found" {
		t.Fatalf("%d %+v", code, e)
	}
}

func TestBadParameters(t *testing.T) {
	_, h := newTestServer(&fakeReader{})
	for _, u := range []string{"/api/v1/resources?at=yesterday", "/api/v1/resources?kind=Secret", "/api/v1/resources?status=broken",
		"/api/v1/resources?limit=0", "/api/v1/resources?cursor=!!", "/api/v1/events?severity=ERROR", "/api/v1/events?from=1",
		"/api/v1/timeline?from=2026-11-30T10:00:00Z&to=2026-11-30T09:00:00Z", "/api/v1/timeline?buckets=x", "/api/v1/changes?cursor=abc"} {
		var e struct {
			Error struct{ Code, Message string }
		}
		if code := get(t, h, u, &e); code != 400 || e.Error.Code != "bad_request" || e.Error.Message == "" {
			t.Errorf("%s: %d %+v", u, code, e)
		}
	}
	if code := get(t, h, "/api/v1/nope", nil); code != 404 {
		t.Errorf("없는 경로: %d", code)
	}
}

// 내부 오류의 내용(SQL, 주소)은 응답에 나가지 않는다.
func TestInternalErrorIsNotLeaked(t *testing.T) {
	_, h := newTestServer(&fakeReader{err: errors.New("pq: password authentication failed for host 10.0.0.5")})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/namespaces", nil))
	if rec.Code != 500 || strings.Contains(rec.Body.String(), "10.0.0.5") || strings.Contains(rec.Body.String(), "password") {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
}

func TestFutureAtIsClampedToNow(t *testing.T) {
	_, h := newTestServer(&fakeReader{rows: sample().Rows})
	var out struct{ At time.Time }
	get(t, h, "/api/v1/namespaces?at=2030-01-01T00:00:00Z", &out)
	if !out.At.Equal(t0) {
		t.Fatalf("at = %s", out.At)
	}
}

func TestEventsCursorAndFilter(t *testing.T) {
	f := &fakeReader{}
	for i := 0; i < 5; i++ {
		f.events = append(f.events, store.EventRow{ID: string(rune('a' + i)), TS: t0.Add(-time.Duration(i) * time.Minute), Severity: "Warning", Count: 2})
	}
	_, h := newTestServer(f)
	var page struct {
		Items      []eventItem
		NextCursor *string
	}
	get(t, h, "/api/v1/events?namespace=demo&severity=WARN&limit=3&q=back%25off", &page)
	if len(page.Items) != 3 || page.NextCursor == nil || page.Items[0].Severity != "INFO" {
		t.Fatalf("%+v", page)
	}
	if f.lastEvents.Limit != 4 || *f.lastEvents.Namespace != "demo" || f.lastEvents.Query != "back%off" || len(f.lastEvents.Severities) != 1 {
		t.Fatalf("저장소에 넘긴 조건: %+v", f.lastEvents)
	}
	get(t, h, "/api/v1/events?limit=3&cursor="+*page.NextCursor, &page)
	if !f.lastEvents.BeforeTS.Equal(t0.Add(-2*time.Minute)) || f.lastEvents.BeforeID != "c" {
		t.Fatalf("커서: %+v", f.lastEvents)
	}
}

func TestChangesMapping(t *testing.T) {
	prev := ""
	f := &fakeReader{changes: []store.ChangeRow{{Seq: 7, ObservedAt: t0, Change: "Updated", UID: "p", Kind: "Pod", Status: "error", PrevStatus: &prev}}}
	_, h := newTestServer(f)
	var page struct{ Items []changeItem }
	get(t, h, "/api/v1/changes?onlyStatus=true&kind=Pod,Deployment", &page)
	if !f.lastChange.OnlyStatus || len(f.lastChange.Kinds) != 2 || page.Items[0].ID != "7" || *page.Items[0].PrevStatus != StatusUnknown {
		t.Fatalf("%+v %+v", f.lastChange, page.Items)
	}
}

func TestTimelineFillsEmptyBuckets(t *testing.T) {
	f := &fakeReader{buckets: []store.Bucket{{Index: 2, Warnings: 3, Events: 5, Changes: 1, Bad: 1}}}
	_, h := newTestServer(f)
	var out struct {
		BucketSeconds int
		Buckets       []bucketItem
	}
	get(t, h, "/api/v1/timeline?from=2026-11-30T09:00:00Z&to=2026-11-30T10:00:00Z&buckets=60", &out)
	if out.BucketSeconds != 60 || len(out.Buckets) != 61 || out.Buckets[2].Warnings != 3 || out.Buckets[0].Events != 0 {
		t.Fatalf("%d칸, 칸 너비 %d", len(out.Buckets), out.BucketSeconds)
	}
	if !out.Buckets[1].T.Equal(time.Date(2026, 11, 30, 9, 1, 0, 0, time.UTC)) {
		t.Fatalf("칸 시작: %s", out.Buckets[1].T)
	}
}

// 노드 사용량: 가장 최근 표본만, 오래된 것은 빼고 돌려준다.
func TestNodeUsage(t *testing.T) {
	s, h := newTestServer(&fakeReader{})
	s.now = func() time.Time { return t0.Add(10 * time.Minute) }
	s.SetNodeUsage("default", []flusher.NodeUsage{{Node: "w2", CPUMilli: 100, MemoryBytes: 1, At: t0.Add(9 * time.Minute)}, {Node: "old", At: t0}})
	s.SetNodeUsage("default", []flusher.NodeUsage{{Node: "w2", CPUMilli: 900, MemoryBytes: 2, At: t0.Add(10 * time.Minute)}, {Node: "w1", CPUMilli: 5, At: t0.Add(10 * time.Minute)}})
	var out struct{ Items []NodeUsage }
	get(t, h, "/api/v1/usage/nodes", &out)
	if len(out.Items) != 2 || out.Items[0].Node != "w1" || out.Items[1].CPUMilli != 900 {
		t.Fatalf("%+v", out.Items)
	}
}

func TestResourceCountsAndAncestors(t *testing.T) {
	f := &fakeReader{rows: sample().Rows}
	_, h := newTestServer(f)
	var counts struct {
		Items map[string]kindCount `json:"items"`
	}
	if code := get(t, h, "/api/v1/resources/counts?namespace=demo&kind=Pod,CronJob", &counts); code != 200 {
		t.Fatalf("code %d", code)
	}
	var pods, bad struct {
		Items     []Resource               `json:"items"`
		Total     int                      `json:"total"`
		Ancestors map[string][]ResourceRef `json:"ancestors"`
	}
	get(t, h, "/api/v1/resources?namespace=demo&kind=Pod", &pods)
	get(t, h, "/api/v1/resources?namespace=demo&kind=Pod&status=error,degraded,pending&ancestors=1", &bad)
	if len(counts.Items) != 2 || counts.Items["Pod"] != (kindCount{Total: pods.Total, Problems: bad.Total}) || counts.Items["CronJob"].Total != 0 {
		t.Errorf("목록과 수가 다르다: %+v (Pod %d, 문제 %d)", counts.Items, pods.Total, bad.Total)
	}
	if pods.Ancestors != nil {
		t.Error("묻지 않은 조상을 줬다")
	}
	for _, p := range bad.Items {
		if p.Owner == nil {
			continue
		}
		up, ok := bad.Ancestors[p.Owner.UID]
		if !ok {
			t.Errorf("%s 의 소유자 %s 의 조상이 없다", p.Name, p.Owner.Name)
		}
		if p.Owner.Kind == "ReplicaSet" && (len(up) != 1 || up[0].Kind != "Deployment") {
			t.Errorf("%s 의 조상: %+v", p.Owner.Name, up)
		}
	}
}
