package store

import (
	"errors"
	"testing"
	"time"
)

func TestSession(t *testing.T) {
	s, ctx := open(t)
	now := time.Now()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	live := Session{Issuer: "https://idp", Subject: "s1", Username: "kim", Groups: []string{"admins"}, ExpiresAt: now.Add(time.Hour)}
	must(s.CreateSession(ctx, []byte("old"), Session{Subject: "s0", ExpiresAt: now.Add(-time.Minute)}))
	if _, err := s.GetSession(ctx, []byte("old"), now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("끝난 세션이 유효하다: %v", err)
	}
	must(s.CreateSession(ctx, []byte("live"), live))
	var n int
	must(s.pool.QueryRow(ctx, `select count(*) from auth_session`).Scan(&n))
	if n != 1 {
		t.Fatalf("끝난 세션이 남았다: %d", n)
	}
	got, err := s.GetSession(ctx, []byte("live"), now)
	must(err)
	if got.Username != "kim" || got.Subject != "s1" || len(got.Groups) != 1 || got.Groups[0] != "admins" {
		t.Fatalf("세션이 다르다: %+v", got)
	}
	if _, err := s.GetSession(ctx, []byte("live"), now.Add(2*time.Hour)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("시간이 지난 세션이 유효하다: %v", err)
	}
	must(s.DeleteSession(ctx, []byte("live")))
	if _, err := s.GetSession(ctx, []byte("live"), now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("지운 세션이 유효하다: %v", err)
	}
}
