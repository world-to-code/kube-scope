package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
	"github.com/world-to-code/kube-scope/internal/backend/tetragon"
)

func TestOriginalApp(t *testing.T) {
	for raw, want := range map[string]string{
		`{"app.kubernetes.io/name":"demo-app","pod-template-hash":"7c9"}`: "demo-app",
		`{"app":"legacy"}`: "legacy",
		`{"app.kubernetes.io/name":"cut","x":"aaaaaaaa`: "cut", // 300자에서 잘린 것
		`{}`:      "",
		`garbage`: "",
	} {
		if got := originalApp(raw); got != want {
			t.Errorf("%s: %q, want %q", raw, got, want)
		}
	}
}

func TestQuarantines(t *testing.T) {
	at := time.Date(2026, 12, 4, 1, 0, 0, 0, time.UTC)
	held := `{"meta":{"labels":{"kubescope.io/quarantine":"true"},"annotations":{` +
		`"kubescope.io/quarantined-at":"2026-12-04T00:10:00.000Z","kubescope.io/reason":"웹셸 의심 (DemoWebshell)",` +
		`"kubescope.io/original-labels":"{\"app.kubernetes.io/name\":\"demo-app\"}"}},"status":{"phase":"Running"},"spec":{"nodeName":"n1"}}`
	pod := func(uid string) store.ResourceRow {
		return store.ResourceRow{UID: uid, Kind: "Pod", Namespace: "demo", Name: "demo-app-" + uid, ObservedAt: at, StatusJSON: []byte(held)}
	}
	gone := pod("b")
	gone.Deleted = true
	gone.StatusJSON = []byte(strings.Replace(held, `"annotations":{`, `"annotations":{"kubescope.io/deleted-by":"attack-runner (시험 파드, 격리 3시간 뒤 자동 삭제)",`, 1))
	released := pod("c")
	released.StatusJSON = []byte(`{"meta":{"labels":{"app":"x"}},"status":{"phase":"Running"}}`)
	f := &fakeReader{quarantine: []store.QuarantineRow{
		{Pod: pod("a"), Last: pod("a"), Owner: &store.OwnerRef{UID: "rs", Kind: "ReplicaSet", Name: "demo-app-7c9"}, Workload: &store.OwnerRef{UID: "dep", Kind: "Deployment", Name: "demo-app"}},
		{Pod: pod("b"), Last: gone},
		{Pod: pod("c"), Last: released},
	}}
	_, h := newTestServer(f)
	var got quarantineList
	if code := get(t, h, "/api/v1/quarantine", &got); code != 200 || len(got.Items) != 3 {
		t.Fatalf("%d %+v", code, got)
	}
	a := got.Items[0]
	if a.App != "demo-app" || a.Reason != "웹셸 의심 (DemoWebshell)" || a.State != "held" || a.Node != "n1" || a.Phase != "Running" ||
		a.QuarantinedAt == nil || !a.QuarantinedAt.Equal(time.Date(2026, 12, 4, 0, 10, 0, 0, time.UTC)) || a.Workload == nil || a.Workload.UID != "dep" {
		t.Errorf("격리 중: %+v", a)
	}
	if got.Items[1].State != "gone" || got.Items[2].State != "released" || got.Items[1].Workload != nil ||
		got.Items[1].DeletedBy != "attack-runner (시험 파드, 격리 3시간 뒤 자동 삭제)" || got.Items[0].DeletedBy != "" || got.Items[0].QuarantinedBy != "" {
		t.Errorf("상태: %+v %+v", got.Items[1], got.Items[2])
	}
	if !got.To.After(got.From) || got.To.Sub(got.From) != quarantineWindow {
		t.Errorf("구간: %v ~ %v", got.From, got.To)
	}
}

func TestQuarantineStory(t *testing.T) {
	q := time.Date(2026, 12, 4, 0, 10, 0, 0, time.UTC)
	// 사람이 알림 카드의 격리 버튼으로 격리했다 (격리 도구가 누른 사람을 어노테이션으로 남김)
	held := `{"meta":{"labels":{"kubescope.io/quarantine":"true"},"annotations":{"kubescope.io/quarantined-at":"2026-12-04T00:10:00Z","kubescope.io/quarantined-by":"U0TESTUSER1"}}}`
	pod := store.ResourceRow{UID: "a", Kind: "Pod", Namespace: "demo", Name: "web-a", ObservedAt: q, StatusJSON: []byte(held)}
	f := &fakeReader{quarantine: []store.QuarantineRow{{Pod: pod, Last: pod, Owner: &store.OwnerRef{UID: "rs", Kind: "ReplicaSet", Name: "web-7c9"}}},
		obs: []store.ObservationRow{
			{ResourceRow: store.ResourceRow{UID: "b", Kind: "Pod", Namespace: "demo", Name: "web-b", ObservedAt: q.Add(3 * time.Second), OwnerRefs: []store.OwnerRef{{UID: "rs", Controller: true}}}, Change: "Created"},
			{ResourceRow: store.ResourceRow{UID: "c", Kind: "Pod", Namespace: "demo", Name: "other", ObservedAt: q.Add(time.Second)}, Change: "Created"},
		}}
	loki := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		line := `{"process_kprobe":{"process":{"exec_id":"e","binary":"/usr/bin/su","arguments":"root","pod":{"namespace":"demo","name":"web-a"}},"policy_name":"privesc-block","action":"KPROBE_ACTION_SIGKILL"},"time":"2026-12-04T00:09:00Z"}`
		b, _ := json.Marshal(map[string]any{"data": map[string]any{"result": []any{map[string]any{"values": [][2]string{{"1", line}}}}}})
		_, _ = w.Write(b)
	}))
	defer loki.Close()
	f.commands = []store.TerminalCommand{{At: q.Add(-time.Minute), User: "kim", Container: "php", Session: "s1", Command: "cat /etc/shadow"}}
	s, h := newTestServer(f)
	s.now = func() time.Time { return q.Add(time.Hour) }
	var got quarantineStory
	// Tetragon 없이도 KubeScope 터미널에서 친 명령은 보인다
	if code := get(t, h, "/api/v1/quarantine/a", &got); code != 200 || got.Security.State != "not_configured" || len(got.Security.Events) != 1 ||
		got.Security.Events[0].Source != "kubescope" || got.Security.Events[0].User != "kim" || !slices.Equal(got.Security.Sources, []string{"kubescope"}) {
		t.Fatalf("Loki 없음: %d %+v", code, got.Security)
	}
	kinds := []string{}
	for _, l := range got.Life {
		kinds = append(kinds, l.Kind)
	}
	if len(kinds) != 2 || kinds[0] != "quarantined" || kinds[1] != "replaced" || got.Life[1].Ref.UID != "b" {
		t.Errorf("경과: %+v", got.Life)
	}
	if got.Life[0].Person != "U0TESTUSER1" || got.Quarantine.QuarantinedBy != "U0TESTUSER1" {
		t.Errorf("사람이 격리: %+v %+v", got.Life[0], got.Quarantine)
	}
	c, err := tetragon.New(loki.URL, `{job="tetragon"}`)
	if err != nil {
		t.Fatal(err)
	}
	s.WithTetragon(c)
	got = quarantineStory{}
	if get(t, h, "/api/v1/quarantine/a", &got); got.Security.State != "ok" || len(got.Security.Events) != 2 || got.Security.Events[0].Process != "cat /etc/shadow" ||
		got.Security.Events[1].Process != "/usr/bin/su root" || !slices.Equal(got.Security.Sources, []string{"kubescope", "tetragon"}) ||
		!got.Security.To.Equal(q.Add(securityAfter)) {
		t.Errorf("실행 시도: %+v", got.Security)
	}
	f.noLogs = true
	got = quarantineStory{}
	if get(t, h, "/api/v1/quarantine/a", &got); got.Security.State != "forbidden" || len(got.Security.Events) != 0 {
		t.Errorf("로그 권한 없음: %+v", got.Security)
	}
	if code := get(t, h, "/api/v1/quarantine/zzz", nil); code != 404 {
		t.Errorf("없는 것: %d", code)
	}
}

// 격리한 도구(n8n)와 격리 뒤 상태 검사 실패로 인한 재시작.
func TestQuarantineStoryAfter(t *testing.T) {
	q := time.Date(2026, 12, 4, 0, 10, 0, 0, time.UTC)
	// 사람이 알림 카드의 격리 버튼으로 격리했다 (격리 도구가 누른 사람을 어노테이션으로 남김)
	held := `{"meta":{"labels":{"kubescope.io/quarantine":"true"},"annotations":{"kubescope.io/quarantined-at":"2026-12-04T00:10:00Z","kubescope.io/quarantined-by":"U0TESTUSER1"}}}`
	pod := store.ResourceRow{UID: "a", Kind: "Pod", Namespace: "demo", Name: "web-a", ObservedAt: q, StatusJSON: []byte(held)}
	row := func(m int, restarts int, last, waiting string) store.ResourceRow {
		cs := map[string]any{"name": "app", "restartCount": restarts, "state": map[string]any{"waiting": map[string]any{"reason": waiting}}}
		if last != "" {
			cs["lastState"] = map[string]any{"terminated": map[string]any{"reason": last, "exitCode": 0}}
		}
		return store.ResourceRow{UID: "a", Kind: "Pod", ObservedAt: q.Add(time.Duration(m) * time.Minute), StatusJSON: jsonOf(map[string]any{
			"status": map[string]any{"containerStatuses": []any{cs}},
			"managers": []any{
				map[string]any{"manager": "kube-controller-manager", "operation": "Update", "time": q.Add(-48 * time.Hour)},
				map[string]any{"manager": "n8n", "operation": "Update", "time": q.Add(time.Second)},
			}})}
	}
	f := &fakeReader{quarantine: []store.QuarantineRow{{Pod: pod, Last: pod}},
		subtree:  []store.ResourceRow{row(-5, 0, "", ""), row(2, 1, "Completed", ""), row(30, 7, "Completed", "CrashLoopBackOff")},
		warnings: []store.WarningSum{{UID: "a", Reason: "Unhealthy", Message: "Liveness probe failed: context deadline exceeded", Count: 21}}}
	s, h := newTestServer(f)
	s.now = func() time.Time { return q.Add(time.Hour) }
	var got quarantineStory
	if code := get(t, h, "/api/v1/quarantine/a", &got); code != 200 {
		t.Fatalf("상태 %d", code)
	}
	var jail, again *lifeStep
	for i := range got.Life {
		switch got.Life[i].Kind {
		case "quarantined":
			jail = &got.Life[i]
		case "restarted":
			again = &got.Life[i]
		}
	}
	if jail == nil || jail.By != "n8n" {
		t.Errorf("격리한 도구: %+v", got.Life)
	}
	if again == nil || again.Count != 7 || !again.At.Equal(q.Add(2*time.Minute)) || again.Reason != "Completed" || again.Waiting != "CrashLoopBackOff" || again.Unhealthy != 21 || !strings.HasPrefix(again.Probe, "Liveness") {
		t.Errorf("격리 뒤 재시작: %+v", again)
	}
}
