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

func TestConfigSteps(t *testing.T) {
	obs := func(uid, change, doc string, snapshot bool) store.ObservationRow {
		r := row(uid, "ConfigMap", "a", uid, "unknown")
		r.StatusJSON, r.ObservedAt = []byte(doc), t0.Add(1500*time.Millisecond)
		return store.ObservationRow{ResourceRow: r, Change: change, Snapshot: snapshot}
	}
	related := []*storyMember{{ResourceRef: ResourceRef{UID: "conf", Kind: "ConfigMap"}}, {ResourceRef: ResourceRef{UID: "svc", Kind: "Service"}}}
	got := configSteps([]store.ObservationRow{
		obs("conf", "Updated", `{"changedKeys":[],"keysHidden":true}`, false), // 바뀐 키를 하나도 볼 수 없다
		obs("conf", "Updated", `{"changedKeys":["a"],"changedKeysMore":true}`, false),
		obs("conf", "Updated", `{"dataKeys":["a"]}`, false),
		obs("conf", "Updated", `{"changedKeys":["a"]}`, true),
		obs("conf", "Created", `{"changedKeys":["a"]}`, false),
		obs("other", "Updated", `{"changedKeys":["a"]}`, false), // 이 워크로드와 이어지지 않았다
		obs("svc", "Updated", `{"changedKeys":["a"]}`, false),
		obs("conf", "Updated", ``, false),
	}, related)
	if len(got) != 2 || !got[0].KeysHidden || len(got[0].Keys) != 0 || !got[1].KeysMore || len(got[1].Keys) != 1 || got[1].Type != "config" {
		t.Fatalf("단계: %+v", got)
	}
	// 관측한 시각을 그대로 쓴다. 우연히 초 단위로 떨어져도 옮기지 않는다.
	got[0].At = t0
	steps := []storyStep{{At: t0, Type: "event", Reason: "Started", Object: ResourceRef{UID: "p", Kind: "Pod"}}, got[1], got[0]}
	placeSteps(steps, nil, t0.Add(-time.Minute), t0.Add(time.Minute))
	for _, s := range steps {
		if s.Type == "config" && !s.PlayAt.Equal(s.At) {
			t.Errorf("설정 변경을 옮겼다: %v → %v", s.At, s.PlayAt)
		}
	}
}

// 재연: 이어진 ConfigMap 의 변경만 다른 단계와 같은 순서에 놓인다.
func TestStoryConfigChange(t *testing.T) {
	f := rolloutFixture()
	conf := func(uid string) store.ResourceRow {
		return withJSON(row(uid, "ConfigMap", "demo", uid, "unknown"), map[string]any{"changedKeys": []string{"app.yaml"}})
	}
	for i := range f.rows {
		if f.rows[i].UID == "p0" {
			f.rows[i] = withJSON(f.rows[i], map[string]any{"spec": map[string]any{"uses": map[string]any{"configMaps": []string{"conf"}}}})
		}
	}
	for i := range f.obs {
		if f.obs[i].UID == "p0" {
			f.obs[i].ResourceRow.StatusJSON = nil // 지워질 때는 내용이 없어도 구간의 시작에서 이어져 있다
		}
	}
	f.rows = append(f.rows, conf("conf"), conf("unrelated"))
	f.obs = append(f.obs, obsRow(conf("conf"), 4, "Updated"), obsRow(conf("unrelated"), 4, "Updated"))
	s, h := newTestServer(f)
	s.now = func() time.Time { return t0.Add(10 * time.Minute) }
	var out struct{ Steps []storyStep }
	if code := get(t, h, "/api/v1/resources/d1/story?from=2026-11-30T10:00:00Z", &out); code != 200 {
		t.Fatal(code)
	}
	var got []storyStep
	for _, st := range out.Steps {
		if st.Type == "config" {
			got = append(got, st)
		}
	}
	if len(got) != 1 || got[0].Object.UID != "conf" || len(got[0].Keys) != 1 || !got[0].PlayAt.Equal(t0.Add(4*time.Minute)) || out.Steps[len(out.Steps)-1].Type != "config" {
		t.Fatalf("설정 변경: %+v", got)
	}
}
