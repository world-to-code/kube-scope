package api

import (
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestSharedProblems(t *testing.T) {
	pod := func(uid, ns, status, node, pvc string, owners ...string) store.ResourceRow {
		return withJSON(row(uid, "Pod", ns, uid, status, owners...), map[string]any{"spec": map[string]any{
			"nodeName": node, "uses": map[string]any{"persistentVolumeClaims": []string{pvc}}}})
	}
	s := NewState(t0, []store.ResourceRow{
		row("n1", "Node", "", "n1", "error"), row("n2", "Node", "", "n2", "healthy"),
		row("web", "StatefulSet", "a", "web", "degraded"),
		pod("web-0", "a", "degraded", "n1", "", "web"), pod("web-1", "a", "error", "n1", "", "web"),
		pod("web-2", "a", "error", "n2", "", "web"), // 정상 노드
		pod("fine", "a", "healthy", "n1", ""),       // 문제가 없는 Pod
		pod("static", "b", "error", "n1", "", "n1"), // 소유자가 Node 인 static Pod
		pod("db", "b", "pending", "n2", "data"),     // PVC 와 PV 가 모두 문제면 PV 만
		withJSON(row("pvc", "PersistentVolumeClaim", "b", "data", "error"), map[string]any{"spec": map[string]any{"volumeName": "pv"}}),
		row("pv", "PersistentVolume", "", "pv", "error"),
	})
	got := s.sharedProblems(nil)
	if len(got) != 2 || got[0].Resource.UID != "n1" || got[1].Resource.UID != "pv" {
		t.Fatalf("묶음: %+v", got)
	}
	if a := got[0].Affected; len(a) != 2 || a[0].Root.UID != "web" || a[0].Pods != 2 || a[0].Status != StatusError || a[1].Root.UID != "static" {
		t.Errorf("노드의 워크로드: %+v", a)
	}
	ns := "b"
	if got := s.sharedProblems(&ns); len(got) != 2 || len(got[0].Affected) != 1 || len(got[1].Affected) != 1 {
		t.Errorf("네임스페이스 b: %+v", got)
	}
	if got := sample().sharedProblems(nil); len(got) != 0 {
		t.Errorf("정상인 노드는 잇지 않는다: %+v", got)
	}
}

func TestEarliestNeedsEveryTime(t *testing.T) {
	since := map[string]time.Time{"a": t0.Add(time.Minute), "b": t0}
	if got := earliest(since, "a", "b"); got == nil || !got.Equal(t0) {
		t.Errorf("가장 이른 시각: %v", got)
	}
	if got := earliest(since, "a", "x"); got != nil {
		t.Errorf("하나라도 모르면 모른다: %v", got)
	}
}
