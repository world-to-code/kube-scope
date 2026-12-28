package store

import (
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
)

// 해소를 받지 못한 알림: 대상이 지워졌거나 오래 다시 오지 않으면 끝낸다. 이어지는 알림과 보안 관제의 경보는 두어야 한다.
func TestEndAlerts(t *testing.T) {
	s, ctx := open(t)
	now := time.Now()
	ob := func(uid, kind, name, rv string, ev normalizer.EventType, at time.Time) normalizer.ResourceObservation {
		o := obs(uid, rv, ev, at)
		o.Kind, o.Namespace, o.Name, o.OwnerReferences = kind, "demo", name, nil
		return o
	}
	created, deleted := normalizer.EventTypeCreated, normalizer.EventTypeDeleted
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{
		ob("a", "Pod", "gone", "1", created, now.Add(-5*time.Hour)), ob("a", "Pod", "gone", "2", deleted, now.Add(-time.Hour)),
		ob("b", "Pod", "alive", "1", created, now.Add(-5*time.Hour)),
		ob("c", "Pod", "pg-0", "1", created, now.Add(-5*time.Hour)), ob("c", "Pod", "pg-0", "2", deleted, now.Add(-time.Hour)),
		ob("d", "Pod", "pg-0", "3", created, now.Add(-time.Hour)), // 같은 이름으로 다시 생김
		ob("e", "Pod", "just", "1", created, now.Add(-5*time.Hour)), ob("e", "Pod", "just", "2", deleted, now.Add(-time.Minute)),
	}); err != nil {
		t.Fatal(err)
	}
	alert := func(fp, source string, l map[string]string) Incoming {
		if l != nil {
			l["namespace"] = "demo"
		}
		return Incoming{Source: source, Kind: "alert", Fingerprint: fp, Status: "firing", Title: fp, Labels: l}
	}
	if _, err := s.Deliver(ctx, []Incoming{
		alert("gone", "alertmanager", map[string]string{"pod": "gone"}),
		alert("alive", "alertmanager", map[string]string{"pod": "alive"}),
		alert("again", "alertmanager", map[string]string{"pod": "pg-0"}),
		alert("just", "alertmanager", map[string]string{"pod": "just"}),
		alert("unknown", "alertmanager", map[string]string{"pod": "never-seen"}),
		alert("other", "alertmanager", map[string]string{"pod": "gone", "cluster": "elsewhere"}),
		alert("silent", "alertmanager", nil),
		alert("fresh", "alertmanager", map[string]string{"pod": "gone"}),
		alert("siem/1", "siem", map[string]string{"pod": "gone"}),
	}); err != nil {
		t.Fatal(err)
	}
	for fp, ago := range map[string]time.Duration{"silent": 30 * time.Hour, "siem/1": 30 * time.Hour, "fresh": 0} {
		if _, err := s.pool.Exec(ctx, `update channel_message set updated_at = $2 where fingerprint = $1`, fp, now.Add(-ago)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.pool.Exec(ctx, `update channel_message set updated_at = $1 where fingerprint not in ('silent', 'siem/1', 'fresh')`, now.Add(-20*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if n, err := s.EndAlerts(ctx, "default", now, 0); err != nil || n != 1 {
		t.Fatalf("오래된 것을 보지 않음: %d %v", n, err)
	}
	if n, err := s.EndAlerts(ctx, "default", now, 25*time.Hour); err != nil || n != 1 {
		t.Fatalf("오래된 것: %d %v", n, err)
	}
	rows, err := s.pool.Query(ctx, `select fingerprint, coalesce(labels->>'ended_by', '') from channel_message where status = 'resolved' and ends_at is not null`)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for rows.Next() {
		var fp, why string
		if err := rows.Scan(&fp, &why); err != nil {
			t.Fatal(err)
		}
		got[fp] = why
	}
	if len(got) != 2 || got["gone"] != "target_gone" || got["silent"] != "silent" {
		t.Errorf("끝낸 알림: %v", got)
	}
	// 아직 이어지면 다시 발생 중이 되고 까닭은 지워진다
	if _, err := s.Deliver(ctx, []Incoming{alert("gone", "alertmanager", map[string]string{"pod": "gone"})}); err != nil {
		t.Fatal(err)
	}
	var status string
	var ended bool
	if err := s.pool.QueryRow(ctx, `select status, labels ? 'ended_by' from channel_message where fingerprint = 'gone'`).Scan(&status, &ended); err != nil || status != "firing" || ended {
		t.Errorf("다시 온 알림: %s %v %v", status, ended, err)
	}
}
