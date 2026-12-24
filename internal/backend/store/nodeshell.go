package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// ErrUsed 는 이미 노드 셸을 연 승인이다. 승인 하나로 한 번만 연다.
var ErrUsed = errors.New("이미 쓴 승인")

// NodeShell 은 긴급 노드 셸 하나다.
type NodeShell struct {
	ID, User, Node, Pod, PodUID string
	Expires                     time.Time
}

// OpenNodeShell 은 노드 셸을 연다고 적는다. grant 는 승인으로 생긴 권한이고(최고 관리자는 비운다), 같은 grant 로 다시 열면 ErrUsed 다.
func (s *Store) OpenNodeShell(ctx context.Context, user, node, grant string, expires time.Time) (string, error) {
	var id string
	err := s.pool.QueryRow(ctx, `insert into node_shell (user_id, node, grant_id, expires_at) values ($1, $2, nullif($3,'')::uuid, $4) returning id::text`,
		user, node, grant, expires).Scan(&id)
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		return "", ErrUsed
	}
	if err != nil {
		return "", fmt.Errorf("노드 셸 기록: %w", err)
	}
	return id, nil
}

// SetNodeShellPod 은 띄운 Pod 를 적는다.
func (s *Store) SetNodeShellPod(ctx context.Context, id, pod, uid string) error {
	_, err := s.pool.Exec(ctx, `update node_shell set pod = $2, pod_uid = $3 where id = $1 and closed_at is null`, id, pod, uid)
	return err
}

// CloseNodeShell 은 노드 셸을 닫았다고 적는다. 이미 닫혔으면 그대로 둔다.
func (s *Store) CloseNodeShell(ctx context.Context, id string) error {
	_, err := s.pool.Exec(ctx, `update node_shell set closed_at = now() where id = $1 and closed_at is null`, id)
	return err
}

// OpenNodeShellByPod 은 그 Pod 의 열려 있고 만료되지 않은 노드 셸이다. 없으면 ErrNotFound 다.
func (s *Store) OpenNodeShellByPod(ctx context.Context, pod string) (NodeShell, error) {
	var n NodeShell
	err := s.pool.QueryRow(ctx, `select id::text, user_id::text, node, pod, pod_uid, expires_at from node_shell
where pod = $1 and pod <> '' and closed_at is null and expires_at > now()`, pod).Scan(&n.ID, &n.User, &n.Node, &n.Pod, &n.PodUID, &n.Expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return NodeShell{}, ErrNotFound
	}
	return n, err
}

// AuditNodeShell 은 노드 셸을 열고 닫은 것을 남긴다. phase 는 started, done, failed, denied 다.
func (s *Store) AuditNodeShell(ctx context.Context, who Actor, node, session, pod, phase, reason string) error {
	outcome := "allowed"
	if phase == ChangeDenied {
		outcome = "denied"
	}
	detail := map[string]any{"kind": "Node", "name": node, "phase": phase}
	if session != "" {
		detail["session"] = session
	}
	if pod != "" {
		detail["pod"] = pod
	}
	if phase == ChangeStarted {
		// 열게 한 승인: 이 노드에 대해 승인되어 아직 기한 안인 요청 (최고 관리자는 요청 없이 열어 없다)
		var request, approver string
		err := s.pool.QueryRow(ctx, `select r.id::text, coalesce(u.name, '') from access_request r left join access_user u on u.id = r.decided_by
where r.user_id::text = $1 and r.permission = $2 and r.status = $3 and r.name = $4 and r.decided_at + make_interval(mins => r.minutes) > now()
order by r.decided_at desc limit 1`, who.ID, string(access.NodeShell), RequestApproved, node).Scan(&request, &approver)
		switch {
		case err == nil:
			detail["request"], detail["approvedBy"] = request, approver
		case !errors.Is(err, pgx.ErrNoRows):
			return fmt.Errorf("노드 셸 승인 조회: %w", err)
		}
	}
	return audit(ctx, s.pool, who, change{action: "node.shell", target: node, detail: detail, reason: reason}, outcome)
}

// AuditNodeCommand 는 노드 셸에서 친 명령 한 줄이다. 기록하지 못하면 그 명령은 보내지 않는다.
func (s *Store) AuditNodeCommand(ctx context.Context, who Actor, node, session, line string, approx, cancelled bool) error {
	detail := map[string]any{"kind": "Node", "name": node, "session": session, "command": line}
	if approx {
		detail["approx"] = true
	}
	if cancelled {
		detail["cancelled"] = true
	}
	return audit(ctx, s.pool, who, change{action: "node.shell.command", target: node, detail: detail}, "allowed")
}
