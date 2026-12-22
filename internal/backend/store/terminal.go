package store

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// AuditTerminalSession 은 kubectl 터미널을 열고 닫은 것을 남긴다. phase 는 started, done, failed, denied 다.
func (s *Store) AuditTerminalSession(ctx context.Context, who Actor, session, pod, phase, reason string) error {
	outcome := "allowed"
	if phase == ChangeDenied {
		outcome = "denied"
	}
	detail := map[string]any{"phase": phase, "session": session}
	if pod != "" {
		detail["pod"] = pod
	}
	return audit(ctx, s.pool, who, change{action: "terminal.session", target: "kubectl", detail: detail, reason: reason}, outcome)
}

// AuditTerminalCommand 는 kubectl 터미널에서 Enter 로 보낸 한 줄이다. 기록하지 못하면 그 줄은 보내지 않는다.
func (s *Store) AuditTerminalCommand(ctx context.Context, who Actor, session, line string, approx, cancelled bool) error {
	detail := map[string]any{"session": session, "command": line}
	if approx {
		detail["approx"] = true
	}
	if cancelled {
		detail["cancelled"] = true
	}
	return audit(ctx, s.pool, who, change{action: "terminal.command", target: "kubectl", detail: detail}, "allowed")
}

// TerminalAPI 는 kubectl 터미널이 프록시로 보낸 요청 하나다.
type TerminalAPI struct {
	Session, Method, Path, Verb      string
	Namespace, Group, Resource, Name string
	Subresource, Permission, Reason  string
	Denied                           bool
}

// AuditTerminalAPI 는 kubectl 터미널이 보낸 바꾸는 요청과 exec·logs, 막은 요청을 남긴다. 읽기 요청은 남기지 않는다.
func (s *Store) AuditTerminalAPI(ctx context.Context, who Actor, a TerminalAPI) error {
	outcome := "allowed"
	if a.Denied {
		outcome = "denied"
	}
	detail := map[string]any{"session": a.Session, "method": a.Method, "path": a.Path, "verb": a.Verb}
	for k, v := range map[string]string{"namespace": a.Namespace, "group": a.Group, "resource": a.Resource, "name": a.Name, "subresource": a.Subresource, "permission": a.Permission} {
		if v != "" {
			detail[k] = v
		}
	}
	target := a.Resource
	if a.Namespace != "" {
		target = a.Namespace + "/" + target
	}
	if a.Name != "" {
		target += "/" + a.Name
	}
	return audit(ctx, s.pool, who, change{action: "terminal.api", target: target, detail: detail, reason: a.Reason}, outcome)
}

// TerminalSession 은 내 kubectl 터미널 하나의 요약이다.
type TerminalSession struct {
	Session  string     `json:"session"`
	Started  time.Time  `json:"started"`
	Ended    *time.Time `json:"ended,omitempty"`
	Reason   string     `json:"reason,omitempty"`
	Commands int        `json:"commands"`
	Changes  int        `json:"changes"`
}

// TerminalSessions 는 사람(user ID)의 최근 kubectl 터미널을 새것부터 limit 개 준다.
func (s *Store) TerminalSessions(ctx context.Context, user string, limit int) ([]TerminalSession, error) {
	rows, err := s.pool.Query(ctx, `
with mine as (
  select ts, action, outcome, detail, coalesce(reason, '') as reason from audit_log
  where actor_id = $1 and action in ('terminal.session', 'terminal.command', 'terminal.api') and ts > now() - interval '30 days'
), started as (
  select detail->>'session' as session, min(ts) as started from mine
  where action = 'terminal.session' and detail->>'phase' = 'started' group by 1
)
select s.session, s.started,
  (select max(ts) from mine m where m.action = 'terminal.session' and m.detail->>'session' = s.session and m.detail->>'phase' <> 'started'),
  coalesce((select m.reason from mine m where m.action = 'terminal.session' and m.detail->>'session' = s.session and m.detail->>'phase' <> 'started' order by ts desc limit 1), ''),
  (select count(*) from mine m where m.action = 'terminal.command' and m.detail->>'session' = s.session and coalesce(m.detail->>'cancelled', '') = ''),
  (select count(*) from mine m where m.action = 'terminal.api' and m.detail->>'session' = s.session and m.outcome = 'allowed' and m.detail->>'method' <> 'GET')
from started s order by s.started desc limit $2`, user, limit)
	if err != nil {
		return nil, fmt.Errorf("터미널 기록 조회: %w", err)
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (t TerminalSession, err error) {
		return t, r.Scan(&t.Session, &t.Started, &t.Ended, &t.Reason, &t.Commands, &t.Changes)
	})
}
