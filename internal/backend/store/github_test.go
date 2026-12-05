package store

import (
	"errors"
	"testing"
)

func TestGitHubAppAndState(t *testing.T) {
	s, ctx := open(t)
	root, other := Actor{ID: "r", Name: "root"}, Actor{ID: "o", Name: "other"}
	if list, err := s.GitHubApps(ctx); err != nil || len(list) != 0 {
		t.Fatalf("처음: %v", err)
	}
	old, err := s.NewGitHubState(ctx, root, "my-org")
	if err != nil {
		t.Fatal(err)
	}
	state, err := s.NewGitHubState(ctx, root, "my-org")
	if err != nil || state == old || len(state) < 40 {
		t.Fatalf("%q %v", state, err)
	}
	// 다시 시작하면 이전 값은 못 쓴다. 남의 값도 못 쓴다. 한 번만 쓴다.
	if _, err := s.ClaimGitHubState(ctx, root, old); !errors.Is(err, ErrNotFound) {
		t.Errorf("이전 값: %v", err)
	}
	if _, err := s.ClaimGitHubState(ctx, other, state); !errors.Is(err, ErrNotFound) {
		t.Errorf("남의 값: %v", err)
	}
	if org, err := s.ClaimGitHubState(ctx, root, state); err != nil || org != "my-org" {
		t.Fatal(err)
	}
	if _, err := s.ClaimGitHubState(ctx, root, state); !errors.Is(err, ErrNotFound) {
		t.Errorf("두 번째: %v", err)
	}
	// 오래된 값은 못 쓴다
	stale, _ := s.NewGitHubState(ctx, root, "my-org")
	if _, err := s.pool.Exec(ctx, `update github_state set created_at = now() - interval '61 minutes'`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ClaimGitHubState(ctx, root, stale); !errors.Is(err, ErrNotFound) {
		t.Errorf("오래된 값: %v", err)
	}

	app := GitHubApp{AppID: 7, Slug: "kubescope-x", Name: "KubeScope", Owner: "me", HTMLURL: "https://github.com/apps/kubescope-x", PrivateKey: []byte{1, 2, 3}}
	if err := s.SaveGitHubApp(ctx, root, app); err != nil {
		t.Fatal(err)
	}
	// 같은 앱을 다시 저장하면 키가 바뀌고, 다른 앱은 나란히 놓인다 (조직마다 하나씩).
	app.PrivateKey = []byte{9}
	if err := s.SaveGitHubApp(ctx, root, app); err != nil {
		t.Fatal(err)
	}
	org := app
	org.AppID, org.Slug, org.Owner = 8, "kubescope-org", "my-org"
	if err := s.SaveGitHubApp(ctx, root, org); err != nil {
		t.Fatal(err)
	}
	got, err := s.GitHubApps(ctx)
	if err != nil || len(got) != 2 || got[0].AppID != 7 || string(got[0].PrivateKey) != "\x09" || got[0].CreatedBy != "root" || got[0].CreatedAt.IsZero() || got[1].Owner != "my-org" {
		t.Fatalf("%+v %v", got, err)
	}
	if err := s.DeleteGitHubApp(ctx, root, 7); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteGitHubApp(ctx, root, 7); !errors.Is(err, ErrNotFound) {
		t.Errorf("없는 것 지우기: %v", err)
	}
	if got, _ := s.GitHubApps(ctx); len(got) != 1 || got[0].AppID != 8 {
		t.Errorf("남은 앱: %+v", got)
	}
	var n int
	if err := s.pool.QueryRow(ctx, `select count(*) from audit_log where action like 'github.%'`).Scan(&n); err != nil || n != 7 {
		t.Errorf("감사 기록 %d건 %v", n, err)
	}
}
