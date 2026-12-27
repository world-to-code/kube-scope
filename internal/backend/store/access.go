package store

import (
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// accessLock 은 권한을 바꾸는 일의 순서를 세운다. 확인한 뒤 저장하기 전에 다른 변경이 끼어들지 못한다.
const accessLock = 0x6b756265 // "kube"

type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// LoadAccess 는 권한 판정에 필요한 전부를 한 시점의 값으로 읽는다.
func (s *Store) LoadAccess(ctx context.Context) (*access.State, error) {
	// 여러 표를 따로 읽으므로, 그 사이의 변경이 섞이지 않게 스냅숏 하나로 읽는다.
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, fmt.Errorf("권한 읽기 시작: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	return loadAccess(ctx, tx, s.roles)
}

func loadAccess(ctx context.Context, q querier, withRoles bool) (*access.State, error) {
	units, err := collect[access.Unit](ctx, q, `select id::text, coalesce(parent_id::text, ''), name from access_unit`,
		func(r pgx.CollectableRow, v *access.Unit) error { return r.Scan(&v.ID, &v.Parent, &v.Name) })
	if err != nil {
		return nil, err
	}
	users, err := collect[access.User](ctx, q, `select id::text, unit_id::text, name, root, disabled from access_user`,
		func(r pgx.CollectableRow, v *access.User) error {
			return r.Scan(&v.ID, &v.Unit, &v.Name, &v.Root, &v.Disabled)
		})
	if err != nil {
		return nil, err
	}
	groups, err := collect[access.Group](ctx, q, `select id::text, unit_id::text, name from access_group`,
		func(r pgx.CollectableRow, v *access.Group) error { return r.Scan(&v.ID, &v.Unit, &v.Name) })
	if err != nil {
		return nil, err
	}
	members, err := collect[access.Member](ctx, q, `select group_id::text, user_id::text from access_member`,
		func(r pgx.CollectableRow, v *access.Member) error { return r.Scan(&v.Group, &v.User) })
	if err != nil {
		return nil, err
	}
	assignment, channel := "''", "'', '', ''" // live 와 binder 는 할당 열을 읽지 않는다: 백엔드가 열을 만들기 전에 시작해도 된다
	if withRoles {
		assignment, channel = "coalesce(assignment_id::text, '')", "coalesce(channel_id::text, ''), alert_severity, alert_source"
	}
	grants, err := collect[access.Grant](ctx, q, `
select id::text, coalesce(user_id::text, ''), coalesce(group_id::text, ''), permission, coalesce(unit_id::text, ''),
  namespace, api_group, resource, name, owner, key, delegable, coalesce(parent_id::text, ''), expires_at,
  `+assignment+`, `+channel+` from access_grant`,
		func(r pgx.CollectableRow, v *access.Grant) error {
			var exp *time.Time
			if err := r.Scan(&v.ID, &v.User, &v.Group, &v.Permission, &v.Scope.Unit, &v.Scope.Namespace, &v.Scope.Group,
				&v.Scope.Resource, &v.Scope.Name, &v.Scope.Owner, &v.Scope.Key, &v.Delegable, &v.Parent, &exp, &v.Assignment,
				&v.Scope.Channel, &v.Scope.Severity, &v.Scope.Source); err != nil {
				return err
			}
			if exp != nil {
				v.Expires = *exp
			}
			return nil
		})
	if err != nil {
		return nil, err
	}
	st := access.NewState(time.Now(), units, users, groups, members, grants)
	if !withRoles {
		return st, nil
	}
	roles, assignments, err := loadRoles(ctx, q)
	if err != nil {
		return nil, err
	}
	type owned struct {
		id string
		access.ChannelRef
	}
	list, err := collect[owned](ctx, q, `select id::text, unit_id::text, name from channel where unit_id is not null`,
		func(r pgx.CollectableRow, v *owned) error { return r.Scan(&v.id, &v.Unit, &v.Name) })
	if err != nil {
		return nil, err
	}
	channels := make(map[string]access.ChannelRef, len(list))
	for _, c := range list {
		channels[c.id] = c.ChannelRef
	}
	return st.WithRoles(roles, assignments).WithChannels(channels), nil
}

func collect[T any](ctx context.Context, q querier, sql string, scan func(pgx.CollectableRow, *T) error) ([]T, error) {
	rows, err := q.Query(ctx, sql)
	if err != nil {
		return nil, fmt.Errorf("권한 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (v T, err error) { return v, scan(r, &v) })
	if err != nil {
		return nil, fmt.Errorf("권한 해석: %w", err)
	}
	return out, nil
}

// Actor 는 변경을 요청한 사람이다. Name 은 감사 기록에만 쓴다.
// Actor 는 감사 기록의 사람이다. ID 는 사용자 UUID(바뀌지 않음), Name 은 그때의 표시 이름(사용자가 바꿀 수 있음), Login 은 로그인 아이디.
type Actor struct {
	ID, Name, Login string
	// Namespace 가 있으면 이 네임스페이스 안만 본다 (질문방의 챗봇 질문 토큰).
	Namespace string
}

// localActor 는 자체 로그인 사용자의 Actor 다. 표시 이름을 찾지 못하면 아이디를 이름으로 쓴다.
func localActor(ctx context.Context, q querier, userID, login string) Actor {
	name := login
	rows, err := q.Query(ctx, `select name from access_user where id::text = $1`, userID)
	if err == nil {
		if rows.Next() {
			_ = rows.Scan(&name)
		}
		rows.Close()
	}
	return Actor{ID: userID, Name: name, Login: login}
}

type change struct {
	action, target string
	detail         map[string]any
	names          map[string]access.Named // 그때의 이름. 나중에 바뀌거나 지워져도 기록을 읽을 수 있다.
	reason         string                  // 거부한 이유
}

// Client 는 요청이 들어온 방법이다. 감사 기록에만 쓴다.
type Client struct {
	ID     string `json:"id,omitempty"` // 요청마다 다른 값
	IP     string `json:"ip,omitempty"` // 프록시가 알려 준 값
	Agent  string `json:"agent,omitempty"`
	Method string `json:"method,omitempty"`
	Path   string `json:"path,omitempty"`
}

type clientKey struct{}

// WithClient 는 이 요청에서 남기는 감사 기록에 요청한 방법을 적는다.
func WithClient(ctx context.Context, c Client) context.Context {
	return context.WithValue(ctx, clientKey{}, c)
}

// auditDetailMax 는 기록 하나에 남길 수 있는 내용의 크기다.
const auditDetailMax = 64 << 10

// refs 는 기록에 나오는 사용자, 그룹, 영역의 ID 다.
func (c change) refs() []string {
	ids := []string{c.target}
	for _, v := range c.detail {
		switch v := v.(type) {
		case string:
			ids = append(ids, v)
		case []grantDetail:
			for _, g := range v {
				ids = append(ids, g.Scope.Unit)
			}
		}
	}
	return ids
}

// grantDetail 은 감사 기록에 남기는 권한이다.
type grantDetail struct {
	Permission access.Permission `json:"permission"`
	Scope      access.Scope      `json:"scope"`
	Delegable  bool              `json:"delegable"`
	Expires    *time.Time        `json:"expires,omitempty"`
}

func detailOf(g access.Grant) grantDetail {
	d := grantDetail{Permission: g.Permission, Scope: g.Scope, Delegable: g.Delegable}
	if !g.Expires.IsZero() {
		at := g.Expires.UTC()
		d.Expires = &at
	}
	return d
}

// changeAccess 는 잠금, 확인과 변경(do), 감사 기록을 한 트랜잭션으로 한다. do 가 거부하면 거부를 기록한다.
// do 는 대상의 ID 를 돌려준다 (새로 만든 것이면 새 ID).
func (s *Store) changeAccess(ctx context.Context, who Actor, c change, do func(tx pgx.Tx, st *access.State) (string, error)) (string, error) {
	id, err := s.tryAccess(ctx, who, &c, do)
	switch { // 응답과 같은 순서로 고른다
	case errors.Is(err, access.ErrNotFound):
		c.reason = "not_found"
	case errors.Is(err, access.ErrDenied):
		c.reason = "forbidden"
	case errors.Is(err, access.ErrInvalid):
		c.reason = "invalid"
	case errors.Is(err, ErrTooMany):
		c.reason = "too_many"
	}
	if c.reason != "" {
		if aerr := audit(ctx, s.pool, who, c, "denied"); aerr != nil {
			return "", errors.Join(err, aerr)
		}
	}
	return id, err
}

func (s *Store) tryAccess(ctx context.Context, who Actor, c *change, do func(tx pgx.Tx, st *access.State) (string, error)) (string, error) {
	tx, err := s.pool.Begin(ctx) // READ COMMITTED: 잠금을 얻은 뒤의 조회는 앞선 변경을 모두 본다
	if err != nil {
		return "", fmt.Errorf("권한 변경 시작: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock($1)`, accessLock); err != nil {
		return "", fmt.Errorf("권한 변경 잠금: %w", err)
	}
	st, err := loadAccess(ctx, tx, s.roles)
	if err != nil {
		return "", err
	}
	c.names = st.Names(c.refs()...)
	id, err := do(tx, st)
	if err != nil {
		return "", err
	}
	if c.target == "" {
		c.target = id
	}
	c.names = st.Names(c.refs()...) // do 가 내용을 더했을 수 있다. 지운 것의 이름도 남도록 바꾸기 전의 값을 쓴다.
	if err := audit(ctx, tx, who, *c, "allowed"); err != nil {
		return "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", fmt.Errorf("권한 변경 저장: %w", err)
	}
	return id, nil
}

func audit(ctx context.Context, q querier, who Actor, c change, outcome string) error {
	client, _ := ctx.Value(clientKey{}).(Client)
	var docs [3]string
	for i, v := range []any{c.detail, c.names, client} {
		raw, err := json.Marshal(v)
		if err != nil {
			return fmt.Errorf("감사 기록 변환: %w", err)
		}
		docs[i] = string(raw)
		// 거부된 요청에는 무엇이든 들어올 수 있다. jsonb 가 받지 못하는 값 때문에 기록을 빠뜨리지 않는다.
		if docs[i] == "null" {
			docs[i] = "{}"
		} else if len(raw) > auditDetailMax || strings.Contains(docs[i], `\u0000`) {
			docs[i] = `{"omitted": true}`
		}
	}
	rows, err := q.Query(ctx, `
insert into audit_log (actor_id, actor, actor_login, action, target, outcome, detail, names, client, reason)
values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10)`,
		clean(who.ID), clean(who.Name), clean(who.Login), c.action, clean(c.target), outcome, docs[0], docs[1], docs[2], c.reason)
	if err == nil {
		rows.Close()
		err = rows.Err()
	}
	if err != nil {
		return fmt.Errorf("감사 기록 저장: %w", err)
	}
	return nil
}

// clean 은 PostgreSQL text 에 넣을 수 있게 다듬는다.
func clean(v string) string {
	v = strings.ReplaceAll(strings.ToValidUTF8(v, "?"), "\x00", "")
	if r := []rune(v); len(r) > 200 {
		v = string(r[:200])
	}
	return v
}

// displayName 은 화면에 보일 이름을 확인한다. 보이지 않는 문자로 다른 이름처럼 꾸미지 못하게 한다.
func displayName(v string) (string, error) {
	v = strings.TrimSpace(v)
	if v == "" || !utf8.ValidString(v) || utf8.RuneCountInString(v) > 100 ||
		strings.ContainsFunc(v, func(r rune) bool { return r != ' ' && !unicode.IsGraphic(r) }) {
		return "", access.ErrInvalid
	}
	return v, nil
}

// create 는 unit 안에 하나를 만든다. 영역을 볼 수 없으면 없는 영역과 똑같이 ErrNotFound 다.
func (s *Store) create(ctx context.Context, who Actor, action string, p access.Permission, unit, name, sql string) (string, error) {
	return s.changeAccess(ctx, who, change{action: action, detail: map[string]any{"unit": clean(unit), "name": clean(name)}},
		func(tx pgx.Tx, st *access.State) (string, error) {
			if err := st.CreateIn(who.ID, p, unit); err != nil {
				return "", err
			}
			name, err := displayName(name)
			if err != nil {
				return "", err
			}
			var id string
			if err := tx.QueryRow(ctx, sql, unit, name).Scan(&id); err != nil {
				return "", fmt.Errorf("%s: %w", action, err)
			}
			return id, nil
		})
}

// CreateUnit 은 parent 아래에 관리 영역을 만든다.
func (s *Store) CreateUnit(ctx context.Context, who Actor, parent, name string) (string, error) {
	return s.create(ctx, who, "unit.create", access.UnitCreate, parent, name, `insert into access_unit (parent_id, name) values ($1,$2) returning id::text`)
}

// CreateUser 는 사용자를 만든다. 만든 사용자는 아무 권한도 없다.
func (s *Store) CreateUser(ctx context.Context, who Actor, unit, name string) (string, error) {
	return s.create(ctx, who, "user.create", access.UserCreate, unit, name, `insert into access_user (unit_id, name) values ($1,$2) returning id::text`)
}

// CreateGroup 은 그룹을 만든다.
func (s *Store) CreateGroup(ctx context.Context, who Actor, unit, name string) (string, error) {
	return s.create(ctx, who, "group.create", access.GroupCreate, unit, name, `insert into access_group (unit_id, name) values ($1,$2) returning id::text`)
}

// alter 는 check 를 통과하면 sql 을 실행한다. 첫 인자는 대상 ID 다.
func (s *Store) alter(ctx context.Context, who Actor, c change, check func(*access.State) error, sql string, args ...any) error {
	_, err := s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		if err := check(st); err != nil {
			return "", err
		}
		if _, err := tx.Exec(ctx, sql, append([]any{c.target}, args...)...); err != nil {
			return "", fmt.Errorf("%s: %w", c.action, err)
		}
		return c.target, nil
	})
	return err
}

func (s *Store) rename(ctx context.Context, who Actor, action, id, name string, visible func(*access.State) error, sql string) error {
	fixed, nameErr := displayName(name)
	detail := map[string]any{"name": clean(name)}
	return s.alter(ctx, who, change{action: action, target: id, detail: detail}, func(st *access.State) error {
		detail["before"] = st.Names(id)[id].Name
		return errors.Join(visible(st), nameErr)
	}, sql, fixed)
}

// RenameUnit 은 영역의 이름을 바꾼다.
func (s *Store) RenameUnit(ctx context.Context, who Actor, id, name string) error {
	return s.rename(ctx, who, "unit.update", id, name, func(st *access.State) error {
		_, err := st.Unit(who.ID, id, access.UnitUpdate)
		return err
	}, `update access_unit set name = $2 where id = $1`)
}

// RenameUser 는 사용자의 이름을 바꾼다.
func (s *Store) RenameUser(ctx context.Context, who Actor, id, name string) error {
	return s.rename(ctx, who, "user.update", id, name, func(st *access.State) error {
		_, err := st.User(who.ID, id, access.UserUpdate)
		return err
	}, `update access_user set name = $2 where id = $1`)
}

// RenameGroup 은 그룹의 이름을 바꾼다.
func (s *Store) RenameGroup(ctx context.Context, who Actor, id, name string) error {
	return s.rename(ctx, who, "group.update", id, name, func(st *access.State) error {
		_, err := st.Group(who.ID, id, access.GroupUpdate)
		return err
	}, `update access_group set name = $2 where id = $1`)
}

// SetUserDisabled 는 사용자를 중지하거나 다시 켠다.
func (s *Store) SetUserDisabled(ctx context.Context, who Actor, id string, disabled bool) error {
	action := "user.enable"
	if disabled {
		action = "user.disable"
	}
	// 사용을 멈추면 세션도 바로 끝낸다. 요청마다 사용 중지를 확인하지만, 세션이 남아 있으면 '접속 중' 으로 보인다.
	_, err := s.changeAccess(ctx, who, change{action: action, target: id}, func(tx pgx.Tx, st *access.State) (string, error) {
		check := st.EnableUser
		if disabled {
			check = st.DisableUser
		}
		if err := check(who.ID, id); err != nil {
			return "", err
		}
		if _, err := tx.Exec(ctx, `update access_user set disabled = $2 where id = $1`, id, disabled); err != nil {
			return "", fmt.Errorf("%s: %w", action, err)
		}
		if disabled {
			return id, dropSessions(ctx, tx, id)
		}
		return id, nil
	})
	return err
}

// DeleteUnit 은 빈 영역을 지운다.
func (s *Store) DeleteUnit(ctx context.Context, who Actor, id string) error {
	return s.alter(ctx, who, change{action: "unit.delete", target: id},
		func(st *access.State) error { return st.DeleteUnit(who.ID, id) }, `delete from access_unit where id = $1`)
}

// DeleteUser 는 사용자와, 그 사용자의 권한에서 나온 권한을 모두 지운다.
func (s *Store) DeleteUser(ctx context.Context, who Actor, id string) error {
	return s.alter(ctx, who, change{action: "user.delete", target: id},
		func(st *access.State) error { return st.DeleteUser(who.ID, id) }, `delete from access_user where id = $1`)
}

// DeleteGroup 은 그룹과, 그 그룹의 권한에서 나온 권한을 모두 지운다.
func (s *Store) DeleteGroup(ctx context.Context, who Actor, id string) error {
	return s.alter(ctx, who, change{action: "group.delete", target: id},
		func(st *access.State) error { return st.DeleteGroup(who.ID, id) }, `delete from access_group where id = $1`)
}

// AddMember 는 사용자를 그룹에 넣는다. 이미 있으면 그대로 둔다.
func (s *Store) AddMember(ctx context.Context, who Actor, group, user string) error {
	return s.alter(ctx, who, change{action: "group.member.add", target: group, detail: map[string]any{"user": clean(user)}},
		func(st *access.State) error { return st.AddMember(who.ID, group, user) },
		`insert into access_member (group_id, user_id) values ($1,$2) on conflict do nothing`, user)
}

// RemoveMember 는 사용자를 그룹에서 뺀다.
func (s *Store) RemoveMember(ctx context.Context, who Actor, group, user string) error {
	return s.alter(ctx, who, change{action: "group.member.remove", target: group, detail: map[string]any{"user": clean(user)}},
		func(st *access.State) error { return st.RemoveMember(who.ID, group, user) },
		`delete from access_member where group_id = $1 and user_id = $2`, user)
}

// MoveMember 는 사용자를 from 에서 빼고 to 에 넣는다. 둘 다 되거나 둘 다 되지 않는다. 관리 영역은 바뀌지 않는다.
func (s *Store) MoveMember(ctx context.Context, who Actor, from, to, user string) error {
	c := change{action: "group.member.move", target: to, detail: map[string]any{"user": clean(user), "from": clean(from)}}
	_, err := s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		if err := st.MoveMember(who.ID, from, to, user); err != nil {
			return "", err
		}
		if _, err := tx.Exec(ctx, `delete from access_member where group_id = $1 and user_id = $2`, from, user); err != nil {
			return "", fmt.Errorf("그룹에서 빼기: %w", err)
		}
		if _, err := tx.Exec(ctx, `insert into access_member (group_id, user_id) values ($1,$2) on conflict do nothing`, to, user); err != nil {
			return "", fmt.Errorf("그룹에 넣기: %w", err)
		}
		return to, nil
	})
	return err
}

// CreateGrants 는 같은 사용자나 그룹에 권한을 준다. 모두 주거나 하나도 주지 않는다. 근거(parent)는 판정 코드가 정한다.
func (s *Store) CreateGrants(ctx context.Context, who Actor, grants []access.Grant) ([]string, error) {
	c := change{action: "grant.create"}
	if len(grants) > 0 {
		c.target = cmp.Or(grants[0].User, grants[0].Group)
		items := make([]grantDetail, 0, len(grants))
		for _, g := range grants {
			items = append(items, detailOf(g))
		}
		c.detail = map[string]any{"grants": items}
	}
	var ids []string
	_, err := s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		issued, err := st.IssueAll(who.ID, grants)
		if err != nil {
			return "", err
		}
		if raw, err := json.Marshal(c.detail); err != nil || len(raw) > auditDetailMax { // 기록을 남길 수 없으면 주지 않는다
			return "", errors.Join(access.ErrInvalid, err)
		}
		for _, g := range issued {
			id, err := insertGrant(ctx, tx, g)
			if err != nil {
				return "", err
			}
			ids = append(ids, id)
		}
		return c.target, nil
	})
	if err != nil {
		return nil, err
	}
	return ids, nil
}

// insertGrant 는 판정을 마친 권한 하나를 저장한다.
func insertGrant(ctx context.Context, tx pgx.Tx, g access.Grant) (string, error) {
	var id string
	err := tx.QueryRow(ctx, `
insert into access_grant (user_id, group_id, permission, unit_id, namespace, api_group, resource, name, owner, key, delegable, parent_id, expires_at, assignment_id,
  channel_id, alert_severity, alert_source)
values (nullif($1,'')::uuid, nullif($2,'')::uuid, $3, nullif($4,'')::uuid, $5,$6,$7,$8,$9,$10,$11, nullif($12,'')::uuid, $13, nullif($14,'')::uuid,
  nullif($15,'')::uuid, $16, $17) returning id::text`,
		g.User, g.Group, string(g.Permission), g.Scope.Unit, g.Scope.Namespace, g.Scope.Group, g.Scope.Resource, g.Scope.Name,
		g.Scope.Owner, g.Scope.Key, g.Delegable, g.Parent, nullTime(g.Expires), g.Assignment,
		g.Scope.Channel, g.Scope.Severity, g.Scope.Source).Scan(&id)
	if err != nil {
		return "", fmt.Errorf("권한 저장: %w", err)
	}
	return id, nil
}

// RevokeGrant 는 권한과, 거기서 나온 권한을 모두 지운다.
func (s *Store) RevokeGrant(ctx context.Context, who Actor, id string) error {
	detail := map[string]any{}
	return s.alter(ctx, who, change{action: "grant.revoke", target: id, detail: detail}, func(st *access.State) error {
		g, err := st.Grant(who.ID, id, access.GrantRevoke)
		if err != nil {
			return err
		}
		if g.Assignment != "" { // 역할로 받은 권한은 할당을 거둔다 (하나만 거두면 역할과 받은 권한이 어긋난다)
			return access.ErrInvalid
		}
		detail["recipient"], detail["grants"], detail["derived"] = cmp.Or(g.User, g.Group), []grantDetail{detailOf(g)}, st.Derived(id)
		return nil
	}, `delete from access_grant where id = $1`)
}

// ActorFor 는 로그인 계정에 연결된 사용자다. 없거나 사용 중지됐으면 ErrNotFound.
func (s *Store) ActorFor(ctx context.Context, issuer, subject string) (Actor, error) {
	var a Actor
	sql, args := `
select u.id::text, u.name, '' from access_identity i join access_user u on u.id = i.user_id
where i.issuer = $1 and i.subject = $2 and not u.disabled`, []any{issuer, subject}
	if issuer == LocalIssuer { // 자체 로그인의 subject 는 사용자 ID 다
		sql, args = `
select u.id::text, u.name, p.login from access_password p join access_user u on u.id = p.user_id
where u.id::text = $1 and not u.disabled`, []any{subject}
	}
	err := s.pool.QueryRow(ctx, sql, args...).Scan(&a.ID, &a.Name, &a.Login)
	if errors.Is(err, pgx.ErrNoRows) {
		return Actor{}, ErrNotFound
	}
	if err != nil {
		return Actor{}, fmt.Errorf("연결된 사용자 조회: %w", err)
	}
	return a, nil
}

// EnsureRoot 는 root 가 하나도 없을 때만 맨 위 영역과 첫 root 를 만들어 로그인 계정에 연결한다.
// root 가 있으면 아무 일도 하지 않는다: 설정을 바꿔서 새 root 를 만들 수 없다.
func (s *Store) EnsureRoot(ctx context.Context, issuer, subject string) (bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("첫 root 만들기 시작: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock($1)`, accessLock); err != nil {
		return false, fmt.Errorf("첫 root 만들기 잠금: %w", err)
	}
	var exists bool
	if err := tx.QueryRow(ctx, `select exists (select 1 from access_user where root)`).Scan(&exists); err != nil || exists {
		return false, err
	}
	id, err := createRoot(ctx, tx)
	if err != nil {
		return false, err
	}
	if _, err := tx.Exec(ctx, `insert into access_identity (issuer, subject, user_id) values ($1,$2,$3)`, issuer, subject, id); err != nil {
		return false, fmt.Errorf("첫 root 계정 연결: %w", err)
	}
	if err := audit(ctx, tx, Actor{ID: "system", Name: "system"}, change{action: "root.bootstrap", target: id}, "allowed"); err != nil {
		return false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return false, fmt.Errorf("첫 root 저장: %w", err)
	}
	return true, nil
}

// AuditEntry 는 감사 기록 한 줄이다.
type AuditEntry struct {
	Seq     int64     `json:"seq"`
	At      time.Time `json:"at"`
	ActorID string    `json:"actorId"`
	Actor   string    `json:"actor"`
	// 로그인 아이디. 이 열이 생기기 전 기록은 "".
	ActorLogin string `json:"actorLogin"`
	// 지금의 표시 이름. 사용자가 지워졌으면 "".
	ActorNow string          `json:"actorNow"`
	Action   string          `json:"action"`
	Target   string          `json:"target"`
	Outcome  string          `json:"outcome"`
	Detail   json.RawMessage `json:"detail"`
	Names    json.RawMessage `json:"names"`
	Client   json.RawMessage `json:"client"`
	Reason   string          `json:"reason"`
}

// AuditFilter 는 감사 기록을 고르는 조건이다. 빈 값은 조건이 아니다.
type AuditFilter struct {
	Before  int64
	Type    string // AuditTypes 의 이름
	Outcome string
	Query   string // 사람, 대상, 내용, 접속 정보
	Actor   string // 한 사람이 한 일만 (actor_id 가 같은 것)
	Session string // 한 터미널의 열고 닫음과 명령만
	Notable bool   // 거부된 것과 권한·노드 셸·지우기처럼 눈여겨볼 것만
	From    time.Time
	To      time.Time
	Limit   int
	AuditScope
}

// AuditScope 는 보는 사람에게 허용된 감사 기록이다. 빈 값은 전부다.
type AuditScope struct {
	People []string // nil 이 아니면 이 사용자들이 남긴 기록만, 권한을 바꾼 기록은 뺀다
	NoChat bool     // 챗봇 질문과 답을 뺀다
}

// args 는 auditScope 에 넣는 두 값이다: 사람과, 뺄 동작.
func (a AuditScope) args() (people, hidden []string) {
	hidden = []string{}
	if a.People != nil {
		hidden = append(hidden, AuditTypes["access"]...)
	}
	if a.NoChat {
		hidden = append(hidden, AuditTypes["chatbot"]...)
	}
	return a.People, hidden
}

// auditScope 는 AuditScope 의 SQL 조건이다. people, hidden 은 args 의 자리($n)다. 예전 로그인 기록의 "login:" 은 떼고 견준다.
func auditScope(people, hidden string) string {
	return ` and (` + people + `::text[] is null or case when actor_id like 'login:%' then substr(actor_id, 7) else actor_id end = any(` + people + `))
  and not action like any(` + hidden + `::text[]) `
}

// AuditTypes 는 작업의 종류마다 포함하는 action 이다 (LIKE).
var AuditTypes = map[string][]string{
	"login":  {"login", "login.%", "logout", "user.logout", "user.password.%", "user.link", "user.unlink", "user.invite", "root.%"},
	"grant":  {"grant.%", "role.%"},
	"member": {"group.member.%"},
	"user":   {"user.create", "user.update", "user.delete", "user.enable", "user.disable"},
	"group":  {"group.create", "group.update", "group.delete"},
	"unit":   {"unit.%"},
	"config": {"configmap.%"},
	"logs":   {"pod.logs.%", "node.logs.%"},
	"yaml":   {"resource.yaml.%"},
	"change": {"workload.%", "resource.delete", "resource.patch", "resource.create"},
	// 터미널: Pod 터미널, kubectl 터미널, 노드 셸을 열고 닫은 것과 친 명령, kubectl 이 보낸 요청.
	"terminal": {"pod.exec", "pod.exec.%", "terminal.%", "node.shell", "node.shell.%"},
	// 채널: 질문, 챗봇의 답, 버튼, 채널 관리. 토큰과 MCP 도구 호출.
	"chatbot": {"channel.ask", "chatbot.answer", "chat.delegate"},
	"button":  {"channel.act", "fix.act", "fix.invite", "fix.uninvite"},
	"channel": {"channel.create", "channel.update", "channel.delete", "channel.hook.%"},
	"token":   {"token.%", "chat.link", "chat.unlink"},
	"mcp":     {"mcp.tool"},
	"cluster": {"cluster.%", "cost.%"},
	"siem":    {"siem.%"},
}

func init() {
	// 감사 화면의 종류별 표가 쓰는 묶음
	join := func(keys ...string) []string {
		var out []string
		for _, k := range keys {
			out = append(out, AuditTypes[k]...)
		}
		return out
	}
	AuditTypes["access"] = join("grant", "member", "user", "group", "unit", "cluster", "siem")
	AuditTypes["session"] = join("login", "token")
	AuditTypes["resource"] = join("config", "logs", "yaml", "change", "terminal")
}

// Audit 은 조건에 맞는 기록을 최근 것부터 준다. 볼 수 있는지는 부르는 쪽이 확인한다.
func (s *Store) Audit(ctx context.Context, f AuditFilter) ([]AuditEntry, error) {
	var q query
	// 예전 로그인 기록은 actor_id 가 "login:<사용자 ID>" 다 (자체 로그인의 subject 가 사용자 ID).
	q.sql.WriteString(`select seq, ts, actor_id, actor, actor_login,
  coalesce((select u.name from access_user u where u.id::text = case when a.actor_id like 'login:%' then substr(a.actor_id, 7) else a.actor_id end), ''),
  action, target, outcome, detail, names, client, reason from audit_log a where true`)
	people, hidden := f.args()
	q.args = append(q.args, people, hidden)
	q.sql.WriteString(auditScope("$1", "$2"))
	if f.Before > 0 {
		q.and("seq < ", f.Before)
	}
	if f.Type != "" {
		q.and("action like any(", AuditTypes[f.Type], ")")
	}
	if f.Outcome != "" {
		q.and("outcome = ", f.Outcome)
	}
	if f.Query != "" {
		q.and("concat_ws(' ', actor, actor_login, actor_id, target, action, names::text, detail::text, client::text) ilike ", "%"+escapeLike(f.Query)+"%")
	}
	if f.Actor != "" {
		q.and("actor_id in (", f.Actor, ", 'login:' || ", f.Actor, ")")
	}
	if f.Session != "" {
		q.and("(action like 'pod.exec%' or action like 'terminal.%' or action like 'node.shell%') and detail->>'session' = ", f.Session)
	}
	if f.Notable {
		q.and("(outcome = 'denied' or action like any(", notableActions, "))")
	}
	if !f.From.IsZero() {
		q.and("ts >= ", f.From)
	}
	if !f.To.IsZero() {
		q.and("ts <= ", f.To)
	}
	q.sql.WriteString(" order by seq desc limit ")
	q.arg(f.Limit)
	rows, err := s.pool.Query(ctx, q.sql.String(), q.args...)
	if err != nil {
		return nil, fmt.Errorf("감사 기록 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (v AuditEntry, err error) {
		return v, r.Scan(&v.Seq, &v.At, &v.ActorID, &v.Actor, &v.ActorLogin, &v.ActorNow, &v.Action, &v.Target, &v.Outcome, &v.Detail, &v.Names, &v.Client, &v.Reason)
	})
	if err != nil {
		return nil, fmt.Errorf("감사 기록 해석: %w", err)
	}
	return out, nil
}

// createRoot 는 맨 위 영역(없으면)과 최고 관리자를 만든다.
func createRoot(ctx context.Context, tx pgx.Tx) (string, error) {
	var id string
	err := tx.QueryRow(ctx, `
with made as (insert into access_unit (name) select '전체' where not exists (select 1 from access_unit where parent_id is null) returning id),
     top as (select id from made union all select id from access_unit where parent_id is null)
insert into access_user (unit_id, name, root) select id, '최고 관리자', true from top returning id::text`).Scan(&id)
	if err != nil {
		return "", fmt.Errorf("첫 root 만들기: %w", err)
	}
	return id, nil
}

const inviteTTL = 24 * time.Hour

func inviteHash(token string) []byte {
	h := sha256.Sum256([]byte(token))
	return h[:]
}

// linkedSQL 은 지금 로그인 방식의 로그인 수단이 있는 사용자를 준다.
func linkedSQL(local bool) string {
	if local {
		return `select user_id::text from access_password`
	}
	return `select user_id::text from access_identity`
}

// InviteUser 는 지금 로그인 방식(local 이면 자체 로그인)의 로그인 수단이 없는 사용자의 초대 값을 만든다.
// 값은 여기서 한 번만 나오고 DB 에는 해시만 남는다.
func (s *Store) InviteUser(ctx context.Context, who Actor, id string, local bool) (string, time.Time, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", time.Time{}, fmt.Errorf("초대 값 만들기: %w", err)
	}
	token, expires := base64.RawURLEncoding.EncodeToString(raw), time.Now().Add(inviteTTL)
	_, err := s.changeAccess(ctx, who, change{action: "user.invite", target: id}, func(tx pgx.Tx, st *access.State) (string, error) {
		if err := st.InviteUser(who.ID, id); err != nil {
			return "", err
		}
		var linked bool
		if err := tx.QueryRow(ctx, `select $1 in (`+linkedSQL(local)+`)`, id).Scan(&linked); err != nil {
			return "", fmt.Errorf("연결 확인: %w", err)
		}
		if linked { // 먼저 연결을 끊어야 한다
			return "", access.ErrDenied
		}
		return id, putInvite(ctx, tx, id, token, who.ID, expires)
	})
	if err != nil {
		return "", time.Time{}, err
	}
	return token, expires, nil
}

func putInvite(ctx context.Context, tx pgx.Tx, user, token, by string, expires time.Time) error {
	_, err := tx.Exec(ctx, `
insert into access_invite (user_id, token_hash, created_by, expires_at) values ($1,$2,$3,$4)
on conflict (user_id) do update set token_hash = excluded.token_hash, created_by = excluded.created_by, expires_at = excluded.expires_at`,
		user, inviteHash(token), by, expires)
	if err != nil {
		return fmt.Errorf("초대 저장: %w", err)
	}
	return nil
}

// useInvite 는 초대를 쓰고 초대받은 사용자를 준다. 만든 사람이 지금도 초대할 수 있어야 한다.
// 뒤의 일이 실패하면 트랜잭션이 되돌려져 초대도 남는다.
func useInvite(ctx context.Context, tx pgx.Tx, st *access.State, token string) (string, error) {
	var user, inviter string
	err := tx.QueryRow(ctx, `delete from access_invite where token_hash = $1 and expires_at > now() returning user_id::text, created_by::text`,
		inviteHash(token)).Scan(&user, &inviter)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", access.ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("초대 쓰기: %w", err)
	}
	if st.InviteUser(inviter, user) != nil {
		return "", access.ErrNotFound
	}
	return user, nil
}

// AcceptInvite 는 로그인 계정을 초대받은 사용자에 연결한다. 초대는 한 번만 쓸 수 있다.
// 틀린 값, 끝난 초대, 더는 유효하지 않은 초대, 이미 연결된 계정을 구별하지 않는다.
func (s *Store) AcceptInvite(ctx context.Context, issuer, subject, username, token string) error {
	who := Actor{ID: "login:" + subject, Name: username, Login: username}
	_, err := s.changeAccess(ctx, who, change{action: "user.link"}, func(tx pgx.Tx, st *access.State) (string, error) {
		user, err := useInvite(ctx, tx, st, token)
		if err != nil {
			return "", err
		}
		tag, err := tx.Exec(ctx, `insert into access_identity (issuer, subject, user_id) values ($1,$2,$3) on conflict do nothing`, issuer, subject, user)
		if err != nil {
			return "", fmt.Errorf("계정 연결: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return "", access.ErrNotFound
		}
		return user, nil
	})
	return err
}

// UnlinkUser 는 모든 로그인 수단(OIDC 연결, 비밀번호)과 세션, 남은 초대를 없앤다.
func (s *Store) UnlinkUser(ctx context.Context, who Actor, id string) error {
	_, err := s.changeAccess(ctx, who, change{action: "user.unlink", target: id}, func(tx pgx.Tx, st *access.State) (string, error) {
		if err := st.UnlinkUser(who.ID, id); err != nil {
			return "", err
		}
		return id, dropIdentity(ctx, tx, id)
	})
	return err
}

// Linked 는 지금 로그인 방식으로 로그인할 수 있는 사용자다.
func (s *Store) Linked(ctx context.Context, local bool) (map[string]bool, error) {
	ids, err := collect[string](ctx, s.pool, linkedSQL(local),
		func(r pgx.CollectableRow, v *string) error { return r.Scan(v) })
	if err != nil {
		return nil, err
	}
	out := make(map[string]bool, len(ids))
	for _, id := range ids {
		out[id] = true
	}
	return out, nil
}

// Activity 는 사용자의 살아 있는 세션 수와 마지막 요청 때다. 지금 로그인 방식의 세션만 센다.
type Activity struct {
	Sessions int
	SeenAt   time.Time
}

// Activity 는 세션이 있는 사용자마다의 활동이다.
func (s *Store) Activity(ctx context.Context, local bool) (map[string]Activity, error) {
	sql := `
select i.user_id::text, count(*), max(coalesce(s.seen_at, s.created_at))
  from auth_session s join access_identity i on i.issuer = s.issuer and i.subject = s.subject
 where s.expires_at > now() and s.issuer <> '` + LocalIssuer + `'
 group by i.user_id`
	if local {
		sql = `
select u.id::text, count(*), max(coalesce(s.seen_at, s.created_at))
  from auth_session s join access_user u on u.id::text = s.subject
 where s.expires_at > now() and s.issuer = '` + LocalIssuer + `'
 group by u.id`
	}
	rows, err := s.pool.Query(ctx, sql)
	if err != nil {
		return nil, fmt.Errorf("세션 활동: %w", err)
	}
	defer rows.Close()
	out := map[string]Activity{}
	for rows.Next() {
		var id string
		var a Activity
		if err := rows.Scan(&id, &a.Sessions, &a.SeenAt); err != nil {
			return nil, err
		}
		out[id] = a
	}
	return out, rows.Err()
}

// RevokeSessions 는 사용자의 세션을 모두 끝낸다 (강제 로그아웃). 로그인 수단은 그대로라 다시 로그인할 수 있다.
func (s *Store) RevokeSessions(ctx context.Context, who Actor, id string) error {
	_, err := s.changeAccess(ctx, who, change{action: "user.logout", target: id}, func(tx pgx.Tx, st *access.State) (string, error) {
		if err := st.RevokeSessions(who.ID, id); err != nil {
			return "", err
		}
		return id, dropSessions(ctx, tx, id)
	})
	return err
}

func dropSessions(ctx context.Context, tx pgx.Tx, user string) error {
	for _, sql := range []string{
		`delete from auth_session s using access_identity i where i.user_id = $1 and s.issuer = i.issuer and s.subject = i.subject`,
		`delete from auth_session where issuer = '` + LocalIssuer + `' and subject = $1::uuid::text`,
	} {
		if _, err := tx.Exec(ctx, sql, user); err != nil {
			return fmt.Errorf("세션 끝내기: %w", err)
		}
	}
	return nil
}

// AuditYAMLRead 는 리소스의 YAML 을 보려 한 것을 남긴다. 내용은 남기지 않는다. reason 이 있으면 거부한 것이다.
func (s *Store) AuditYAMLRead(ctx context.Context, who Actor, kind, namespace, name, uid, reason string) error {
	outcome := "allowed"
	if reason != "" {
		outcome = "denied"
	}
	return audit(ctx, s.pool, who, change{action: "resource.yaml.view", target: namespace + "/" + name,
		detail: map[string]any{"kind": kind, "namespace": namespace, "name": name, "uid": uid}, reason: reason}, outcome)
}

// AuditLogRead 는 컨테이너 하나의 로그를 보려 한 것을 남긴다. 내용은 남기지 않는다. reason 이 있으면 거부한 것이다.
func (s *Store) AuditLogRead(ctx context.Context, who Actor, namespace, name, uid, container string, previous, follow bool, reason string) error {
	outcome := "allowed"
	if reason != "" {
		outcome = "denied"
	}
	return audit(ctx, s.pool, who, change{action: "pod.logs.view", target: namespace + "/" + name,
		detail: map[string]any{"namespace": namespace, "name": name, "uid": uid, "container": container, "previous": previous, "follow": follow}, reason: reason}, outcome)
}

// AuditNodeLogs 는 노드 로그(kubelet, 런타임)를 보려 한 것을 남긴다. 로그 내용은 남기지 않는다. reason 이 있으면 거부한 것이다.
func (s *Store) AuditNodeLogs(ctx context.Context, who Actor, node, service, reason string) error {
	outcome := "allowed"
	if reason != "" {
		outcome = "denied"
	}
	return audit(ctx, s.pool, who, change{action: "node.logs.view", target: node, detail: map[string]any{"name": node, "service": service}, reason: reason}, outcome)
}

// AuditConfigRead 는 ConfigMap 키 하나의 값을 보려 한 것을 남긴다. 값은 남기지 않는다. reason 이 있으면 거부한 것이다.
func (s *Store) AuditConfigRead(ctx context.Context, who Actor, namespace, name, key, reason string) error {
	outcome := "allowed"
	if reason != "" {
		outcome = "denied"
	}
	return audit(ctx, s.pool, who, change{action: "configmap.value.view", target: namespace + "/" + name,
		detail: map[string]any{"namespace": namespace, "name": name, "key": key}, reason: reason}, outcome)
}

// AuditSecret 은 Secret 을 보려 한 것을 남긴다. 값은 남기지 않는다. action 은 secret.list, secret.keys.view, secret.value.view 다.
func (s *Store) AuditSecret(ctx context.Context, who Actor, action, namespace, name, key, reason string) error {
	outcome := "allowed"
	if reason != "" {
		outcome = "denied"
	}
	target := namespace
	if name != "" {
		target += "/" + name
	}
	detail := map[string]any{"namespace": namespace}
	if name != "" {
		detail["name"] = name
	}
	if key != "" {
		detail["key"] = key
	}
	return audit(ctx, s.pool, who, change{action: action, target: target, detail: detail, reason: reason}, outcome)
}

// AuditCommand 는 터미널에서 Enter 로 보낸 한 줄을 남긴다. 감사 기록을 볼 수 있는 관리자만 본다.
// approx 는 탭, 방향키 등으로 실제 실행한 명령과 다를 수 있다는 뜻이고, cancelled 는 Ctrl-C 로 버린 줄이다.
func (s *Store) AuditCommand(ctx context.Context, who Actor, namespace, name, uid, container, session, line string, approx, cancelled bool) error {
	detail := map[string]any{"kind": "Pod", "namespace": namespace, "name": name, "uid": uid, "container": container, "session": session, "command": line}
	if approx {
		detail["approx"] = true
	}
	if cancelled {
		detail["cancelled"] = true
	}
	return audit(ctx, s.pool, who, change{action: "pod.exec.command", target: namespace + "/" + name, detail: detail}, "allowed")
}

// TerminalCommand 는 KubeScope 터미널에서 친 명령 한 줄이다 (감사 기록 pod.exec.command).
type TerminalCommand struct {
	At        time.Time
	User      string
	Container string
	Session   string
	Command   string
}

// TerminalCommands 는 파드 uid 에서 [from, to] 에 KubeScope 터미널로 친 명령을 오래된 것부터 limit 줄까지 준다.
// 네트워크·런타임 보안 도구가 없어도 쿠버네티스 API 로 들어온 사람의 행동은 이 기록으로 남는다.
func (s *Store) TerminalCommands(ctx context.Context, uid string, from, to time.Time, limit int) ([]TerminalCommand, error) {
	rows, err := s.pool.Query(ctx, `
select ts, coalesce(nullif(actor_login, ''), actor), coalesce(detail->>'container', ''), coalesce(detail->>'session', ''), coalesce(detail->>'command', '')
from audit_log where action = 'pod.exec.command' and detail->>'uid' = $1 and ts >= $2 and ts <= $3
order by seq limit $4`, uid, from, to, limit)
	if err != nil {
		return nil, fmt.Errorf("터미널 명령 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (c TerminalCommand, err error) {
		return c, r.Scan(&c.At, &c.User, &c.Container, &c.Session, &c.Command)
	})
	if err != nil {
		return nil, fmt.Errorf("터미널 명령 해석: %w", err)
	}
	return out, nil
}

// ChangeActor 는 KubeScope 에서 리소스를 바꾼 사람 한 번이다 (장애 근거의 "누가").
type ChangeActor struct {
	At     time.Time `json:"at"`
	Actor  string    `json:"actor"`
	Login  string    `json:"login,omitempty"`
	Action string    `json:"action"` // resource.patch, resource.delete, workload.restart, workload.scale, configmap.value.edit
	Target string    `json:"target"` // 네임스페이스/이름
	UID    string    `json:"uid,omitempty"`
	Key    string    `json:"key,omitempty"` // ConfigMap 값 수정의 키
}

// ChangeActors 는 구간 안에 KubeScope 에서 끝까지 해낸 변경 중, uids 의 리소스나 configMaps("네임스페이스/이름")의 값을 바꾼 것이다.
// 미리 보기와 거부된 것은 뺀다.
func (s *Store) ChangeActors(ctx context.Context, uids, configMaps []string, from, to time.Time) ([]ChangeActor, error) {
	if len(uids) == 0 && len(configMaps) == 0 {
		return nil, nil
	}
	rows, err := s.pool.Query(ctx, `
select ts, actor, actor_login, action, target, coalesce(detail->>'uid', ''), coalesce(detail->>'key', '')
from audit_log
where ts >= $3 and ts <= $4 and outcome = 'allowed' and detail->>'phase' = 'done' and coalesce(detail->>'preview', '') <> 'true'
  and ((action in ('resource.patch', 'resource.delete', 'workload.restart', 'workload.scale') and detail->>'uid' = any($1))
    or (action = 'configmap.value.edit' and target = any($2)))
order by ts limit 50`, uids, configMaps, from, to)
	if err != nil {
		return nil, fmt.Errorf("변경한 사람 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (c ChangeActor, err error) {
		return c, r.Scan(&c.At, &c.Actor, &c.Login, &c.Action, &c.Target, &c.UID, &c.Key)
	})
	if err != nil {
		return nil, fmt.Errorf("변경한 사람 해석: %w", err)
	}
	return out, nil
}

// TerminalFlag 는 터미널 세션 판단이 이상 단계로 올라간 것이다 (internal/backend/judge).
type TerminalFlag struct {
	Namespace, Name, UID, Container, Session string
	Level                                    string  // anomalous | critical
	Score                                    float64 // 0~1
	Command                                  string  // 단계를 올린 줄
	Reasons                                  []string
}

// AuditTerminalFlag 는 터미널 세션이 평소와 다르거나 위험하다고 판단한 것을 남긴다. 알림은 이 기록을 센 지표로 나간다 (TerminalFlagged).
func (s *Store) AuditTerminalFlag(ctx context.Context, who Actor, f TerminalFlag) error {
	detail := map[string]any{"kind": "Pod", "namespace": f.Namespace, "name": f.Name, "uid": f.UID, "container": f.Container, "session": f.Session,
		"level": f.Level, "score": f.Score, "command": f.Command, "reasons": f.Reasons}
	return audit(ctx, s.pool, who, change{action: "pod.exec.flagged", target: f.Namespace + "/" + f.Name, detail: detail, reason: strings.Join(f.Reasons, ", ")}, "allowed")
}

// FlagCount 는 최근 터미널 판단을 (네임스페이스, Pod, 사용자, 단계) 별로 센 것이다.
type FlagCount struct {
	Namespace, Pod, User, Level string
	Count                       int
}

// TerminalFlagged 는 since 뒤의 터미널 판단을 센다.
func (s *Store) TerminalFlagged(ctx context.Context, since time.Time) ([]FlagCount, error) {
	rows, err := s.pool.Query(ctx, `
select detail->>'namespace', detail->>'name', coalesce(nullif(actor_login, ''), actor), detail->>'level', count(*)
from audit_log where action = 'pod.exec.flagged' and ts >= $1
group by 1, 2, 3, 4`, since)
	if err != nil {
		return nil, fmt.Errorf("터미널 판단 세기: %w", err)
	}
	defer rows.Close()
	out := []FlagCount{}
	for rows.Next() {
		var c FlagCount
		var ns, pod, level *string
		if err := rows.Scan(&ns, &pod, &c.User, &level, &c.Count); err != nil {
			return nil, err
		}
		c.Namespace, c.Pod, c.Level = deref(ns), deref(pod), deref(level)
		out = append(out, c)
	}
	return out, rows.Err()
}

func deref(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// WorkloadChange 의 단계. 실행하면 시도(started)를 먼저 남기고 결과를 하나 더 남긴다.
const (
	ChangeDenied  = "denied"
	ChangeStarted = "started"
	ChangeDone    = "done"
	ChangeFailed  = "failed"
	ChangeUnknown = "unknown" // API 서버의 답을 받지 못해 바뀌었는지 모른다
)

// WorkloadChange 는 워크로드를 바꾸거나 리소스를 만들거나 고치거나 지우려 한 것이다.
type WorkloadChange struct {
	Action, Kind, Namespace, Name, UID string
	Container                          string // exec 만
	Session                            string // exec 만: 이 터미널의 명령 기록과 잇는다
	From, To                           *int64 // 복제본 수
	Preview                            bool
	Phase, Reason                      string
}

// AuditChange 는 워크로드를 바꾸려 한 것과 그 결과를 남긴다.
func (s *Store) AuditChange(ctx context.Context, who Actor, c WorkloadChange) error {
	outcome := "allowed"
	if c.Phase == ChangeDenied {
		outcome = "denied"
	}
	detail := map[string]any{"kind": c.Kind, "namespace": c.Namespace, "name": c.Name, "uid": c.UID, "phase": c.Phase}
	if c.To != nil {
		detail["to"] = *c.To
		if c.From != nil {
			detail["from"] = *c.From
		}
	}
	if c.Container != "" {
		detail["container"] = c.Container
	}
	if c.Session != "" {
		detail["session"] = c.Session
	}
	if c.Preview {
		detail["preview"] = true
	}
	target := c.Namespace + "/" + c.Name
	if c.Namespace == "" { // 노드처럼 네임스페이스가 없는 것
		target = c.Name
	}
	return audit(ctx, s.pool, who, change{action: changeAction(c.Action), target: target, detail: detail, reason: c.Reason}, outcome)
}

func changeAction(action string) string {
	switch action {
	case "delete":
		return string(access.ResourceDelete)
	case "create":
		return string(access.ResourceCreate)
	case "edit":
		return string(access.ResourcePatch)
	case "exec":
		return string(access.PodExec)
	case "cordon", "uncordon", "drain":
		return "node." + action
	case "evict":
		return "pod.evict"
	}
	return "workload." + action
}

// AuditConfigEdit 는 ConfigMap 키 하나의 값을 바꾸려 한 것과 그 결과를 남긴다. 값은 남기지 않는다.
func (s *Store) AuditConfigEdit(ctx context.Context, who Actor, namespace, name, key string, preview bool, phase, reason string) error {
	outcome := "allowed"
	if phase == ChangeDenied {
		outcome = "denied"
	}
	detail := map[string]any{"namespace": namespace, "name": name, "key": key, "phase": phase}
	if preview {
		detail["preview"] = true
	}
	return audit(ctx, s.pool, who, change{action: "configmap.value.edit", target: namespace + "/" + name, detail: detail, reason: reason}, outcome)
}

// AuditLogin 은 로그인, 로그아웃, 거부한 로그인을 기록한다. 아직 등록되지 않은 계정일 수 있어 subject 로 남긴다.
func (s *Store) AuditLogin(ctx context.Context, v Session, action string, allowed bool) error {
	outcome := "denied"
	if allowed {
		outcome = "allowed"
	}
	// 연결된 사용자가 있으면 그 사용자로 남긴다: 같은 사람의 로그인과 작업이 같은 ID 로 이어진다.
	who := Actor{ID: "login:" + v.Subject, Name: v.Username, Login: v.Username}
	if v.Issuer == LocalIssuer {
		who = localActor(ctx, s.pool, v.Subject, v.Username)
	} else if a, err := s.ActorFor(ctx, v.Issuer, v.Subject); err == nil {
		who = Actor{ID: a.ID, Name: a.Name, Login: v.Username}
	}
	return audit(ctx, s.pool, who, change{action: action}, outcome)
}

// AuditFixReview 는 수정안 PR 에 사람이 자기 GitHub 계정으로 쓴 것(줄 댓글, 답글, 리뷰, 해결)을 남긴다. 글 내용은 남기지 않는다.
// reason 이 있으면 GitHub 가 받지 않은 것이다.
func (s *Store) AuditFixReview(ctx context.Context, who Actor, fix string, detail map[string]any, reason string) error {
	outcome := "allowed"
	if reason != "" {
		outcome = "denied"
	}
	return audit(ctx, s.pool, who, change{action: "fix.review", target: fix, detail: detail, reason: reason}, outcome)
}
