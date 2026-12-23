package store

import (
	"errors"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// 화면에서 시작한 수정안 요청: 고칠 권한이 있는 사람만, 잇달아 누르면 거절, 챗봇은 Slack 자리 없이(origin {}) 가져간다.
func TestRequestFix(t *testing.T) {
	s, ctx := open(t)
	const idp = "https://idp"
	if _, err := s.EnsureRoot(ctx, idp, "boss"); err != nil {
		t.Fatal(err)
	}
	boss, err := s.ActorFor(ctx, idp, "boss")
	if err != nil {
		t.Fatal(err)
	}
	var unit string
	if err := s.pool.QueryRow(ctx, `select unit_id::text from access_user where id = $1`, boss.ID).Scan(&unit); err != nil {
		t.Fatal(err)
	}
	dev, err := s.CreateUser(ctx, boss, unit, "dev")
	if err != nil {
		t.Fatal(err)
	}
	target := access.Scope{Namespace: "shop", Group: "apps", Resource: "deployments", Name: "web"}
	body := []byte(`{"category":"config"}`)
	if _, err := s.RequestFix(ctx, Actor{ID: dev, Name: "dev"}, target, "cost", body); !errors.Is(err, access.ErrDenied) {
		t.Fatalf("권한 없이 요청: %v", err)
	}
	id, err := s.RequestFix(ctx, boss, target, "cost", body)
	if err != nil || id == 0 {
		t.Fatal(id, err)
	}
	if _, err := s.RequestFix(ctx, boss, target, "cost", body); !errors.Is(err, ErrTooMany) {
		t.Fatalf("잇달아 누름: %v", err)
	}
	if _, err := s.RequestFix(ctx, boss, target, "cost", make([]byte, fixRequestMax+1)); !errors.Is(err, access.ErrInvalid) {
		t.Fatalf("너무 큰 인계서: %v", err)
	}
	got, err := s.TakeActions(ctx, Hook{ID: "h"}, 10)
	if err != nil || len(got) != 1 || got[0].Action != FixRequestAction || got[0].Value != string(body) || string(got[0].Origin) != "{}" || got[0].User != boss.ID {
		t.Fatalf("가져간 것: %+v %v", got, err)
	}
}
