package api

import (
	"context"
	"encoding/json"
	"github.com/world-to-code/kube-scope/internal/backend/tetragon"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/github"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func obsRow(r store.ResourceRow, min int, change string) store.ObservationRow {
	r.ObservedAt = t0.Add(time.Duration(min) * time.Minute)
	return store.ObservationRow{ResourceRow: r, Change: change, Snapshot: false}
}

func ownedBy(r store.ResourceRow, kind, name string) store.ResourceRow {
	r.OwnerRefs[0].Kind, r.OwnerRefs[0].Name = kind, name
	return r
}

// 롤아웃 하나: 새 ReplicaSet → 새 Pod 가 뜨고 준비 → 옛 Pod 종료 → Deployment 가 다시 안정.
func rolloutFixture() *fakeReader {
	dep := func(reason string, ready int) store.ResourceRow {
		return withJSON(row("d1", "Deployment", "demo", "web", "healthy"), map[string]any{
			"spec": map[string]any{"replicas": 1}, "status": map[string]any{"readyReplicas": ready, "updatedReplicas": 1, "availableReplicas": 1}})
	}
	rolling := dep("", 2)
	rolling.Reason = "RollingUpdate"
	rs1 := ownedBy(row("rs1", "ReplicaSet", "demo", "web-1", "pending", "d1"), "Deployment", "web")
	p1 := func(status string) store.ResourceRow {
		return withJSON(row("p1", "Pod", "demo", "web-1-a", status, "rs1"), map[string]any{"spec": map[string]any{"nodeName": "n1"}})
	}
	p0 := func(status string) store.ResourceRow { return row("p0", "Pod", "demo", "web-0-a", status, "rs0") }
	gone := p0("terminating")
	gone.Deleted = true
	f := &fakeReader{
		rows: []store.ResourceRow{dep("", 1), row("rs0", "ReplicaSet", "demo", "web-0", "healthy", "d1"), p0("healthy"),
			row("x", "Pod", "demo", "other", "healthy", "rsx")},
		obs: []store.ObservationRow{
			obsRow(rolling, 1, "Updated"),
			obsRow(rs1, 1, "Created"),
			obsRow(p1("pending"), 1, "Created"),
			obsRow(row("x", "Pod", "demo", "other", "error", "rsx"), 2, "Updated"),
			obsRow(p1("healthy"), 2, "Updated"),
			obsRow(p0("terminating"), 2, "Updated"),
			obsRow(gone, 3, "Deleted"),
			obsRow(dep("", 1), 3, "Updated"),
		},
	}
	ev := func(id, uid, name, reason, component string, min int) store.EventRow {
		return store.EventRow{ID: id, UID: uid, Kind: "Pod", Namespace: "demo", Name: name, Reason: reason, Component: component,
			TS: t0.Add(time.Duration(min)*time.Minute + 10*time.Second), Count: 1, Severity: "INFO"}
	}
	// 저장소는 최신순으로 돌려준다
	f.events = []store.EventRow{ev("e4", "p0", "web-0-a", "Killing", "kubelet", 2), ev("e3", "p1", "web-1-a", "Started", "kubelet", 1),
		ev("e2", "x", "other", "BackOff", "kubelet", 1), ev("e1", "p1", "web-1-a", "Scheduled", "default-scheduler", 1)}
	return f
}

func TestStory(t *testing.T) {
	s, h := newTestServer(rolloutFixture())
	s.now = func() time.Time { return t0.Add(10 * time.Minute) }
	var out struct {
		Workload storyMember
		Members  []storyMember
		Steps    []storyStep
	}
	if code := get(t, h, "/api/v1/resources/d1/story?from=2026-11-30T10:00:00Z", &out); code != 200 {
		t.Fatal(code)
	}
	by := map[string]storyMember{}
	for _, m := range out.Members {
		by[m.UID] = m
	}
	if len(by) != 4 || by["x"].UID != "" {
		t.Fatalf("워크로드 아래 것만: %v", by)
	}
	// 워크로드의 파드 수 흐름: 시작(준비 1) → 롤아웃 중(준비 2) → 안정(준비 1)
	if p := out.Workload.Points; len(p) != 3 || p[1].Reason != "RollingUpdate" || *p[1].Ready != 2 || *p[2].Ready != 1 {
		t.Fatalf("워크로드 흐름: %+v", p)
	}
	p1 := by["p1"]
	if p1.CreatedAt == nil || p1.Node != "n1" || p1.Owner != "rs1" || len(p1.Phases) != 3 ||
		p1.Phases[0].Name != "scheduled" || p1.Phases[1].Name != "started" || p1.Phases[2].Name != "ready" {
		t.Fatalf("새 Pod 의 생애: %+v", p1)
	}
	p0 := by["p0"]
	if p0.CreatedAt != nil || p0.DeletedAt == nil || len(p0.Phases) != 1 || p0.Phases[0].Name != "killing" {
		t.Fatalf("옛 Pod: %+v", p0)
	}
	for i := 1; i < len(out.Steps); i++ {
		if out.Steps[i].At.Before(out.Steps[i-1].At) {
			t.Fatal("단계는 시간순이어야 한다")
		}
	}
	events, changes := 0, 0
	for _, st := range out.Steps {
		if st.Object.UID == "x" {
			t.Fatal("다른 워크로드의 단계가 섞였다")
		}
		if st.Type == "event" {
			events++
		} else {
			changes++
		}
	}
	// 변화: rs1 생성, p1 생성, p1 정상, p0 종료 중, p0 삭제 (Deployment 는 상태가 그대로라 points 에만 있다)
	if events != 3 || changes != 5 {
		t.Fatalf("이벤트 %d, 변화 %d: %+v", events, changes, out.Steps)
	}
	if code := get(t, h, "/api/v1/resources/nope/story", nil); code != 404 {
		t.Fatalf("없는 리소스: %d", code)
	}
	if code := get(t, h, "/api/v1/resources/d1/story?from=2026-11-01T00:00:00Z", nil); code != 400 {
		t.Fatalf("너무 긴 구간: %d", code)
	}
}

func TestRollouts(t *testing.T) {
	s, h := newTestServer(rolloutFixture())
	s.now = func() time.Time { return t0.Add(10 * time.Minute) }
	var out struct{ Items []rolloutItem }
	get(t, h, "/api/v1/rollouts", &out)
	if len(out.Items) != 1 {
		t.Fatalf("%+v", out.Items)
	}
	it := out.Items[0]
	if it.Workload.Name != "web" || it.Workload.UID != "d1" || it.ReplicaSet.UID != "rs1" || it.Pods != 1 ||
		it.FinishedAt == nil || !it.FinishedAt.Equal(t0.Add(3*time.Minute)) {
		t.Fatalf("%+v", it)
	}
}

// 배포로 바뀐 것: 앞 기록이 없으면 비우고, 비교했으면 이미지·요청·제한의 앞뒤 값을 가까운 배포에 붙인다.
func TestRolloutChanges(t *testing.T) {
	dep := func(image, memory string, replicas int) store.ResourceRow {
		return withJSON(row("d1", "Deployment", "demo", "web", "healthy"), map[string]any{"spec": map[string]any{"replicas": replicas,
			"template": map[string]any{"containers": []map[string]any{{"name": "app", "image": image, "resources": map[string]any{"limits": map[string]string{"memory": memory}}}}}}})
	}
	rs := func(uid string) store.ResourceRow {
		return ownedBy(row(uid, "ReplicaSet", "demo", "web-"+uid, "pending", "d1"), "Deployment", "web")
	}
	before := dep("r/web:1", "1Gi", 1)
	before.ObservedAt = t0.Add(-time.Hour)
	f := &fakeReader{rows: []store.ResourceRow{before}, obs: []store.ObservationRow{
		obsRow(dep("r/web:2", "2Gi", 1), 10, "Updated"), obsRow(rs("a"), 10, "Created"),
		obsRow(dep("r/web:2", "2Gi", 3), 20, "Updated"), // 수만 늘린 것은 배포가 아니다
		obsRow(rs("b"), 40, "Created"),                  // 템플릿 가운데 저장하지 않는 곳만 바뀐 배포
	}}
	s, h := newTestServer(f)
	s.now = func() time.Time { return t0.Add(time.Hour) }
	var out struct{ Items []rolloutItem }
	get(t, h, "/api/v1/rollouts", &out)
	if len(out.Items) != 2 {
		t.Fatalf("%+v", out.Items)
	}
	if c := out.Items[0].Changes; c == nil || len(c) != 0 {
		t.Fatalf("비교했는데 그대로면 빈 배열이어야 한다: %+v", c)
	}
	want := []rolloutChange{{"image", "app", "r/web:1", "r/web:2"}, {"limits.memory", "app", "1Gi", "2Gi"}}
	if !slices.Equal(out.Items[1].Changes, want) {
		t.Fatalf("%+v", out.Items[1].Changes)
	}
	// 처음 생긴 Deployment 는 견줄 앞 기록이 없다
	f.rows, f.obs = nil, f.obs[:2]
	out.Items = nil
	get(t, h, "/api/v1/rollouts", &out)
	if len(out.Items) != 1 || out.Items[0].Changes != nil {
		t.Fatalf("%+v", out.Items)
	}
}

// 누가 시켰나: 워크로드의 내용을 바꾼 도구와, 그 워크로드를 관리하는 Argo CD Application 의 배포 이력이 단계에 들어간다.
func TestStoryActors(t *testing.T) {
	f := rolloutFixture()
	auto := true
	app := withJSON(row("app1", "Application", "cicd", "shop", "healthy"), map[string]any{
		"spec": map[string]any{"source": map[string]any{"repoURL": "https://git/x.git", "path": "deploy"}},
		"status": map[string]any{
			"resources": []map[string]any{{"kind": "Deployment", "namespace": "demo", "name": "web"}},
			"operation": map[string]any{"revision": "abc123", "finishedAt": "2026-11-30T10:00:58Z", "automated": auto},
			"history": []map[string]any{{"revision": "old000", "deployedAt": "2026-11-29T10:00:00Z"},
				{"revision": "abc123", "deployedAt": "2026-11-30T10:00:58Z"}},
		}})
	other := withJSON(row("app2", "Application", "cicd", "else", "healthy"), map[string]any{
		"status": map[string]any{"resources": []map[string]any{{"kind": "Deployment", "namespace": "demo", "name": "nope"}},
			"history": []map[string]any{{"revision": "zzz", "deployedAt": "2026-11-30T10:01:00Z"}}}})
	f.rows = append(f.rows, app, other)
	// 워크로드의 관측에 실린 도구 기록 (같은 항목이 여러 관측에 반복해 실린다)
	managers := map[string]any{"spec": map[string]any{"replicas": 1}, "managers": []map[string]any{
		{"manager": "argocd-controller", "operation": "Apply", "time": "2026-11-30T10:00:57Z"},
		{"manager": "kubectl-client-side-apply", "operation": "Update", "time": "2026-11-20T00:00:00Z"}}}
	for i := range f.obs {
		if f.obs[i].UID == "d1" {
			f.obs[i].ResourceRow = withJSON(f.obs[i].ResourceRow, managers)
		}
	}
	s, h := newTestServer(f)
	s.now = func() time.Time { return t0.Add(10 * time.Minute) }
	var out struct {
		Steps   []storyStep
		Deploys []deploy
	}
	get(t, h, "/api/v1/resources/d1/story?from=2026-11-30T10:00:00Z", &out)
	if len(out.Deploys) != 1 || out.Deploys[0].Revision != "abc123" || out.Deploys[0].Application.Name != "shop" ||
		out.Deploys[0].Automated == nil || !*out.Deploys[0].Automated || out.Deploys[0].RepoURL != "https://git/x.git" {
		t.Fatalf("배포 이력: %+v", out.Deploys)
	}
	// 저장소 연결이 그 커밋을 읽을 수 있으면 제목과 PR 이 붙는다. 없을 때(위)는 커밋 번호만 간다.
	if out.Deploys[0].Commit != nil {
		t.Fatalf("연결이 없는데 커밋 설명이 있다: %+v", out.Deploys[0].Commit)
	}
	s.Commits = commitsFunc(func(repo, sha string) *github.Commit {
		if repo != "https://git/x.git" || sha != "abc123" {
			return nil
		}
		return &github.Commit{Repo: "x/x", SHA: sha, Title: "결제 재시도 고침", Author: "dev", Pulls: []github.Pull{{Number: 12, Title: "결제 재시도"}}}
	})
	var described struct{ Deploys []deploy }
	get(t, h, "/api/v1/resources/d1/story?from=2026-11-30T10:00:00Z", &described)
	if c := described.Deploys[0].Commit; c == nil || c.Title != "결제 재시도 고침" || len(c.Pulls) != 1 || c.Pulls[0].Number != 12 {
		t.Fatalf("커밋 설명: %+v", described.Deploys[0])
	}
	// 배포 커밋이 이 앱 경로를 바꾸지 않았으면, 경로를 마지막으로 바꾼 커밋을 따로 붙인다.
	s.Commits = changedSource{}
	var changed struct{ Deploys []deploy }
	get(t, h, "/api/v1/resources/d1/story?from=2026-11-30T10:00:00Z", &changed)
	if d := changed.Deploys[0]; d.Path == "" || d.Change == nil || d.Change.SHA != "old999" || d.Commit == nil || d.Commit.SHA != "abc123" {
		t.Fatalf("앱을 바꾼 커밋: %+v", d)
	}
	s.Commits = nil
	edits, deploys := 0, 0
	for _, st := range out.Steps {
		switch st.Type {
		case "edit":
			edits++
			if st.Source != "argocd-controller" || st.Reason != "Apply" {
				t.Fatalf("%+v", st)
			}
		case "deploy":
			deploys++
		}
	}
	if edits != 1 || deploys != 1 {
		t.Fatalf("도구 %d, 배포 %d", edits, deploys)
	}
	// 도구가 바꾼 것(10:00:57) → Argo CD 동기화 완료(10:00:58) → 롤아웃(10:01~)
	if out.Steps[0].Type != "edit" || out.Steps[1].Type != "deploy" {
		t.Fatalf("순서: %s, %s", out.Steps[0].Type, out.Steps[1].Type)
	}
}

// 격리된 파드는 ReplicaSet 이 놓아 주어 소유자가 없어진다. 그 뒤의 상태 변화와 격리 이벤트도 워크로드의 재연에 남는다.
func TestStoryKeepsOrphanedPod(t *testing.T) {
	f := rolloutFixture()
	jailed := p0Orphan()
	f.obs = append(f.obs, obsRow(jailed, 4, "Updated"))
	f.events = append([]store.EventRow{{ID: "kubescope-quarantine-p0", UID: "p0", Kind: "Pod", Namespace: "demo", Name: "web-0-a", Reason: "Quarantined",
		TS: t0.Add(4 * time.Minute), Count: 1, Severity: "WARN"}}, f.events...)
	s, h := newTestServer(f)
	s.now = func() time.Time { return t0.Add(10 * time.Minute) }
	var out struct{ Steps []storyStep }
	get(t, h, "/api/v1/resources/d1/story?from=2026-11-30T10:00:00Z", &out)
	var change, event bool
	for _, st := range out.Steps {
		if st.Object.UID == "p0" && st.Type == "change" && st.Reason == "Quarantined" {
			change = true
		}
		if st.Object.UID == "p0" && st.Reason == "Quarantined" && st.Type != "change" {
			event = true
		}
	}
	if !change || !event {
		t.Errorf("격리 단계 없음: %+v", out.Steps)
	}
}

func p0Orphan() store.ResourceRow {
	r := row("p0", "Pod", "demo", "web-0-a", "error")
	r.Reason = "Quarantined"
	r.OwnerRefs = nil
	return r
}

// 격리된 파드의 Tetragon 실행·차단이 단계로 들어가고(같은 시도는 묶음), 격리 단계에는 실제로 격리한 도구가 적힌다.
func TestStorySecuritySteps(t *testing.T) {
	f := rolloutFixture()
	jailed := p0Orphan()
	jailed.ObservedAt = t0.Add(4 * time.Minute)
	jailed.StatusJSON = jsonOf(map[string]any{"managers": []any{map[string]any{"manager": "n8n", "operation": "Update", "time": t0.Add(4 * time.Minute)}}})
	f.obs = append(f.obs, obsRow(jailed, 4, "Updated"))
	f.events = append([]store.EventRow{{ID: "kubescope-quarantine-p0", UID: "p0", Kind: "Pod", Namespace: "demo", Name: "web-0-a", Reason: "Quarantined",
		TS: t0.Add(4 * time.Minute), Count: 1, Severity: "WARN", Component: "kubescope (격리 라벨)"}}, f.events...)
	line := func(sec int, bin, args, action string) []string {
		at := t0.Add(3*time.Minute + time.Duration(sec)*time.Second)
		var l string
		if action == "" {
			l = `{"process_exec":{"process":{"exec_id":"e` + bin + `","binary":"` + bin + `","arguments":"` + args + `","pod":{"namespace":"demo","name":"web-0-a"}}},"time":"` + at.Format(time.RFC3339) + `"}`
		} else {
			l = `{"process_kprobe":{"process":{"exec_id":"x` + strconv.Itoa(sec) + `","binary":"/usr/bin/bash","pod":{"namespace":"demo","name":"web-0-a"}},"function_name":"security_bprm_creds_for_exec","args":[{"linux_binprm_arg":{"path":"` + bin + `"}}],"policy_name":"privesc-block","action":"KPROBE_ACTION_SIGKILL"},"time":"` + at.Format(time.RFC3339) + `"}`
		}
		return []string{strconv.FormatInt(at.UnixNano(), 10), l}
	}
	loki := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		vals := [][]string{line(30, "/usr/bin/su", "", "kill"), line(20, "/usr/bin/su", "", "kill"), line(10, "/usr/bin/su", "", "kill"), line(5, "/usr/bin/rm", "-rf /", "")}
		b, _ := json.Marshal(map[string]any{"data": map[string]any{"result": []any{map[string]any{"values": vals}}}})
		_, _ = w.Write(b)
	}))
	defer loki.Close()
	s, h := newTestServer(f)
	c, err := tetragon.New(loki.URL, `{job="tetragon"}`)
	if err != nil {
		t.Fatal(err)
	}
	s.WithTetragon(c)
	s.now = func() time.Time { return t0.Add(10 * time.Minute) }
	var out struct {
		Steps    []storyStep
		Security storySecurity
	}
	get(t, h, "/api/v1/resources/d1/story?from=2026-11-30T10:00:00Z", &out)
	var sec []storyStep
	for _, st := range out.Steps {
		if st.Type == "security" {
			sec = append(sec, st)
		}
		if st.Type == "event" && st.Reason == "Quarantined" && st.Source != "n8n (격리 라벨)" {
			t.Errorf("격리한 도구: %q", st.Source)
		}
	}
	if out.Security.State != "ok" || len(sec) != 2 {
		t.Fatalf("rm 실행 하나, su 차단 묶음 하나: %+v %+v", out.Security, sec)
	}
	if sec[0].Message != "/usr/bin/rm -rf /" || sec[0].Reason != "EXEC" || sec[1].Reason != "SIGKILL" || sec[1].Count != 3 || sec[1].Until == nil || sec[1].Severity != "WARN" {
		t.Errorf("단계: %+v", sec)
	}
}

// runc 내부 실행은 빼고, 같은 명령이 여러 파일을 훑은 기록(POST)은 하나로 묶는다.
func TestGroupSecurityFolds(t *testing.T) {
	ev := func(s int, proc, action, hook, target string) tetragon.Event {
		return tetragon.Event{At: t0.Add(time.Duration(s) * time.Second), Process: proc, Action: action, Hook: hook, Target: target}
	}
	got := groupSecurity(ResourceRef{UID: "p"}, []tetragon.Event{
		ev(0, "/proc/self/fd/7 init", "EXEC", "", ""),
		ev(1, "/usr/bin/rm -rf /", "POST", "security_file_open", "/sys/class/mem"),
		ev(2, "/usr/bin/rm -rf /", "POST", "security_file_open", "/sys/devices/mem"),
		ev(3, "/usr/bin/bash", "SIGKILL", "security_bprm_creds_for_exec", "/usr/bin/su"),
		ev(4, "/usr/bin/bash", "SIGKILL", "security_bprm_creds_for_exec", "/usr/bin/sudo"),
	})
	if len(got) != 3 || got[0].Count != 2 || !got[0].TargetsMore || got[0].Target != "/sys/class/mem" || got[1].Target != "/usr/bin/su" || got[2].Target != "/usr/bin/sudo" {
		t.Errorf("묶음: %+v", got)
	}
}

// slowSource 는 처음 조회가 기다리는 시간을 넘긴다. 끝까지 마친 답을 기억해 다음 조회에 바로 준다.
type slowSource struct {
	mu   sync.Mutex
	seen map[string]bool
}

func (s *slowSource) Commit(_ context.Context, _, sha string) *github.Commit {
	s.mu.Lock()
	known := s.seen[sha]
	s.mu.Unlock()
	if !known {
		time.Sleep(150 * time.Millisecond)
		s.mu.Lock()
		s.seen[sha] = true
		s.mu.Unlock()
	}
	return &github.Commit{SHA: sha, Title: "커밋 " + sha}
}
func (*slowSource) Changed(context.Context, string, string, string) string { return "" }

// 기다리는 시간을 넘긴 조회는 응답에서 빠지지만 끊기지 않고 끝나, 다음 응답에는 붙는다.
func TestDescribeDeploysFinishesInBackground(t *testing.T) {
	old := describeWait
	describeWait = 30 * time.Millisecond
	defer func() { describeWait = old }()
	src := &slowSource{seen: map[string]bool{}}
	s := &Server{Commits: src}
	first := []deploy{{RepoURL: "https://github.com/me/deploy", Revision: "abc1234"}}
	s.describeDeploys(context.Background(), first)
	if first[0].Commit != nil {
		t.Fatalf("기다리지 않았어야 한다: %+v", first[0].Commit)
	}
	time.Sleep(300 * time.Millisecond)
	again := []deploy{{RepoURL: "https://github.com/me/deploy", Revision: "abc1234"}}
	s.describeDeploys(context.Background(), again)
	if again[0].Commit == nil || again[0].Commit.Title != "커밋 abc1234" {
		t.Fatalf("뒤에서 마친 답이 없다: %+v", again[0])
	}
}

// 다 받지 못하고 돌아오면 false: 배포 목록은 이것으로 describing 을 켠다.
func TestDescribeDeploysWithinReportsPending(t *testing.T) {
	s := &Server{Commits: &slowSource{seen: map[string]bool{}}}
	d := []deploy{{RepoURL: "https://github.com/me/deploy", Revision: "def5678"}}
	if s.describeDeploysWithin(context.Background(), d, 10*time.Millisecond) {
		t.Fatal("느린 조회를 기다리지 않았는데 다 받았다고 했다")
	}
	if !s.describeDeploysWithin(context.Background(), nil, time.Millisecond) {
		t.Fatal("물을 것이 없으면 다 받은 것이다")
	}
}

type changedSource struct{}

func (changedSource) Commit(_ context.Context, _, sha string) *github.Commit {
	return &github.Commit{Repo: "x/x", SHA: sha, Title: "커밋 " + sha}
}
func (changedSource) Changed(context.Context, string, string, string) string { return "old999" }

type commitsFunc func(repo, sha string) *github.Commit

func (f commitsFunc) Commit(_ context.Context, repo, sha string) *github.Commit { return f(repo, sha) }
func (f commitsFunc) Changed(context.Context, string, string, string) string    { return "" }

// Argo Rollouts 의 Rollout 도 새 ReplicaSet 으로 배포하고, Flux 가 관리하면 Kustomization 의 리비전을 배포로 잇는다.
func TestRolloutsArgoRolloutAndFlux(t *testing.T) {
	flux := map[string]any{"meta": map[string]any{"labels": map[string]string{
		"kustomize.toolkit.fluxcd.io/name": "apps", "kustomize.toolkit.fluxcd.io/namespace": "flux-system"}}}
	ro := withJSON(row("ro1", "Rollout", "demo", "web", "healthy"), flux)
	progressing := ro
	progressing.Status = "pending"
	rs := ownedBy(row("rs1", "ReplicaSet", "demo", "web-1", "pending", "ro1"), "Rollout", "web")
	rs.FirstSeenAt = t0.Add(time.Minute)
	ks := withJSON(row("ks", "Kustomization", "flux-system", "apps", "healthy"), map[string]any{"lens": map[string]any{"fields": map[string]any{
		"spec.path": "./apps/web", "spec.sourceRef.kind": "GitRepository", "spec.sourceRef.name": "infra", "status.lastAppliedRevision": "main@sha1:abc1234def"}}})
	git := withJSON(row("git", "GitRepository", "flux-system", "infra", "healthy"), map[string]any{"lens": map[string]any{"fields": map[string]any{"spec.url": "https://github.com/acme/infra"}}})
	f := &fakeReader{rows: []store.ResourceRow{ro, rs, ks, git}, obs: []store.ObservationRow{
		obsRow(progressing, 1, "Updated"), obsRow(rs, 1, "Created"), obsRow(ro, 6, "Updated"),
	}}
	s, h := newTestServer(f)
	s.now = func() time.Time { return t0.Add(10 * time.Minute) }
	var out struct{ Items []rolloutItem }
	get(t, h, "/api/v1/rollouts", &out)
	if len(out.Items) != 1 {
		t.Fatalf("%+v", out.Items)
	}
	it := out.Items[0]
	if it.Workload.Kind != "Rollout" || it.Workload.UID != "ro1" || it.FinishedAt == nil || !it.FinishedAt.Equal(t0.Add(6*time.Minute)) {
		t.Fatalf("Rollout 배포: %+v", it)
	}
	o := it.Origin
	if o == nil || o.Application.Kind != "Kustomization" || o.Revision != "abc1234def" || o.RepoURL != "https://github.com/acme/infra" || o.Path != "apps/web" ||
		o.Via == nil || o.Via.UID != "ro1" {
		t.Fatalf("Flux 배포: %+v", o)
	}
}

func TestFluxRevision(t *testing.T) {
	for in, want := range map[string]string{"main@sha1:abc": "abc", "sha256:def": "def", "1.4.2": "1.4.2", "v1.0@sha256:fff": "fff", "": ""} {
		if got := fluxRevision(in); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
}

// Flux 의 리비전이 바뀌고 그 무렵 Flux 가 적용한 리소스가 있으면 동기화로 센다. 구간의 첫 기록은 앞을 몰라 세지 않는다.
func TestFluxSyncs(t *testing.T) {
	ks := func(rev string) store.ResourceRow {
		return withJSON(row("ks", "Kustomization", "flux-system", "apps", "healthy"), map[string]any{"lens": map[string]any{"fields": map[string]any{
			"spec.path": "./apps", "spec.sourceRef.kind": "GitRepository", "spec.sourceRef.name": "infra", "status.lastAppliedRevision": rev}}})
	}
	git := withJSON(row("git", "GitRepository", "flux-system", "infra", "healthy"), map[string]any{"lens": map[string]any{"fields": map[string]any{"spec.url": "https://github.com/acme/infra"}}})
	labels := map[string]string{"kustomize.toolkit.fluxcd.io/name": "apps", "kustomize.toolkit.fluxcd.io/namespace": "flux-system"}
	cm := withJSON(row("cm", "ConfigMap", "demo", "web-config", "unknown"), map[string]any{"meta": map[string]any{"labels": labels},
		"managers": []map[string]any{{"manager": "kustomize-controller", "operation": "Apply", "time": t0.Add(10 * time.Minute)}}})
	other := withJSON(row("o", "ConfigMap", "demo", "by-hand", "unknown"), map[string]any{"managers": []map[string]any{{"manager": "kubectl", "time": t0.Add(10 * time.Minute)}}})
	st := NewState(t0, []store.ResourceRow{ks("main@sha1:bbb"), git, cm})
	obs := []store.ObservationRow{obsRow(ks("main@sha1:aaa"), 1, "Updated"), obsRow(ks("main@sha1:aaa"), 5, "Updated"),
		obsRow(cm, 10, "Updated"), obsRow(other, 10, "Updated"), obsRow(ks("main@sha1:bbb"), 11, "Updated")}
	got := fluxSyncs(st, obs, t0, t0.Add(time.Hour), nil)
	if len(got) != 1 {
		t.Fatalf("%+v", got)
	}
	sy := got[0]
	if sy.Application.Kind != "Kustomization" || sy.Revision != "bbb" || !sy.DeployedAt.Equal(t0.Add(11*time.Minute)) || sy.RepoURL != "https://github.com/acme/infra" || sy.Path != "apps" ||
		len(sy.Changed) != 1 || sy.Changed[0].UID != "cm" {
		t.Fatalf("%+v", sy)
	}
}

// 리소스 상세의 "어디서 왔나": Argo CD 가 없으면 Flux 의 리비전을 잇는다. 파드면 그 ReplicaSet 이 기준이다.
func TestResourceFluxOrigin(t *testing.T) {
	flux := map[string]any{"meta": map[string]any{"labels": map[string]string{
		"helm.toolkit.fluxcd.io/name": "web", "helm.toolkit.fluxcd.io/namespace": "demo"}}}
	dep := withJSON(row("d1", "Deployment", "demo", "web", "healthy"), flux)
	rs := ownedBy(row("rs1", "ReplicaSet", "demo", "web-1", "healthy", "d1"), "Deployment", "web")
	pod := ownedBy(row("p1", "Pod", "demo", "web-1-a", "healthy", "rs1"), "ReplicaSet", "web-1")
	hr := withJSON(row("hr", "HelmRelease", "demo", "web", "healthy"), map[string]any{"lens": map[string]any{"fields": map[string]any{"status.lastAttemptedRevision": "1.4.2"}}})
	_, h := newTestServer(&fakeReader{rows: []store.ResourceRow{dep, rs, pod, hr}})
	var out struct{ Origin *origin }
	get(t, h, "/api/v1/resources/p1", &out)
	o := out.Origin
	if o == nil || o.Application.Kind != "HelmRelease" || o.Revision != "1.4.2" || o.Anchor.UID != "rs1" || o.Via == nil || o.Via.UID != "d1" {
		t.Fatalf("%+v", o)
	}
	out.Origin = nil
	get(t, h, "/api/v1/resources/hr", &out)
	if out.Origin != nil {
		t.Fatalf("Flux 리소스 자신: %+v", out.Origin)
	}
}
