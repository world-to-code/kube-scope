package store

import (
	"errors"
	"testing"
)

func TestGitHubAppAndState(t *testing.T) {
	s, ctx := open(t)
	root, other := Actor{ID: "r", Name: "root"}, Actor{ID: "o", Name: "other"}
	if _, err := s.GitHubApp(ctx); !errors.Is(err, ErrNotFound) {
		t.Fatalf("처음: %v", err)
	}
	old, err := s.NewGitHubState(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	state, err := s.NewGitHubState(ctx, root)
	if err != nil || state == old || len(state) < 40 {
		t.Fatalf("%q %v", state, err)
	}
	// 다시 시작하면 이전 값은 못 쓴다. 남의 값도 못 쓴다. 한 번만 쓴다.
	if err := s.ClaimGitHubState(ctx, root, old); !errors.Is(err, ErrNotFound) {
		t.Errorf("이전 값: %v", err)
	}
	if err := s.ClaimGitHubState(ctx, other, state); !errors.Is(err, ErrNotFound) {
		t.Errorf("남의 값: %v", err)
	}
	if err := s.ClaimGitHubState(ctx, root, state); err != nil {
		t.Fatal(err)
	}
	if err := s.ClaimGitHubState(ctx, root, state); !errors.Is(err, ErrNotFound) {
		t.Errorf("두 번째: %v", err)
	}
	// 오래된 값은 못 쓴다
	stale, _ := s.NewGitHubState(ctx, root)
	if _, err := s.pool.Exec(ctx, `update github_state set created_at = now() - interval '61 minutes'`); err != nil {
		t.Fatal(err)
	}
	if err := s.ClaimGitHubState(ctx, root, stale); !errors.Is(err, ErrNotFound) {
		t.Errorf("오래된 값: %v", err)
	}

	app := GitHubApp{AppID: 7, Slug: "kubescope-x", Name: "KubeScope", Owner: "me", HTMLURL: "https://github.com/apps/kubescope-x", PrivateKey: []byte{1, 2, 3}}
	if err := s.SaveGitHubApp(ctx, root, app); err != nil {
		t.Fatal(err)
	}
	app.AppID, app.PrivateKey = 8, []byte{9}
	if err := s.SaveGitHubApp(ctx, root, app); err != nil {
		t.Fatal(err)
	}
	got, err := s.GitHubApp(ctx)
	if err != nil || got.AppID != 8 || string(got.PrivateKey) != "\x09" || got.CreatedBy != "root" || got.CreatedAt.IsZero() {
		t.Fatalf("%+v %v", got, err)
	}
	if err := s.DeleteGitHubApp(ctx, root); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteGitHubApp(ctx, root); !errors.Is(err, ErrNotFound) {
		t.Errorf("없는 것 지우기: %v", err)
	}
	var n int
	if err := s.pool.QueryRow(ctx, `select count(*) from audit_log where action like 'github.%'`).Scan(&n); err != nil || n != 6 {
		t.Errorf("감사 기록 %d건 %v", n, err)
	}
}
