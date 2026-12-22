package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func jsonOf(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}

func deployRow(m float64, limit string, managers ...map[string]any) store.ResourceRow {
	return store.ResourceRow{UID: "api", Kind: "Deployment", Namespace: "demo", Name: "api", Status: "healthy", ObservedAt: mins(m), FirstSeenAt: mins(-500),
		StatusJSON: jsonOf(map[string]any{"spec": map[string]any{"replicas": 1, "template": map[string]any{"containers": []any{
			map[string]any{"name": "app", "image": "api:1", "resources": map[string]any{"limits": map[string]any{"memory": limit, "cpu": "500m"}}}}}},
			"managers": managers})}
}

func podRow(m float64, restarts int, last string, ready bool) store.ResourceRow {
	cs := map[string]any{"name": "app", "ready": ready, "restartCount": restarts}
	if last != "" {
		cs["lastState"] = map[string]any{"terminated": map[string]any{"reason": last, "exitCode": 137}}
	}
	return store.ResourceRow{UID: "api-1", Kind: "Pod", Namespace: "demo", Name: "api-1", Status: "healthy", ObservedAt: mins(m), FirstSeenAt: mins(-25),
		OwnerRefs: []store.OwnerRef{{Kind: "Deployment", Name: "api", UID: "api", Controller: true}},
		StatusJSON: jsonOf(map[string]any{
			"spec":   map[string]any{"nodeName": "w1", "containers": []any{map[string]any{"name": "app", "image": "api:1", "resources": map[string]any{"limits": map[string]any{"memory": "768Mi", "cpu": "500m"}}}}},
			"status": map[string]any{"containerStatuses": []any{cs}}})}
}

// 장애 25분 전 kubectl 로 메모리 한도를 1Gi → 768Mi 로 낮췄고, 그 뒤 한도까지 차서 OOMKilled 로 두 번 재시작했다.
func TestIncidentEvidenceOOM(t *testing.T) {
	f := incidentFixture()
	patch := map[string]any{"manager": "kubectl-patch", "operation": "Update", "time": mins(-45).Format(time.RFC3339)}
	f.rows = []store.ResourceRow{deployRow(-10, "768Mi", patch)}
	f.subtree = []store.ResourceRow{
		deployRow(-60, "1Gi"), deployRow(-45, "768Mi", patch),
		podRow(-25, 0, "", true), podRow(-20, 1, "OOMKilled", false), podRow(-18, 2, "OOMKilled", false),
	}
	f.usage = []store.PodUsage{{UID: "api-1", Namespace: "demo", Name: "api-1", Points: []store.UsagePoint{
		{At: mins(-22), CPUMicro: 100_000, MemoryBytes: 500 << 20}, {At: mins(-20.5), CPUMicro: 480_000, MemoryBytes: 767 << 20}}}}
	_, h := newTestServer(f)
	var ev struct {
		Findings   []finding
		Restarts   []restartItem
		Containers []containerLimits
		Diffs      []specDiff
		Edits      []editItem
	}
	if code := get(t, h, "/api/v1/incidents/evidence?root=api&start="+mins(-20).Format(time.RFC3339), &ev); code != http.StatusOK {
		t.Fatalf("상태 %d", code)
	}
	if len(ev.Restarts) != 2 || ev.Restarts[0].Reason != "OOMKilled" || *ev.Restarts[0].ExitCode != 137 {
		t.Fatalf("재시작 두 번: %+v", ev.Restarts)
	}
	if len(ev.Containers) != 1 || ev.Containers[0].MemoryMax != 768<<20 {
		t.Errorf("시작 때의 한도: %+v", ev.Containers)
	}
	if len(ev.Diffs) != 1 || ev.Diffs[0].What != "limits.memory" || ev.Diffs[0].From != "1Gi" || ev.Diffs[0].To != "768Mi" {
		t.Errorf("한도 변경: %+v", ev.Diffs)
	}
	if len(ev.Edits) != 1 || ev.Edits[0].Tool != "kubectl" {
		t.Errorf("도구: %+v", ev.Edits)
	}
	codes := map[string]finding{}
	for _, x := range ev.Findings {
		codes[x.Code] = x
	}
	oom, ok := codes["oom"]
	if !ok || oom.Level != "cause" || oom.Data["limit"] != "768Mi" || oom.Data["count"].(float64) != 2 || oom.Data["peakBytes"].(float64) != float64(767<<20) {
		t.Errorf("OOM 근거: %+v", oom)
	}
	if s := codes["spec"]; s.Level != "likely" || s.Data["tools"].([]any)[0] != "kubectl-patch" {
		t.Errorf("25분 전 변경은 원인일 수 있다: %+v", s)
	}
	if _, ok := codes["manual"]; ok {
		t.Errorf("한도 변경 줄이 kubectl 을 이미 말한다: %+v", ev.Findings)
	}
	if c := codes["cpu"]; c.Code != "cpu" {
		t.Errorf("CPU 한도(500m)의 96%%: %+v", ev.Findings)
	}
	if ev.Findings[0].Code != "oom" {
		t.Errorf("단정할 수 있는 것이 먼저: %+v", ev.Findings[0])
	}
	if code := get(t, h, "/api/v1/incidents/evidence?root=api", nil); code != http.StatusBadRequest {
		t.Errorf("start 없음: %d", code)
	}
}

func TestJudgeWarnings(t *testing.T) {
	pod := ResourceRef{UID: "p", Kind: "Pod", Name: "p"}
	ev := &evidence{Warnings: []incidentWarning{
		{Resource: pod, Reason: "FailedScheduling", Message: "0/3 nodes are available: 2 Insufficient memory, 1 Insufficient cpu.", Count: 3},
		{Resource: pod, Reason: "FailedAttachVolume", Message: "Multi-Attach error", Count: 2},
		{Resource: pod, Reason: "Unhealthy", Probe: "readiness", Message: "Readiness probe failed", Count: 9},
		{Resource: pod, Reason: "Unhealthy", Message: "Liveness probe failed: timeout", Count: 3}, // 검사 종류가 없는 옛 응답
		{Resource: pod, Reason: "Unhealthy", Probe: "startup", Message: "Startup probe failed", Count: 30},
	}}
	got := judge(ev, t0, nil)
	var codes []string
	for _, f := range got {
		codes = append(codes, f.Code+":"+f.Level)
	}
	if strings.Join(codes, ",") != "capacity:cause,volume:cause,readiness:likely,liveness:likely,startup:likely" {
		t.Fatalf("%v", codes)
	}
	if res := got[0].Data["resources"].([]string); len(res) != 2 || res[0] != "memory" {
		t.Errorf("모자란 자원: %v", res)
	}
}

// Pod 를 만들지 못한 FailedCreate: 할당량과 LimitRange 만 원인으로, 그 밖(권한 등)은 근거로 만들지 않는다.
func TestJudgeFailedCreate(t *testing.T) {
	rs := ResourceRef{UID: "r", Kind: "ReplicaSet", Namespace: "shop", Name: "web-5d9"}
	ev := &evidence{Warnings: []incidentWarning{
		{Resource: rs, Reason: "FailedCreate", Message: `Error creating: pods "web-5d9-x" is forbidden: exceeded quota: compute, requested: requests.memory=512Mi, used: requests.memory=1Gi, limited: requests.memory=1Gi`, Count: 7},
		{Resource: rs, Reason: "FailedCreate", Message: `Error creating: pods "web-5d9-y" is forbidden: maximum memory usage per Container is 1Gi, but limit is 2Gi`, Count: 2},
		{Resource: rs, Reason: "FailedCreate", Message: `Error creating: pods "web-5d9-z" is forbidden: error looking up service account shop/web: serviceaccount "web" not found`, Count: 1},
	}}
	got := judge(ev, t0, nil)
	var codes []string
	for _, f := range got {
		codes = append(codes, f.Code+":"+f.Level)
	}
	if strings.Join(codes, ",") != "quota:cause,limitrange:cause" {
		t.Fatalf("%v", codes)
	}
	if d := got[0].Data; d["quota"] != "compute" || d["requested"] != "requests.memory=512Mi" || d["used"] != "requests.memory=1Gi" || d["limited"] != "requests.memory=1Gi" {
		t.Errorf("할당량: %v", d)
	}
}

// 스로틀링: 잰 비율이 4분의 1 이상이면 후보, 잰 Pod 는 '한도 근처' 추정을 하지 않는다.
func TestJudgeThrottle(t *testing.T) {
	a := ResourceRef{UID: "a", Kind: "Pod", Name: "a"}
	b := ResourceRef{UID: "b", Kind: "Pod", Name: "b"}
	ev := &evidence{Throttle: []throttleItem{{Pod: a, Ratio: 0.6}, {Pod: b, Ratio: 0.05}},
		Usage: &usageResponse{Items: []podUsage{{UID: "b", Name: "b", Points: [][3]int64{{t0.Add(-time.Minute).Unix(), 990_000, 0}}}}}}
	limits := map[string]map[string]containerLimits{"b": {"app": {CPUMax: 1_000_000}}}
	var codes []string
	for _, f := range judge(ev, t0, limits) {
		codes = append(codes, f.Code+":"+f.Resource.UID)
	}
	if strings.Join(codes, ",") != "throttle:a" {
		t.Fatalf("%v", codes)
	}
}

// 장애 뒤에야 처음 본 위쪽 리소스(그 종류를 나중에 모으기 시작함)도 근거를 연다.
func TestEvidenceRootSeenLater(t *testing.T) {
	f := &fakeReader{rows: []store.ResourceRow{row("wf", "Workflow", "mlops", "train-1", "healthy")}, bornAt: map[string]time.Time{"wf": t0.Add(-time.Minute)}}
	s, h := newTestServer(f)
	s.now = func() time.Time { return t0 }
	start := t0.Add(-3 * time.Hour).Format(time.RFC3339)
	end := t0.Add(-2 * time.Hour).Format(time.RFC3339)
	if code := get(t, h, "/api/v1/incidents/evidence?root=wf&start="+start+"&end="+end, nil); code != http.StatusOK {
		t.Fatalf("상태 %d", code)
	}
}

// 다시 시작하지 않는 Pod(Job·Workflow): 0 이 아닌 코드로 끝난 컨테이너가 원인이다. 재시작으로 센 것과 겹치지 않는다.
func TestIncidentEvidenceExit(t *testing.T) {
	f := incidentFixture()
	f.rows = []store.ResourceRow{deployRow(-10, "768Mi")}
	failed := podRow(-15, 0, "", false)
	failed.StatusJSON = jsonOf(map[string]any{"status": map[string]any{"phase": "Failed", "containerStatuses": []any{
		map[string]any{"name": "main", "restartCount": 0, "state": map[string]any{"terminated": map[string]any{"reason": "Error", "exitCode": 1}}},
		map[string]any{"name": "ok", "restartCount": 0, "state": map[string]any{"terminated": map[string]any{"reason": "Completed", "exitCode": 0}}},
	}}})
	later := failed
	later.ObservedAt = mins(-10)
	f.subtree = []store.ResourceRow{deployRow(-60, "768Mi"), podRow(-25, 0, "", true), failed, later}
	_, h := newTestServer(f)
	var ev struct {
		Findings []finding
		Exits    []exitItem
	}
	if code := get(t, h, "/api/v1/incidents/evidence?root=api&start="+mins(-20).Format(time.RFC3339), &ev); code != http.StatusOK {
		t.Fatalf("상태 %d", code)
	}
	if len(ev.Exits) != 1 || ev.Exits[0].Container != "main" || ev.Exits[0].ExitCode != 1 {
		t.Fatalf("한 번만, 0 이 아닌 것만: %+v", ev.Exits)
	}
	var exit *finding
	for i := range ev.Findings {
		if ev.Findings[i].Code == "exit" {
			exit = &ev.Findings[i]
		}
	}
	if exit == nil || exit.Level != "cause" || exit.Container != "main" {
		t.Fatalf("%+v", ev.Findings)
	}
}

// KubeScope 에서 한도를 바꾼 사람이 근거에 나온다. 범위 밖의 다른 리소스 기록은 나오지 않는다.
func TestEvidenceKubeScopeActor(t *testing.T) {
	f := incidentFixture()
	edit := map[string]any{"manager": "kubescope", "operation": "Update", "time": mins(-12).Format(time.RFC3339)}
	f.rows = []store.ResourceRow{deployRow(-10, "768Mi", edit)}
	f.subtree = []store.ResourceRow{deployRow(-60, "1Gi"), deployRow(-12, "768Mi", edit), podRow(-11, 0, "", true), podRow(-5, 1, "OOMKilled", false)}
	f.actors = []store.ChangeActor{
		{At: mins(-12), Actor: "김운영", Login: "kim", Action: "resource.patch", Target: "demo/api", UID: "api"},
		{At: mins(-12), Actor: "남", Login: "other", Action: "resource.patch", Target: "demo/web", UID: "web"},
	}
	_, h := newTestServer(f)
	var ev struct{ Findings []finding }
	if code := get(t, h, "/api/v1/incidents/evidence?root=api&start="+mins(-5).Format(time.RFC3339), &ev); code != http.StatusOK {
		t.Fatalf("상태 %d", code)
	}
	var got []finding
	for _, x := range ev.Findings {
		if x.Code == "kubescope" {
			got = append(got, x)
		}
	}
	if len(got) != 1 || got[0].Data["login"] != "kim" || got[0].Data["action"] != "resource.patch" || got[0].Level != "likely" {
		t.Errorf("KubeScope 에서 바꾼 사람: %+v", got)
	}
}

// API 서버 감사 로그가 있으면 kubectl 직접 수정에 사람과 명령, 바꾼 칸이 붙고, 도구 이름만 있는 줄은 빠진다.
func TestEvidenceK8sAudit(t *testing.T) {
	f := incidentFixture()
	patch := map[string]any{"manager": "kubectl-patch", "operation": "Update", "time": mins(-12).Format(time.RFC3339)}
	f.rows = []store.ResourceRow{deployRow(-10, "768Mi", patch)}
	f.subtree = []store.ResourceRow{deployRow(-60, "768Mi"), deployRow(-12, "768Mi", patch), podRow(-11, 0, "", true), podRow(-5, 1, "OOMKilled", false)}
	f.k8sAudit = []store.K8sAudit{{At: mins(-12), User: "kim@corp", Groups: []string{"ops"}, Verb: "patch", Resource: "deployments", Namespace: "demo", Name: "api",
		FieldManager: "kubectl-patch", UserAgent: "kubectl/v1.31.0 (linux/amd64)", SourceIP: "10.0.0.5", Changes: []string{"spec.template.metadata.annotations.x"}}}
	_, h := newTestServer(f)
	var ev struct{ Findings []finding }
	if code := get(t, h, "/api/v1/incidents/evidence?root=api&start="+mins(-5).Format(time.RFC3339), &ev); code != http.StatusOK {
		t.Fatalf("상태 %d", code)
	}
	codes := map[string]finding{}
	for _, x := range ev.Findings {
		codes[x.Code] = x
	}
	k, ok := codes["k8saudit"]
	if !ok || k.Data["user"] != "kim@corp" || k.Data["command"] != "kubectl patch" || k.Data["sourceIP"] != "10.0.0.5" {
		t.Errorf("감사 로그의 사람과 명령: %+v", ev.Findings)
	}
	if _, ok := codes["manual"]; ok {
		t.Errorf("같은 변경의 도구 이름만 있는 줄은 뺀다: %+v", ev.Findings)
	}
}
