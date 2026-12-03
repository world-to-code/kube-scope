package api

import (
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestOriginalApp(t *testing.T) {
	for raw, want := range map[string]string{
		`{"app.kubernetes.io/name":"demo-app","pod-template-hash":"7c9"}`: "demo-app",
		`{"app":"legacy"}`: "legacy",
		`{"app.kubernetes.io/name":"cut","x":"aaaaaaaa`: "cut", // 300자에서 잘린 것
		`{}`:     "",
		`garbage`: "",
	} {
		if got := originalApp(raw); got != want {
			t.Errorf("%s: %q, want %q", raw, got, want)
		}
	}
}

func TestQuarantines(t *testing.T) {
	at := time.Date(2026, 12, 4, 1, 0, 0, 0, time.UTC)
	held := `{"meta":{"labels":{"security.kube-chatops/quarantine":"true"},"annotations":{` +
		`"security.kube-chatops/quarantined-at":"2026-12-04T00:10:00.000Z","security.kube-chatops/reason":"웹셸 의심 (DemoWebshell)",` +
		`"security.kube-chatops/original-labels":"{\"app.kubernetes.io/name\":\"demo-app\"}"}},"status":{"phase":"Running"},"spec":{"nodeName":"n1"}}`
	pod := func(uid string) store.ResourceRow {
		return store.ResourceRow{UID: uid, Kind: "Pod", Namespace: "demo", Name: "demo-app-" + uid, ObservedAt: at, StatusJSON: []byte(held)}
	}
	gone := pod("b")
	gone.Deleted = true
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
	if got.Items[1].State != "gone" || got.Items[2].State != "released" || got.Items[1].Workload != nil {
		t.Errorf("상태: %+v %+v", got.Items[1], got.Items[2])
	}
	if !got.To.After(got.From) || got.To.Sub(got.From) != quarantineWindow {
		t.Errorf("구간: %v ~ %v", got.From, got.To)
	}
}
