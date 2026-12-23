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

// GitHub 가 늦으면 상세는 커밋 설명을 기다리지 않고 describing 을 달아 돌려준다. 다음에 물으면 붙는다.
func TestResourceDetailOriginDoesNotWaitForGitHub(t *testing.T) {
	f := rolloutFixture()
	f.rows = append(f.rows, withJSON(row("app1", "Application", "cicd", "shop", "healthy"), map[string]any{
		"spec": map[string]any{"source": map[string]any{"repoURL": "https://github.com/me/deploy.git"}},
		"status": map[string]any{"resources": []map[string]any{{"kind": "Deployment", "namespace": "demo", "name": "web"}},
			"history": []map[string]any{{"revision": "abc1234", "deployedAt": t0.Add(-time.Hour).Format(time.RFC3339)}}}}))
	s, h := newTestServer(f)
	s.now = func() time.Time { return t0.Add(10 * time.Minute) }
	gate := make(chan struct{})
	s.Commits = commitsFunc(func(repo, sha string) *github.Commit {
		<-gate
		return &github.Commit{Repo: "me/deploy", SHA: sha, Title: "결제 재시도 고침"}
	})
	type detail struct {
		Describing bool
		Origin     *struct{ Commit *github.Commit }
	}
	var first detail
	began := time.Now()
	get(t, h, "/api/v1/resources/d1", &first)
	if took := time.Since(began); took > 2*time.Second {
		t.Fatalf("GitHub 를 %v 기다렸다", took)
	}
	if !first.Describing || first.Origin == nil || first.Origin.Commit != nil {
		t.Fatalf("처음: %+v", first)
	}
	close(gate)
	var next detail
	get(t, h, "/api/v1/resources/d1", &next)
	if next.Describing || next.Origin == nil || next.Origin.Commit == nil {
		t.Fatalf("다음: %+v", next)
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

// 새 ReplicaSet 을 만들지 않은 동기화도 배포 기록에 묶여 나온다 (CronJob·Service 를 새로 만들고 ConfigMap 을 바꾼 동기화).
func TestSyncsOf(t *testing.T) {
	at := func(sec int) time.Time { return t0.Add(time.Duration(sec) * time.Second) }
	app := withJSON(row("app1", "Application", "cicd", "runner", "healthy"), map[string]any{
		"spec": map[string]any{"source": map[string]any{"repoURL": "https://github.com/me/deploy.git", "path": "demo/runner"}},
		"status": map[string]any{
			"resources": []map[string]any{{"kind": "CronJob", "namespace": "demo", "name": "runner"}, {"kind": "Service", "namespace": "demo", "name": "lab"},
				{"kind": "ConfigMap", "namespace": "demo", "name": "runner"}, {"kind": "Deployment", "namespace": "demo", "name": "web"}},
			"history": []map[string]any{{"revision": "new1111", "deployedAt": at(60).Format(time.RFC3339)}, {"revision": "old0000", "deployedAt": at(-7200).Format(time.RFC3339)}},
		}})
	quiet := withJSON(row("app2", "Application", "cicd", "quiet", "healthy"), map[string]any{
		"status": map[string]any{"resources": []map[string]any{{"kind": "Service", "namespace": "demo", "name": "other"}},
			"history": []map[string]any{{"revision": "q", "deployedAt": at(60).Format(time.RFC3339)}}}})
	st := NewState(at(600), []store.ResourceRow{app, quiet})
	ob := func(r store.ResourceRow, sec int, change string) store.ObservationRow {
		r.ObservedAt = at(sec)
		return store.ObservationRow{ResourceRow: r, Change: change}
	}
	argo := func(r store.ResourceRow, sec int) store.ResourceRow {
		return withJSON(r, map[string]any{"managers": []map[string]any{{"manager": "argocd-controller", "operation": "Apply", "time": at(sec).Format(time.RFC3339)}}})
	}
	obs := []store.ObservationRow{
		ob(row("cj", "CronJob", "demo", "runner", ""), 40, "Created"),
		ob(row("svc", "Service", "demo", "lab", ""), 41, "Created"),
		ob(argo(row("cm", "ConfigMap", "demo", "runner", ""), 42), 42, "Updated"),
		ob(row("cj", "CronJob", "demo", "runner", ""), 50, "Updated"),                               // 상태만 바뀐 관측: 빼고, 같은 리소스는 한 번만
		ob(row("d1", "Deployment", "demo", "web", "healthy"), 45, "Updated"),                        // Argo 가 쓴 기록이 없다: 상태 변화
		ob(row("x", "Service", "demo", "unmanaged", ""), 41, "Created"),                             // 이 앱이 관리하지 않는다
		ob(row("late", "Service", "demo", "lab", ""), 600, "Created"),                               // 동기화와 멀다
		{ResourceRow: row("snap", "Service", "demo", "lab", ""), Change: "Created", Snapshot: true}, // 스냅숏은 변화가 아니다
	}
	got := syncsOf(st, obs, nil, at(0), at(600), nil)
	if len(got) != 1 {
		t.Fatalf("동기화 1건이어야: %+v", got)
	}
	g := got[0]
	if g.Revision != "new1111" || g.Application.Name != "runner" || g.Path != "demo/runner" || len(g.Changed) != 3 {
		t.Fatalf("%+v", g)
	}
	names := []string{}
	for _, c := range g.Changed {
		names = append(names, c.Kind+"/"+c.Name+"/"+c.Change)
	}
	if strings.Join(names, ",") != "ConfigMap/runner/Updated,CronJob/runner/Created,Service/lab/Created" {
		t.Fatalf("%v", names)
	}
	// 새 ReplicaSet 배포로 이미 보이는 Deployment 는 빼고, 남는 것이 없으면 동기화도 없다
	only := []store.ObservationRow{ob(argo(row("d1", "Deployment", "demo", "web", "healthy"), 45), 45, "Updated")}
	if got := syncsOf(st, only, nil, at(0), at(600), []*rolloutItem{{Workload: ResourceRef{UID: "d1"}, ReplicaSet: ResourceRef{UID: "rs9"}}}); len(got) != 0 {
		t.Fatalf("배포 기록에 있는 것만 바뀐 동기화: %+v", got)
	}
	if got := syncsOf(st, only, nil, at(0), at(600), nil); len(got) != 1 || got[0].Changed[0].Name != "web" {
		t.Fatalf("파드 틀을 안 바꾼 Deployment 변경: %+v", got)
	}
	// 일반 카탈로그로만 모으는 종류: 생긴 시각, 또는 Argo 가 마지막으로 쓴 시각으로 잇는다
	ptr := func(sec int) *time.Time { v := at(sec); return &v }
	st2 := NewState(at(600), []store.ResourceRow{withJSON(row("app3", "Application", "cicd", "mon", "healthy"), map[string]any{
		"status": map[string]any{"resources": []map[string]any{{"kind": "ServiceMonitor", "namespace": "demo", "name": "web"}, {"kind": "PrometheusRule", "namespace": "demo", "name": "web"}, {"kind": "PrometheusRule", "namespace": "demo", "name": "hand"}},
			"history": []map[string]any{{"revision": "m1", "deployedAt": at(60).Format(time.RFC3339)}}}})})
	cat := []store.CatalogChange{
		{Kind: "ServiceMonitor", Namespace: "demo", Name: "web", UID: "sm", CreatedAt: ptr(-9000), ChangedAt: ptr(50), ChangedBy: "argocd-controller"},
		{Kind: "PrometheusRule", Namespace: "demo", Name: "web", UID: "pr", CreatedAt: ptr(45)},
		{Kind: "PrometheusRule", Namespace: "demo", Name: "hand", UID: "pr2", CreatedAt: ptr(-9000), ChangedAt: ptr(50), ChangedBy: "kubectl-edit"}, // 사람이 고친 것
		{Kind: "PrometheusRule", Namespace: "demo", Name: "other", UID: "pr3", CreatedAt: ptr(45)},                                                  // 이 앱 것이 아니다
	}
	got = syncsOf(st2, nil, cat, at(0), at(600), nil)
	if len(got) != 1 || len(got[0].Changed) != 2 || got[0].Changed[0].Kind != "PrometheusRule" || got[0].Changed[0].Change != "Created" || got[0].Changed[1].Change != "Updated" {
		t.Fatalf("카탈로그: %+v", got)
	}
}

// Argo 동기화로 바뀐 정책도 배포 기록에 보인다. Observations 는 보안 종류를 빼므로 PolicyObservations 로 따로 읽는다 (12-05: 정책만 바꾼 배포가 비어 보였다).
func TestRolloutsSyncIncludesPolicies(t *testing.T) {
	at := func(sec int) time.Time { return t0.Add(time.Duration(sec) * time.Second) }
	f := &fakeReader{rows: []store.ResourceRow{withJSON(row("app1", "Application", "cicd", "runner", "healthy"), map[string]any{
		"spec": map[string]any{"source": map[string]any{"repoURL": "https://github.com/me/deploy.git", "path": "demo/runner"}},
		"status": map[string]any{"resources": []map[string]any{{"kind": "CiliumNetworkPolicy", "namespace": "demo", "name": "runner"}, {"kind": "CronJob", "namespace": "demo", "name": "runner"}},
			"history": []map[string]any{{"revision": "new1111", "deployedAt": at(60).Format(time.RFC3339)}}}})}}
	cnp := row("cnp", "CiliumNetworkPolicy", "demo", "runner", "")
	cnp.ObservedAt = at(40)
	f.policyObs = []store.ObservationRow{{ResourceRow: cnp, Change: "Created"}}
	s, h := newTestServer(f)
	s.now = func() time.Time { return at(600) }
	var out struct {
		Syncs []struct {
			Changed []struct{ Kind, Name, Change string }
		}
	}
	get(t, h, "/api/v1/rollouts", &out)
	if len(out.Syncs) != 1 || len(out.Syncs[0].Changed) != 1 || out.Syncs[0].Changed[0].Kind != "CiliumNetworkPolicy" {
		t.Fatalf("%+v", out.Syncs)
	}
}
