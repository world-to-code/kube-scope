package store

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// API 토큰: 본인과 최고 관리자만 만들고, 해시만 남고, 만료·폐기·사용 중지면 못 쓴다 (12-03).
func TestAPITokens(t *testing.T) {
	s, ctx := open(t)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	const idp = "https://idp"
	if _, err := s.EnsureRoot(ctx, idp, "boss"); err != nil {
		t.Fatal(err)
	}
	boss, err := s.ActorFor(ctx, idp, "boss")
	must(err)
	var unit string
	must(s.pool.QueryRow(ctx, `select unit_id::text from access_user where id = $1`, boss.ID).Scan(&unit))
	bot, err := s.CreateUser(ctx, boss, unit, "kube-chatops")
	must(err)
	dev, err := s.CreateUser(ctx, boss, unit, "dev")
	must(err)
	devActor := Actor{ID: dev, Name: "dev"}

	// 최고 관리자는 다른 사용자의 토큰을 만든다
	token, info, err := s.CreateToken(ctx, boss, bot, "agent", 30*24*time.Hour)
	must(err)
	if !strings.HasPrefix(token, TokenPrefix) || len(token) < 40 || info.User != bot || info.CreatedBy != boss.ID {
		t.Fatalf("토큰: %q %+v", token, info)
	}
	var stored int
	must(s.pool.QueryRow(ctx, `select count(*) from api_token where hash::text like '%' || $1 || '%'`, token[4:12]).Scan(&stored))
	if stored != 0 {
		t.Fatal("토큰이 그대로 저장됐다")
	}
	now := time.Now()
	who, err := s.TokenActor(ctx, token, now)
	must(err)
	if who.ID != bot || who.Name != "kube-chatops" {
		t.Fatalf("주인: %+v", who)
	}
	// 사용자 관리 권한만으로는 남의 토큰을 못 만든다 (그 사람의 권한을 얻게 된다)
	if _, _, err := s.CreateToken(ctx, devActor, bot, "x", time.Hour*24); !errors.Is(err, access.ErrDenied) {
		t.Errorf("남의 토큰: %v", err)
	}
	// 본인은 된다
	mine, _, err := s.CreateToken(ctx, devActor, dev, "mine", time.Hour*24)
	must(err)
	for _, bad := range []struct {
		name string
		ttl  time.Duration
	}{{"", time.Hour}, {"x", 0}, {"x", TokenMaxTTL + time.Hour}} {
		if _, _, err := s.CreateToken(ctx, boss, bot, bad.name, bad.ttl); !errors.Is(err, access.ErrInvalid) {
			t.Errorf("잘못된 입력 %+v: %v", bad, err)
		}
	}
	// 만료, 모르는 토큰, 앞머리 없는 값
	for _, c := range []struct {
		token string
		at    time.Time
	}{{token, now.Add(31 * 24 * time.Hour)}, {TokenPrefix + "nope", now}, {token[4:], now}} {
		if _, err := s.TokenActor(ctx, c.token, c.at); !errors.Is(err, ErrNotFound) {
			t.Errorf("%q 를 받았다: %v", c.token, err)
		}
	}
	// 목록: 본인과 관리자. 토큰 값은 없다.
	list, err := s.Tokens(ctx, boss, bot)
	must(err)
	if len(list) != 1 || list[0].Name != "agent" || list[0].LastUsedAt == nil {
		t.Fatalf("목록: %+v", list)
	}
	if _, err := s.Tokens(ctx, devActor, bot); err == nil {
		t.Error("관리자가 아닌데 남의 토큰 목록을 봤다")
	}
	// 사용 중지하면 못 쓴다
	must(s.SetUserDisabled(ctx, boss, dev, true))
	if _, err := s.TokenActor(ctx, mine, now); !errors.Is(err, ErrNotFound) {
		t.Errorf("사용 중지한 사용자의 토큰: %v", err)
	}
	// 폐기
	must(s.RevokeToken(ctx, boss, info.ID))
	if _, err := s.TokenActor(ctx, token, now); !errors.Is(err, ErrNotFound) {
		t.Errorf("폐기한 토큰: %v", err)
	}
	got, err := s.Audit(ctx, AuditFilter{Limit: 50})
	must(err)
	seen := map[string]int{}
	for _, e := range got {
		seen[e.Action+" "+e.Outcome]++
	}
	if seen["token.create allowed"] != 2 || seen["token.create denied"] != 4 || seen["token.revoke allowed"] != 1 {
		t.Errorf("감사 기록: %v", seen)
	}
	must(s.AuditTool(ctx, who, "find_resources", map[string]any{"namespace": "demo"}, "allowed"))
	tools, err := s.Audit(ctx, AuditFilter{Actor: bot, Limit: 5})
	must(err)
	if len(tools) != 1 || tools[0].Action != "mcp.tool" || tools[0].Target != "find_resources" {
		t.Errorf("도구 감사 기록: %+v", tools)
	}
}
