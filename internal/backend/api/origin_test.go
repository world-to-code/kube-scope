package api

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/github"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestOriginOf(t *testing.T) {
	seen := func(r store.ResourceRow, min int) store.ResourceRow {
		r.FirstSeenAt = t0.Add(time.Duration(min) * time.Minute)
		return r
	}
	at := func(min int) string { return t0.Add(time.Duration(min) * time.Minute).Format(time.RFC3339) }
	app := withJSON(row("app1", "Application", "cicd", "shop", "healthy"), map[string]any{
		"spec": map[string]any{"source": map[string]any{"repoURL": "https://github.com/me/deploy.git", "path": "shop"}},
		"status": map[string]any{
			"resources": []map[string]any{{"kind": "Deployment", "namespace": "demo", "name": "web"}, {"kind": "ConfigMap", "namespace": "demo", "name": "web-config"}},
			// 순서가 섞여 있어도 시간으로 고른다
			"history": []map[string]any{{"revision": "ccc3333", "deployedAt": at(31)}, {"revision": "aaa1111", "deployedAt": at(1)}, {"revision": "bbb2222", "deployedAt": at(20)}},
		}})
	other := withJSON(row("app2", "Application", "cicd", "else", "healthy"), map[string]any{
		"status": map[string]any{"resources": []map[string]any{{"kind": "Deployment", "namespace": "demo", "name": "nope"}},
			"history": []map[string]any{{"revision": "zzz9999", "deployedAt": at(25)}}}})
	st := NewState(t0.Add(time.Hour), []store.ResourceRow{
		app, other,
		seen(row("d1", "Deployment", "demo", "web", "healthy"), -600),
		seen(row("rs1", "ReplicaSet", "demo", "web-1", "healthy", "d1"), 0),  // aaa1111 의 동기화 도중에 생겼다 (끝난 것은 1분 뒤)
		seen(row("rs2", "ReplicaSet", "demo", "web-2", "healthy", "d1"), 30), // ccc3333
		seen(row("p1", "Pod", "demo", "web-1-a", "healthy", "rs1"), 0),
		seen(row("p2", "Pod", "demo", "web-2-a", "healthy", "rs2"), 45), // 나중에 다시 뜬 파드: 틀은 rs2 의 것이다
		seen(row("cm", "ConfigMap", "demo", "web-config", ""), 21),
		seen(row("old", "ReplicaSet", "demo", "web-0", "healthy", "d1"), -60), // 이력보다 오래됐다
		seen(row("p0", "Pod", "demo", "web-0-a", "healthy", "old"), -60),
		seen(row("x", "Pod", "demo", "lonely", "healthy"), 10),
	})
	get := func(uid string) *origin {
		r, _ := st.Get(uid)
		return originOf(st, r)
	}
	if o := get("p1"); o == nil || o.Revision != "aaa1111" || o.Via == nil || o.Via.Name != "web" || o.Anchor.Name != "web-1" || o.Application.Name != "shop" || o.RepoURL != "https://github.com/me/deploy.git" {
		t.Fatalf("p1: %+v", o)
	}
	if o := get("p2"); o == nil || o.Revision != "ccc3333" || o.Anchor.Name != "web-2" || !o.AnchoredAt.Equal(t0.Add(30*time.Minute)) {
		t.Fatalf("p2 는 다시 뜬 때가 아니라 ReplicaSet 이 생긴 때로 고른다: %+v", o)
	}
	// Deployment 자신: 가장 최근 ReplicaSet(rs2) 이 생길 때의 배포 = 지금 버전
	if o := get("d1"); o == nil || o.Revision != "ccc3333" || o.Anchor.Name != "web-2" || o.Via != nil {
		t.Fatalf("d1 은 지금 버전의 배포: %+v", o)
	}
	// Application 이 직접 관리하는 리소스: via 가 없다
	if o := get("cm"); o == nil || o.Revision != "bbb2222" || o.Via != nil {
		t.Fatalf("cm: %+v", o)
	}
	// 이력이 거기까지 닿지 않으면 지어내지 않는다. 관리하는 Application 이 없어도 없다.
	if o := get("p0"); o != nil {
		t.Errorf("이력보다 오래된 파드: %+v", o)
	}
	if o := get("x"); o != nil {
		t.Errorf("관리되지 않는 파드: %+v", o)
	}
}

func TestResourceDetailOrigin(t *testing.T) {
	f := rolloutFixture()
	f.rows = append(f.rows, withJSON(row("app1", "Application", "cicd", "shop", "healthy"), map[string]any{
		"spec": map[string]any{"source": map[string]any{"repoURL": "https://github.com/me/deploy.git"}},
		"status": map[string]any{"resources": []map[string]any{{"kind": "Deployment", "namespace": "demo", "name": "web"}},
			"history": []map[string]any{{"revision": "abc1234", "deployedAt": t0.Add(-time.Hour).Format(time.RFC3339)}}}}))
	s, h := newTestServer(f)
	s.now = func() time.Time { return t0.Add(10 * time.Minute) }
	s.Commits = commitsFunc(func(repo, sha string) *github.Commit {
		return &github.Commit{Repo: "me/deploy", SHA: sha, Title: "결제 재시도 고침", Pulls: []github.Pull{{Number: 12}}}
	})
	var out struct {
		Origin *struct {
			Revision string
			Commit   *github.Commit
			Via      *ResourceRef
		}
	}
	get(t, h, "/api/v1/resources/d1", &out)
	if out.Origin == nil || out.Origin.Revision != "abc1234" || out.Origin.Commit == nil || out.Origin.Commit.Pulls[0].Number != 12 || out.Origin.Via != nil {
		t.Fatalf("%+v", out.Origin)
	}
	// Application 자신에게는 붙이지 않는다
	var self struct{ Origin any }
	get(t, h, "/api/v1/resources/app1", &self)
	if self.Origin != nil {
		t.Errorf("Application: %v", self.Origin)
	}
}

// 배포 기록의 각 줄에 그 ReplicaSet 을 만든 배포(커밋)가 붙는다.
func TestRolloutsOrigin(t *testing.T) {
	f := rolloutFixture()
	f.rows = append(f.rows, withJSON(row("app1", "Application", "cicd", "shop", "healthy"), map[string]any{
		"spec": map[string]any{"source": map[string]any{"repoURL": "https://github.com/me/deploy.git"}},
		"status": map[string]any{"resources": []map[string]any{{"kind": "Deployment", "namespace": "demo", "name": "web"}},
			"history": []map[string]any{{"revision": "abc1234", "deployedAt": t0.Add(-24 * time.Hour).Format(time.RFC3339)}}}}))
	s, h := newTestServer(f)
	s.now = func() time.Time { return t0.Add(10 * time.Minute) }
	s.Commits = commitsFunc(func(repo, sha string) *github.Commit {
		return &github.Commit{Repo: "me/deploy", SHA: sha, Title: "결제 재시도 고침"}
	})
	var out struct {
		Items []struct {
			Origin *struct {
				Revision string
				Commit   *github.Commit
			}
		}
	}
	get(t, h, "/api/v1/rollouts", &out)
	if len(out.Items) == 0 {
		t.Fatal("배포가 없다")
	}
	for _, it := range out.Items {
		if it.Origin == nil || it.Origin.Revision != "abc1234" || it.Origin.Commit == nil || it.Origin.Commit.Title != "결제 재시도 고침" {
			t.Fatalf("%+v", it.Origin)
		}
	}
}

// MCP 의 배포 기록 도구는 배포 기록과 같은 것(커밋 포함)을 준다.
func TestMCPRollouts(t *testing.T) {
	f := rolloutFixture()
	f.rows = append(f.rows, withJSON(row("app1", "Application", "cicd", "shop", "healthy"), map[string]any{
		"spec": map[string]any{"source": map[string]any{"repoURL": "https://github.com/me/deploy.git"}},
		"status": map[string]any{"resources": []map[string]any{{"kind": "Deployment", "namespace": "demo", "name": "web"}},
			"history": []map[string]any{{"revision": "abc1234", "deployedAt": t0.Add(-24 * time.Hour).Format(time.RFC3339)}}}}))
	s, _ := newTestServer(f)
	s.now = func() time.Time { return t0.Add(10 * time.Minute) }
	out, err := s.toolRollouts(context.Background(), mcpArgs{})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(out)
	if !strings.Contains(string(raw), `"revision":"abc1234"`) || !strings.Contains(string(raw), `"rollouts":{`) {
		t.Fatalf("%s", raw)
	}
}
