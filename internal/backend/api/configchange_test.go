package api

import (
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestChangedBefore(t *testing.T) {
	pod := func(uid, status, owner string) store.ResourceRow {
		return withJSON(row(uid, "Pod", "a", uid, status, owner), map[string]any{"spec": map[string]any{
			"uses": map[string]any{"configMaps": []string{"conf"}}}})
	}
	s := NewState(t0, []store.ResourceRow{
		row("conf", "ConfigMap", "a", "conf", "unknown"),
		row("web", "StatefulSet", "a", "web", "degraded"), row("api", "StatefulSet", "a", "api", "error"),
		row("old", "StatefulSet", "a", "old", "error"), row("late", "StatefulSet", "a", "late", "error"), row("new", "StatefulSet", "a", "new", "error"),
		pod("web-0", "degraded", "web"), pod("web-1", "error", "web"), pod("web-2", "healthy", "web"),
		pod("api-0", "error", "api"), pod("old-0", "error", "old"), pod("late-0", "error", "late"), pod("new-0", "error", "new"),
	})
	at := func(m int) time.Time { return t0.Add(time.Duration(m) * time.Minute) }
	since := map[string]time.Time{
		"web-0": at(12), "web-1": at(15), // 두 번째 변경 뒤
		"api-0":  at(5),  // 첫 번째 변경 뒤
		"old-0":  at(-1), // 변경보다 먼저 시작됐다
		"late-0": at(71), // 1시간이 넘었다
		// new-0 은 시작 시각을 모른다
	}
	users := s.problemUsers(nil, s.configMapsOf)
	from, to, ok := configWindow(users, since)
	if !ok || !from.Equal(at(-61)) || !to.Equal(at(71)) {
		t.Fatalf("구간 %v ~ %v %v", from, to, ok)
	}
	got := s.changedBefore(users, []store.ConfigChange{
		{UID: "gone", At: at(11), Keys: []string{"x"}}, {UID: "conf", At: at(10), Keys: []string{"b"}, Hidden: true}, {UID: "conf", At: at(0)}})
	if len(got) != 2 || !got[0].At.Equal(at(10)) || !got[0].KeysHidden || !got[1].At.Equal(at(0)) || got[1].Keys == nil {
		t.Fatalf("변경: %+v", got)
	}
	if a := got[0].Affected; len(a) != 1 || a[0].Root.UID != "web" || a[0].Pods != 2 || a[0].Status != StatusError || !a[0].Since.Equal(at(12)) {
		t.Errorf("두 번째 변경의 워크로드: %+v", a)
	}
	if a := got[1].Affected; len(a) != 1 || a[0].Root.UID != "api" {
		t.Errorf("첫 번째 변경의 워크로드: %+v", a)
	}
	if _, _, ok := configWindow(users, nil); ok {
		t.Error("시작 시각을 모르면 찾지 않는다")
	}
}
