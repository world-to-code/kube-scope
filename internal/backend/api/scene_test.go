package api

import (
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 관계가 이어진 시간: 새 Pod 가 배정되고, Service 에 들어가고, 옛 Pod 는 빠진 뒤 지워진다.
func TestStoryScene(t *testing.T) {
	f := rolloutFixture()
	slice := func(targets ...string) store.ResourceRow {
		return withJSON(ownedBy(row("es", "EndpointSlice", "demo", "web-x", "unknown", "svc"), "Service", "web"), map[string]any{"targets": targets})
	}
	node := func(status string) store.ResourceRow { return row("n1", "Node", "", "n1", status) }
	route := withJSON(row("rt", "HTTPRoute", "demo", "web", "healthy"), map[string]any{"spec": map[string]any{
		"rules": []map[string]any{{"backends": []map[string]any{{"name": "web"}}}}}})
	f.rows = append(f.rows, row("svc", "Service", "demo", "web", "unknown"), slice("p0"), node("healthy"), route,
		row("cm", "ConfigMap", "demo", "unrelated", "unknown"))
	late := withJSON(row("p1", "Pod", "demo", "web-1-a", "pending", "rs1"), map[string]any{"spec": map[string]any{}})
	for i := range f.obs {
		if f.obs[i].UID == "p1" && f.obs[i].Change == "Created" {
			f.obs[i].ResourceRow.StatusJSON = late.StatusJSON // 아직 배정 전
		}
	}
	f.obs = append(f.obs, obsRow(slice("p0", "p1"), 4, "Updated"), obsRow(slice("p1"), 5, "Updated"), obsRow(node("error"), 6, "Updated"))

	s, h := newTestServer(f)
	s.now = func() time.Time { return t0.Add(10 * time.Minute) }
	var out struct {
		Related          []storyMember
		Links            []storyLink
		LinksApprox      bool
		RelatedTruncated bool
	}
	if code := get(t, h, "/api/v1/resources/d1/story?from=2026-11-30T10:00:00Z", &out); code != 200 {
		t.Fatal(code)
	}
	if out.LinksApprox || out.RelatedTruncated {
		t.Fatalf("작은 구간은 정확해야 한다: %+v", out)
	}
	related := map[string]storyMember{}
	for _, m := range out.Related {
		related[m.UID] = m
	}
	if _, ok := related["svc"]; !ok || related["n1"].UID == "" || related["cm"].UID != "" || related["es"].UID != "" || related["x"].UID != "" {
		t.Fatalf("둘레의 리소스: %v", related)
	}
	if p := related["n1"].Points; len(p) != 2 || p[1].Status != "error" || !p[1].At.Equal(t0.Add(6*time.Minute)) {
		t.Fatalf("Node 의 상태 변화: %+v", p)
	}
	links := map[Edge][]storySpan{}
	for _, l := range out.Links {
		links[l.Edge] = l.Spans
	}
	check := func(e Edge, from int, to int) {
		t.Helper()
		sp := links[e]
		if len(sp) != 1 || !sp[0].From.Equal(t0.Add(time.Duration(from)*time.Minute)) || (to < 0) != (sp[0].To == nil) ||
			(to >= 0 && !sp[0].To.Equal(t0.Add(time.Duration(to)*time.Minute))) {
			t.Fatalf("%v: %+v", e, sp)
		}
	}
	check(Edge{"rs0", "p0", "owns"}, 0, 3)
	check(Edge{"rs1", "p1", "owns"}, 1, -1)
	check(Edge{"p1", "n1", "runsOn"}, 2, -1)
	check(Edge{"svc", "p0", "selects"}, 0, 3) // 지워진 Pod 로는 이어지지 않는다
	check(Edge{"svc", "p1", "selects"}, 4, -1)
}
