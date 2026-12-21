package api

import (
	"maps"
	"net/http"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/incident"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func mins(m float64) time.Time { return t0.Add(time.Duration(m * float64(time.Minute))) }

func podObs(uid string, m float64, status, reason string, ready bool, restarts int64, last ...string) incident.Obs {
	return incident.Obs{UID: uid, Kind: "Pod", Namespace: "demo", Name: uid, At: mins(m), Status: status, Reason: reason, Ready: ready, Restarts: restarts, LastReasons: last}
}

// 시나리오 (지금 = t0): web 은 배포 중 새 Pod 가 30초 준비 전(잠깐), api 는 OOM 으로 두 번 재시작하고 아직 크래시 루프.
func incidentFixture() *fakeReader {
	return &fakeReader{
		problems: []incident.Obs{
			podObs("api-1", -60, "healthy", "", true, 0),
			podObs("api-1", -20, "degraded", "OOMKilled", false, 1, "OOMKilled"),
			podObs("api-1", -18, "error", "CrashLoopBackOff", false, 2, "OOMKilled"),
			podObs("web-2", -40, "degraded", "ContainersNotReady", false, 0),
			podObs("web-2", -39.5, "healthy", "", true, 0),
		},
		owners: map[string]store.OwnerRow{
			"api-1": {UID: "api-1", Kind: "Pod", Namespace: "demo", Name: "api-1", OwnerRefs: []store.OwnerRef{{Kind: "Deployment", Name: "api", UID: "api", Controller: true}}},
			"api":   {UID: "api", Kind: "Deployment", Namespace: "demo", Name: "api"},
		},
		warnings: []store.WarningSum{
			{UID: "api-1", Reason: "BackOff", Message: "Back-off restarting failed container", Count: 9, Last: mins(-1)},
			{UID: "api-1", Reason: "Unhealthy", Message: "old", Count: 1, Last: mins(-300)}, // 장애 전 → 빠짐
		},
	}
}

func TestIncidents(t *testing.T) {
	f := incidentFixture()
	_, h := newTestServer(f)
	var out struct {
		Items []incidentItem
		More  bool
	}
	if code := get(t, h, "/api/v1/incidents?namespace=demo", &out); code != http.StatusOK {
		t.Fatalf("상태 %d", code)
	}
	if !f.lastProb.From.Equal(t0.Add(-24*time.Hour)) || !f.lastProb.To.Equal(t0) || *f.lastProb.Namespace != "demo" {
		t.Errorf("기본 범위는 지난 24시간: %+v", f.lastProb)
	}
	if len(out.Items) != 1 {
		t.Fatalf("배포 중 잠깐(web)은 빠지고 api 하나: %+v", out.Items)
	}
	it := out.Items[0]
	if it.Root.Name != "api" || it.End != nil || !it.Severe || it.Restarts != 2 || it.OOMKills != 2 || !it.Start.Equal(mins(-20)) {
		t.Errorf("진행 중인 OOM 장애: %+v", it)
	}
	if it.Reasons[0].Reason != "OOMKilled" || it.MemberCount != 1 || it.Members[0].End != nil {
		t.Errorf("대표 이유와 리소스: %+v", it)
	}
	if len(it.Warnings) != 1 || it.Warnings[0].Reason != "BackOff" || it.Warnings[0].Resource.Name != "api-1" {
		t.Errorf("장애 동안의 경고만: %+v", it.Warnings)
	}
	if code := get(t, h, "/api/v1/incidents?from=2026-11-01T00:00:00Z&to=2026-11-30T00:00:00Z", nil); code != http.StatusBadRequest {
		t.Errorf("7일 넘는 범위: %d", code)
	}
}

func TestChangesMarkTransient(t *testing.T) {
	f := incidentFixture()
	healthy, bad := "healthy", "degraded"
	f.changes = []store.ChangeRow{
		{Seq: 3, ObservedAt: mins(-39.5), Change: "Updated", UID: "web-2", Kind: "Pod", Status: "healthy", PrevStatus: &bad},
		{Seq: 2, ObservedAt: mins(-40), Change: "Updated", UID: "web-2", Kind: "Pod", Status: "degraded", Reason: "ContainersNotReady", PrevStatus: &healthy},
		{Seq: 1, ObservedAt: mins(-20), Change: "Updated", UID: "api-1", Kind: "Pod", Status: "degraded", Reason: "OOMKilled", PrevStatus: &healthy},
	}
	_, h := newTestServer(f)
	var page struct{ Items []changeItem }
	get(t, h, "/api/v1/changes?onlyStatus=true", &page)
	if !page.Items[0].Transient || !page.Items[1].Transient || page.Items[2].Transient {
		t.Fatalf("web 의 잠깐 전환만 표시: %+v", page.Items)
	}
	if page.Items[0].Phase != phaseBrief {
		t.Errorf("그 무렵 새 Pod 가 없으면 배포 과정이라고 하지 않는다: %+v", page.Items[0])
	}
}

// 배포 과정: 새 Pod 가 아직 뜨는 중이거나, 같은 워크로드가 새 Pod 를 만드는 동안 예전 Pod 가 준비에서 빠진 것.
func TestChangesMarkRollout(t *testing.T) {
	owned := func(uid string) store.OwnerRow {
		return store.OwnerRow{UID: uid, Kind: "Pod", Namespace: "demo", Name: uid, OwnerRefs: []store.OwnerRef{{Kind: "Deployment", Name: "web", UID: "web", Controller: true}}}
	}
	born := podObs("new", -3, "pending", "Pending", false, 0)
	born.Created = true
	slow := podObs("slow", -9, "pending", "Pending", false, 0)
	slow.Created = true
	f := &fakeReader{
		problems: []incident.Obs{
			born, podObs("new", -2, "degraded", "ContainersNotReady", false, 0), // 아직 준비 전
			podObs("old", -60, "healthy", "", true, 0), podObs("old", -2, "degraded", "ContainersNotReady", false, 0), // 배포 중에 서비스에서 빠짐
			podObs("other", -60, "healthy", "", true, 0), podObs("other", -2, "degraded", "ContainersNotReady", false, 0), // 배포가 없는데 준비 안 됨
			slow, podObs("slow", -1, "healthy", "", true, 0), // 뜨는 데 8분
		},
		owners:    map[string]store.OwnerRow{"new": owned("new"), "old": owned("old"), "web": {UID: "web", Kind: "Deployment", Namespace: "demo", Name: "web"}},
		creations: []store.Creation{{UID: "new", At: mins(-3)}},
	}
	healthy, pending := "healthy", "pending"
	f.changes = []store.ChangeRow{
		{Seq: 5, ObservedAt: mins(-1), Change: "Updated", UID: "slow", Kind: "Pod", Status: "healthy", PrevStatus: &pending},
		{Seq: 4, ObservedAt: mins(-2), Change: "Updated", UID: "other", Kind: "Pod", Status: "degraded", PrevStatus: &healthy},
		{Seq: 3, ObservedAt: mins(-2), Change: "Updated", UID: "old", Kind: "Pod", Status: "degraded", PrevStatus: &healthy},
		{Seq: 1, ObservedAt: mins(-3), Change: "Created", UID: "new", Kind: "Pod", Status: "pending"},
	}
	_, h := newTestServer(f)
	var page struct{ Items []changeItem }
	get(t, h, "/api/v1/changes?onlyStatus=true", &page)
	got := map[string]string{}
	for _, c := range page.Items {
		got[c.Resource.UID] = c.Phase
	}
	want := map[string]string{"slow": phaseRollout, "other": "", "old": phaseRollout, "new": phaseRollout}
	if !maps.Equal(got, want) {
		t.Errorf("갈래: %v, 기대 %v", got, want)
	}
}

func TestTimelineBadCountsIncidentsOnly(t *testing.T) {
	f := incidentFixture()
	f.buckets = []store.Bucket{{Index: 20, Bad: 9, Changes: 9}} // 관측 수로 센 예전 값은 무시한다
	_, h := newTestServer(f)
	var out struct{ Buckets []bucketItem }
	get(t, h, "/api/v1/timeline?from=2026-11-30T09:00:00Z&to=2026-11-30T10:00:00Z&buckets=60", &out)
	if out.Buckets[20].Bad != 0 || out.Buckets[20].Changes != 9 {
		t.Errorf("web 의 잠깐(20분)은 나빠짐이 아니다: %+v", out.Buckets[20])
	}
	if out.Buckets[40].Bad != 1 || out.Buckets[59].Bad != 1 || out.Buckets[39].Bad != 0 {
		t.Errorf("api 는 40분부터 끝까지: %+v %+v", out.Buckets[39], out.Buckets[40])
	}
}

func TestFoldApps(t *testing.T) {
	app := incident.Incident{Root: incident.Ref{UID: "a", Kind: "Application", Name: "n8n-app"}, Start: mins(-50), End: mins(-38),
		Stretches: []incident.Stretch{{Ref: incident.Ref{UID: "a", Kind: "Application"}, Start: mins(-50), End: mins(-38), Reasons: []string{"Progressing"}}}}
	dep := incident.Incident{Root: incident.Ref{UID: "d", Kind: "Deployment", Namespace: "aiops", Name: "n8n"}, Start: mins(-49), End: mins(-40),
		Stretches: []incident.Stretch{{Ref: incident.Ref{UID: "p"}, Start: mins(-49), End: mins(-40), Reasons: []string{"NoAvailableReplicas"}}}}
	other := incident.Incident{Root: incident.Ref{UID: "o", Kind: "Deployment", Namespace: "aiops", Name: "web"}, Start: mins(-49), End: mins(-40)}
	got := foldApps([]incident.Incident{app, other, dep}, map[string][]string{"a": {"Deployment/aiops/n8n"}})
	if len(got) != 2 || got[1].Root.UID != "d" || len(got[1].Stretches) != 2 || !got[1].Start.Equal(mins(-50)) || !got[1].End.Equal(mins(-38)) {
		t.Fatalf("앱 장애는 같은 때의 n8n 장애로: %+v", got)
	}
	late := app
	late.Start, late.End = mins(-200), mins(-190)
	if got := foldApps([]incident.Incident{late, dep}, map[string][]string{"a": {"Deployment/aiops/n8n"}}); len(got) != 2 {
		t.Errorf("때가 다르면 따로: %+v", got)
	}
}

// 보는 구간이 시작할 때 이미 나빴던 리소스: 시작을 구간 경계로 자르지 않고 실제로 나빠진 때를 거슬러 찾는다.
func TestIncidentsFindTheTrueStart(t *testing.T) {
	f := &fakeReader{}
	pod := func(at time.Duration, status, reason string) incident.Obs {
		return incident.Obs{UID: "p1", Kind: "Pod", Namespace: "demo", Name: "web-1", At: t0.Add(at), Status: status, Reason: reason}
	}
	f.problems = []incident.Obs{
		pod(-30*time.Hour, "healthy", ""),
		pod(-26*time.Hour, "error", "Quarantined"), // 실제로 나빠진 때 (보는 구간 밖)
		pod(-25*time.Hour, "error", "Quarantined"), // 같은 상태의 다음 관측
		pod(-2*time.Hour, "healthy", ""),
	}
	_, h := newTestServer(f)
	var out struct {
		Items []struct {
			Start   time.Time
			Reasons []struct{ Reason string }
		}
	}
	get(t, h, "/api/v1/incidents?from="+t0.Add(-24*time.Hour).Format(time.RFC3339)+"&to="+t0.Format(time.RFC3339), &out)
	if len(out.Items) != 1 || !out.Items[0].Start.Equal(t0.Add(-26*time.Hour)) {
		t.Fatalf("시작이 잘렸다: %+v", out.Items)
	}
}
