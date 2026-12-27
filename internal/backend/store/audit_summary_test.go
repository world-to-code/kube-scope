package store

import (
	"testing"
	"time"
)

func TestAuditSummary(t *testing.T) {
	s, ctx := open(t)
	for _, q := range []string{
		`insert into audit_log (actor_id, actor, actor_login, action, target, outcome, detail) values ('u1', '김', 'kim', 'login', 'kim', 'allowed', '{}')`,
		`insert into audit_log (actor_id, actor, actor_login, action, target, outcome, detail) values ('u1', '김', 'kim', 'pod.exec', 'shop/web', 'allowed', '{"session":"s1","phase":"started"}')`,
		`insert into audit_log (actor_id, actor, actor_login, action, target, outcome, detail) values ('u1', '김', 'kim', 'resource.delete', 'shop/web', 'allowed', '{}')`,
		`insert into audit_log (actor_id, actor, actor_login, action, target, outcome, detail) values ('u2', '이', 'lee', 'grant.create', 'g1', 'denied', '{}')`,
		`insert into audit_log (actor_id, actor, actor_login, action, target, outcome, detail) values ('u2', '이', 'lee', 'channel.create', 'c1', 'allowed', '{}')`,
		`insert into audit_log (actor_id, actor, actor_login, action, target, outcome, detail) values ('u1', '김', 'chatbot:question/7', 'mcp.tool', 'events', 'allowed', '{}')`,
		`insert into audit_log (ts, actor_id, actor, action, target, outcome, detail) values (now() - interval '3 days', 'u3', '박', 'login', 'park', 'allowed', '{}')`,
	} {
		if _, err := s.pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	sum, err := s.AuditSummaryFrom(ctx, time.Now().Add(-24*time.Hour), AuditScope{})
	if err != nil {
		t.Fatal(err)
	}
	if sum.Total != 6 || sum.Denied != 1 || sum.People != 2 || sum.Bucket != 3600 {
		t.Errorf("합계: %+v", sum)
	}
	types := map[string]AuditCount{}
	for _, c := range sum.Types {
		types[c.Key] = c
	}
	if types["session"].Total != 1 || types["terminal"].Total != 1 || types["resource"].Total != 2 || types["access"].Denied != 1 ||
		types["channel"].Total != 1 || types["mcp"].Total != 1 {
		t.Errorf("종류: %+v", sum.Types)
	}
	if len(sum.Actors) != 2 || sum.Actors[0].ID != "u1" || sum.Actors[0].Total != 3 || sum.Actors[1].Denied != 1 {
		t.Errorf("사람 (챗봇 호출은 빼고): %+v", sum.Actors)
	}
	if len(sum.Buckets) == 0 || sum.Buckets[len(sum.Buckets)-1].Total == 0 {
		t.Errorf("시간 칸: %+v", sum.Buckets)
	}
	if len(sum.Notable) != 2 || sum.Notable[0].Action != "grant.create" || sum.Notable[1].Action != "resource.delete" {
		t.Errorf("눈여겨볼 기록: %+v", sum.Notable)
	}
	week, err := s.AuditSummaryFrom(ctx, time.Now().Add(-7*24*time.Hour), AuditScope{})
	if err != nil || week.Total != 7 || week.Bucket != 86400 || week.People != 3 {
		t.Errorf("7일: %+v %v", week, err)
	}
}
