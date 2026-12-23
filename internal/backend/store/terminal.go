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

// TerminalSession 은 내 터미널 하나의 요약이다. Kind 는 kubectl, node, pod 다.
type TerminalSession struct {
	Session   string     `json:"session"`
	Kind      string     `json:"kind"`
	Target    string     `json:"target,omitempty"`
	Container string     `json:"container,omitempty"`
	Started   time.Time  `json:"started"`
	Ended     *time.Time `json:"ended,omitempty"`
	Last      time.Time  `json:"last"`
	Reason    string     `json:"reason,omitempty"`
	Commands  int        `json:"commands"`
	Changes   int        `json:"changes"`
	Denied    int        `json:"denied"`
}

// 세션을 이루는 감사 기록. 여는 줄(phase)과 명령 줄, kubectl 이 보낸 요청이다.
const (
	sessionOpen  = `('terminal.session', 'node.shell', 'pod.exec')`
	sessionLines = `('terminal.session', 'terminal.command', 'terminal.api', 'node.shell', 'node.shell.command', 'pod.exec', 'pod.exec.command')`
	// audit_log_sessions 색인의 조건과 같아야 색인을 쓴다.
	sessionIndex = `(action like 'terminal.%' or action like 'node.shell%' or action like 'pod.exec%')`
)

// TerminalSessions 는 사람(user ID)의 최근 터미널(kubectl, 노드 셸, Pod 터미널)을 새것부터 limit 개 준다.
func (s *Store) TerminalSessions(ctx context.Context, user string, limit int) ([]TerminalSession, error) {
	rows, err := s.pool.Query(ctx, `
with mine as (
  select ts, action, outcome, target, detail, coalesce(reason, '') as reason, detail->>'session' as session
  from audit_log
  where actor_id = $1 and `+sessionIndex+` and action in `+sessionLines+`
    and ts > now() - interval '30 days' and coalesce(detail->>'session', '') <> ''
), s as (
  select session,
    min(ts) filter (where action in `+sessionOpen+` and detail->>'phase' = 'started') as started,
    max(ts) filter (where action in `+sessionOpen+` and detail->>'phase' <> 'started') as ended,
    (array_agg(reason order by ts desc) filter (where action in `+sessionOpen+` and detail->>'phase' <> 'started'))[1] as reason,
    (array_agg(action order by ts) filter (where action in `+sessionOpen+`))[1] as kind,
    (array_agg(target order by ts) filter (where action in `+sessionOpen+`))[1] as target,
    (array_agg(coalesce(detail->>'container', '') order by ts) filter (where action in `+sessionOpen+`))[1] as container,
    max(ts) as last,
    count(*) filter (where action like '%.command' and coalesce(detail->>'cancelled', '') = '') as commands,
    count(*) filter (where action = 'terminal.api' and outcome = 'allowed' and detail->>'method' <> 'GET') as changes,
    count(*) filter (where action = 'terminal.api' and outcome = 'denied') as denied
  from mine group by session
)
select session, kind, target, container, started, ended, last, coalesce(reason, ''), commands, changes, denied
from s where started is not null order by started desc limit $2`, user, limit)
	if err != nil {
		return nil, fmt.Errorf("터미널 기록 조회: %w", err)
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (t TerminalSession, err error) {
		var kind string
		err = r.Scan(&t.Session, &kind, &t.Target, &t.Container, &t.Started, &t.Ended, &t.Last, &t.Reason, &t.Commands, &t.Changes, &t.Denied)
		switch kind {
		case "node.shell":
			t.Kind = "node"
		case "pod.exec":
			t.Kind = "pod"
		default:
			t.Kind, t.Target = "kubectl", ""
		}
		return t, err
	})
}

// SessionLine 은 내 터미널 세션 안의 한 줄이다: 친 명령, kubectl 이 보낸 바꾸는 요청이나 막힌 요청.
type SessionLine struct {
	At        time.Time `json:"at"`
	Type      string    `json:"type"` // command, change, denied
	Text      string    `json:"text"`
	Approx    bool      `json:"approx,omitempty"`
	Cancelled bool      `json:"cancelled,omitempty"`
	Reason    string    `json:"reason,omitempty"`
}

// TerminalSessionLines 는 그 사람의 세션 하나에서 친 명령과 요청을 차례대로 준다 (최대 500줄). 남의 세션은 비어 있다.
func (s *Store) TerminalSessionLines(ctx context.Context, user, session string) ([]SessionLine, error) {
	rows, err := s.pool.Query(ctx, `
select ts, action, outcome, coalesce(reason, ''), detail from audit_log
where actor_id = $1 and `+sessionIndex+` and action in ('terminal.command', 'node.shell.command', 'pod.exec.command', 'terminal.api')
  and detail->>'session' = $2 and ts > now() - interval '30 days'
  and (action <> 'terminal.api' or outcome = 'denied' or detail->>'method' <> 'GET')
order by seq limit 500`, user, session)
	if err != nil {
		return nil, fmt.Errorf("터미널 세션 조회: %w", err)
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (l SessionLine, err error) {
		var action, outcome string
		var d map[string]any
		if err = r.Scan(&l.At, &action, &outcome, &l.Reason, &d); err != nil {
			return l, err
		}
		str := func(k string) string { v, _ := d[k].(string); return v }
		l.Approx, _ = d["approx"].(bool)
		l.Cancelled, _ = d["cancelled"].(bool)
		switch {
		case action != "terminal.api":
			l.Type, l.Text = "command", str("command")
		case outcome == "denied":
			l.Type, l.Text = "denied", str("method")+" "+str("path")
		default:
			l.Type, l.Text = "change", str("method")+" "+str("path")
		}
		return l, nil
	})
}
