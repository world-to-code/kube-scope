package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// 권한 요청의 한계.
const (
	RequestTTL      = 24 * time.Hour // 이때까지 결정하지 않으면 만료
	requestPending  = 20             // 한 사람이 동시에 기다릴 수 있는 요청
	requestReason   = 500            // 이유의 글자 수
	requestKeep     = 30 * 24 * time.Hour
	requestMinMins  = 5
	requestMaxMins  = 24 * 60
	requestListMax  = 500
	RequestExpired  = "expired" // 저장하지 않고 읽을 때 정한다
	RequestPending  = "pending"
	RequestApproved = "approved"
	RequestRejected = "rejected"
	RequestCanceled = "cancelled"
)

// Request 는 권한 요청 하나다.
type Request struct {
	ID         string            `json:"id"`
	User       string            `json:"user"`
	UserName   string            `json:"userName"`
	Permission access.Permission `json:"permission"`
	Scope      access.Scope      `json:"scope"`
	Minutes    int               `json:"minutes"`
	Reason     string            `json:"reason"`
	Status     string            `json:"status"`
	CreatedAt  time.Time         `json:"createdAt"`
	DecidedBy  string            `json:"decidedBy,omitempty"`
	DecidedAt  *time.Time        `json:"decidedAt,omitempty"`
	Note       string            `json:"note,omitempty"`
	Grant      string            `json:"grant,omitempty"`
	// CanDecide 는 묻는 사람이 승인하거나 거절할 수 있는지다.
	CanDecide bool `json:"canDecide"`
}

// RequestInput 은 요청할 때 받는 것이다.
type RequestInput struct {
	Permission access.Permission
	Scope      access.Scope
	Minutes    int
	Reason     string
}

func (r Request) grant(now time.Time) access.Grant {
	return access.Grant{User: r.User, Permission: r.Permission, Scope: r.Scope, Expires: now.Add(time.Duration(r.Minutes) * time.Minute)}
}

func requestDetail(r Request, now time.Time) map[string]any {
	return map[string]any{"request": r.ID, "recipient": r.User, "minutes": r.Minutes, "reason": r.Reason, "grants": []grantDetail{detailOf(r.grant(now))}}
}

func cleanText(s string, max int) (string, bool) {
	s = strings.TrimSpace(s)
	return s, utf8.ValidString(s) && utf8.RuneCountInString(s) <= max && !strings.ContainsRune(s, 0)
}

// CreateRequest 는 자기에게 줄 권한을 요청한다. 최고 관리자는 요청할 것이 없다.
func (s *Store) CreateRequest(ctx context.Context, who Actor, in RequestInput) (string, error) {
	reason, ok := cleanText(in.Reason, requestReason)
	r := Request{User: who.ID, Permission: in.Permission, Scope: in.Scope, Minutes: in.Minutes, Reason: reason}
	c := change{action: "grant.request.create", target: who.ID, detail: requestDetail(r, time.Now())}
	return s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		info, known := access.Catalog[in.Permission]
		sc := in.Scope
		if !ok || reason == "" || !known || info.Management || info.Role != "" || !info.Ready || st.Root(who.ID) ||
			in.Minutes < requestMinMins || in.Minutes > requestMaxMins || (info.MaxMinutes > 0 && in.Minutes > info.MaxMinutes) ||
			sc.Unit != "" || (sc.Namespace == "" && !nodeScope(sc)) || st.Validate(in.Permission, sc) != nil {
			return "", access.ErrInvalid
		}
		var pending int
		if err := tx.QueryRow(ctx, `select count(*) from access_request where user_id = $1 and status = 'pending' and created_at > now() - $2::interval`,
			who.ID, RequestTTL.String()).Scan(&pending); err != nil {
			return "", fmt.Errorf("기다리는 요청 세기: %w", err)
		}
		if pending >= requestPending {
			return "", access.ErrInvalid
		}
		var id string
		err := tx.QueryRow(ctx, `
insert into access_request (user_id, permission, namespace, api_group, resource, name, owner, key, minutes, reason)
values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id::text`,
			who.ID, string(in.Permission), sc.Namespace, sc.Group, sc.Resource, sc.Name, sc.Owner, sc.Key, in.Minutes, reason).Scan(&id)
		if err != nil {
			return "", fmt.Errorf("요청 저장: %w", err)
		}
		c.detail["request"] = id
		return id, nil // 감사 기록의 대상은 미리 정한 요청한 사람이다
	})
}

const requestColumns = `r.id::text, r.user_id::text, u.name, r.permission, r.namespace, r.api_group, r.resource, r.name, r.owner, r.key,
r.minutes, r.reason, r.status, r.created_at, coalesce(r.decided_by::text, ''), r.decided_at, r.note, coalesce(r.grant_id::text, '')`

func scanRequest(row pgx.CollectableRow) (Request, error) {
	var r Request
	err := row.Scan(&r.ID, &r.User, &r.UserName, &r.Permission, &r.Scope.Namespace, &r.Scope.Group, &r.Scope.Resource, &r.Scope.Name, &r.Scope.Owner, &r.Scope.Key,
		&r.Minutes, &r.Reason, &r.Status, &r.CreatedAt, &r.DecidedBy, &r.DecidedAt, &r.Note, &r.Grant)
	return r, err
}

// nodeScope 는 네임스페이스가 없는 노드 범위다. 노드 권한은 네임스페이스를 비워 둔다.
func nodeScope(sc access.Scope) bool { return sc.Group == "" && sc.Resource == "nodes" }

// decidable 은 actor 가 이 요청을 승인할 수 있는지다: 다른 사람의 요청이고, 그 사람이 보이고, 그 권한을 줄 수 있다.
func decidable(st *access.State, actor string, r Request, now time.Time) bool {
	if r.User == actor {
		return false
	}
	if _, err := st.User(actor, r.User, access.UserView); err != nil {
		return false
	}
	_, err := st.IssueRequested(actor, r.grant(now))
	return err == nil
}

// Requests 는 내가 한 요청과, 내가 결정할 수 있거나 결정한 요청이다. 최근 30일의 것만.
func (s *Store) Requests(ctx context.Context, who Actor) ([]Request, error) {
	st, err := s.LoadAccess(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, `select `+requestColumns+` from access_request r join access_user u on u.id = r.user_id
where r.created_at > now() - $1::interval order by r.created_at desc limit $2`, requestKeep.String(), requestListMax)
	if err != nil {
		return nil, fmt.Errorf("요청 조회: %w", err)
	}
	all, err := pgx.CollectRows(rows, scanRequest)
	if err != nil {
		return nil, fmt.Errorf("요청 해석: %w", err)
	}
	now := time.Now()
	out := []Request{}
	for _, r := range all {
		if r.Status == RequestPending && now.Sub(r.CreatedAt) > RequestTTL {
			r.Status = RequestExpired
		}
		can := decidable(st, who.ID, r, now)
		r.CanDecide = can && r.Status == RequestPending
		if r.User == who.ID || can || r.DecidedBy == who.ID && r.DecidedBy != "" {
			out = append(out, r)
		}
	}
	return out, nil
}

// DecideRequest 는 요청을 승인하거나 거절한다. 승인하면 요청한 시간만큼의 권한이 생긴다 (근거는 승인한 사람의 권한).
func (s *Store) DecideRequest(ctx context.Context, who Actor, id string, approve bool, note string) error {
	note, ok := cleanText(note, requestReason)
	action := "grant.request.reject"
	if approve {
		action = "grant.request.approve"
	}
	c := change{action: action, target: id, detail: map[string]any{"request": id}}
	_, err := s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		if !ok {
			return "", access.ErrInvalid
		}
		r, err := lockRequest(ctx, tx, id)
		if err != nil {
			return "", err
		}
		now := time.Now()
		if r.User == who.ID {
			return "", access.ErrDenied // 자기 요청은 결정하지 못한다
		}
		if _, err := st.User(who.ID, r.User, access.UserView); err != nil {
			return "", access.ErrNotFound
		}
		g, err := st.IssueRequested(who.ID, r.grant(now))
		if err != nil {
			return "", access.ErrDenied
		}
		for k, v := range requestDetail(r, now) {
			c.detail[k] = v
		}
		if note != "" {
			c.detail["note"] = note
		}
		if r.Status != RequestPending || now.Sub(r.CreatedAt) > RequestTTL {
			return "", access.ErrInvalid // 이미 결정했거나 만료됐다
		}
		status, grant := RequestRejected, ""
		if approve {
			status = RequestApproved
			if grant, err = insertGrant(ctx, tx, g); err != nil {
				return "", err
			}
			c.detail["grant"] = grant
		}
		if _, err := tx.Exec(ctx, `update access_request set status = $2, decided_by = $3, decided_at = now(), note = $4, grant_id = nullif($5,'')::uuid where id = $1`,
			id, status, who.ID, note, grant); err != nil {
			return "", fmt.Errorf("요청 결정: %w", err)
		}
		return r.User, nil
	})
	return err
}

// CancelRequest 는 요청한 사람이 기다리는 요청을 거둔다.
func (s *Store) CancelRequest(ctx context.Context, who Actor, id string) error {
	c := change{action: "grant.request.cancel", target: id, detail: map[string]any{"request": id}}
	_, err := s.changeAccess(ctx, who, c, func(tx pgx.Tx, _ *access.State) (string, error) {
		r, err := lockRequest(ctx, tx, id)
		if err != nil || r.User != who.ID {
			return "", access.ErrNotFound
		}
		if r.Status != RequestPending {
			return "", access.ErrInvalid
		}
		if _, err := tx.Exec(ctx, `update access_request set status = 'cancelled', decided_at = now() where id = $1`, id); err != nil {
			return "", fmt.Errorf("요청 거두기: %w", err)
		}
		return who.ID, nil
	})
	return err
}

// uuidLike 는 DB 가 uuid 로 읽을 수 있는 모양인지다. 아니면 조회하지 않고 없다고 한다.
func uuidLike(id string) bool {
	if len(id) != 36 {
		return false
	}
	for i, c := range id {
		switch {
		case i == 8 || i == 13 || i == 18 || i == 23:
			if c != '-' {
				return false
			}
		case !('0' <= c && c <= '9' || 'a' <= c && c <= 'f' || 'A' <= c && c <= 'F'):
			return false
		}
	}
	return true
}

func lockRequest(ctx context.Context, tx pgx.Tx, id string) (Request, error) {
	if !uuidLike(id) {
		return Request{}, access.ErrNotFound
	}
	rows, err := tx.Query(ctx, `select `+requestColumns+` from access_request r join access_user u on u.id = r.user_id where r.id = $1 for update of r`, id)
	if err != nil {
		return Request{}, fmt.Errorf("요청 읽기: %w", err)
	}
	r, err := pgx.CollectExactlyOneRow(rows, scanRequest)
	if errors.Is(err, pgx.ErrNoRows) {
		return Request{}, access.ErrNotFound
	}
	if err != nil {
		return Request{}, fmt.Errorf("요청 읽기: %w", err)
	}
	return r, nil
}

// PendingRequests 는 결정을 기다리는 요청 수다 (만료되지 않은 것만). 알림용 메트릭에 쓴다. 누가 무엇을 요청했는지는 내보내지 않는다.
func (s *Store) PendingRequests(ctx context.Context) (int, error) {
	var n int
	err := s.pool.QueryRow(ctx, `select count(*) from access_request where status = 'pending' and created_at > now() - $1::interval`, RequestTTL.String()).Scan(&n)
	if err != nil {
		return 0, fmt.Errorf("기다리는 요청 세기: %w", err)
	}
	return n, nil
}
