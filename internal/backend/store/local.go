package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// LocalIssuer 는 자체 로그인 세션의 발급자다. OIDC 발급자는 URL 이라 겹치지 않는다.
const LocalIssuer = "local"

// ErrLoginTaken 은 이미 쓰는 아이디다. 쓸 수 있는 초대를 가진 사람에게만 알려 준다.
var ErrLoginTaken = errors.New("이미 쓰는 아이디")

// LocalAccount 는 자체 로그인 계정이다.
type LocalAccount struct{ User, Login, Hash string }

// LocalAccount 는 사용 중지되지 않은 계정을 아이디로 찾는다.
func (s *Store) LocalAccount(ctx context.Context, login string) (LocalAccount, error) {
	return s.localAccount(ctx, "p.login = $1", login)
}

// LocalAccountOf 는 사용 중지되지 않은 계정을 사용자 ID 로 찾는다.
func (s *Store) LocalAccountOf(ctx context.Context, user string) (LocalAccount, error) {
	return s.localAccount(ctx, "u.id::text = $1", user)
}

func (s *Store) localAccount(ctx context.Context, where, v string) (LocalAccount, error) {
	var a LocalAccount
	err := s.pool.QueryRow(ctx, `
select u.id::text, p.login, p.hash from access_password p join access_user u on u.id = p.user_id
where not u.disabled and `+where, v).Scan(&a.User, &a.Login, &a.Hash)
	if errors.Is(err, pgx.ErrNoRows) {
		return a, ErrNotFound
	}
	if err != nil {
		return a, fmt.Errorf("로그인 계정 조회: %w", err)
	}
	return a, nil
}

// attemptKey: 없는 아이디도 세므로 입력값을 그대로 저장하지 않는다.
func attemptKey(login string) []byte {
	h := sha256.Sum256([]byte(login))
	return h[:]
}

// ReserveLogin 은 시도를 센다. 다섯 번째부터 30초, 1분, 2분 … 최대 15분 동안 막는다. 한 시간 동안 시도가 없으면 처음부터 센다.
// 확인과 세는 일이 한 문장이라 동시에 보내도 더 시도할 수 없다.
func (s *Store) ReserveLogin(ctx context.Context, login string) (bool, error) {
	if _, err := s.pool.Exec(ctx, `delete from auth_attempt where last_at < now() - interval '1 hour'`); err != nil {
		return false, fmt.Errorf("지난 로그인 시도 정리: %w", err)
	}
	tag, err := s.pool.Exec(ctx, `
insert into auth_attempt as t (key) values ($1)
on conflict (key) do update set failures = t.failures + 1, last_at = now(),
  blocked_until = case when t.failures + 1 >= 5
    then now() + least(interval '15 minutes', interval '30 seconds' * power(2, least(t.failures - 4, 10))) else now() end
where t.blocked_until <= now()`, attemptKey(login))
	if err != nil {
		return false, fmt.Errorf("로그인 시도 기록: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

// StartLocalSession 은 확인한 비밀번호가 그대로일 때만 세션을 만든다. 로그인 기록도 같은 트랜잭션에 남긴다.
// 행을 잠그므로, 동시에 비밀번호를 바꾸면 이 세션을 만들지 못하거나 바꾼 쪽이 이 세션을 지운다.
func (s *Store) StartLocalSession(ctx context.Context, idHash []byte, v Session, passwordHash string) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		var login string
		err := tx.QueryRow(ctx, `
select p.login from access_password p join access_user u on u.id = p.user_id
where u.id::text = $1 and p.hash = $2 and not u.disabled for share`, v.Subject, passwordHash).Scan(&login)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("로그인 계정 확인: %w", err)
		}
		var failed int
		err = tx.QueryRow(ctx, `delete from auth_attempt where key = $1 returning failures - 1`, attemptKey(login)).Scan(&failed)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("로그인 시도 정리: %w", err)
		}
		c := change{action: "login"}
		if failed > 0 {
			c.detail = map[string]int{"failedBefore": failed}
		}
		if err := audit(ctx, tx, Actor{ID: "login:" + v.Subject, Name: v.Username}, c, "allowed"); err != nil {
			return err
		}
		return createSession(ctx, tx, idHash, v)
	})
}

func (s *Store) inTx(ctx context.Context, f func(pgx.Tx) error) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("트랜잭션 시작: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if err := f(tx); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("트랜잭션 저장: %w", err)
	}
	return nil
}

// InviteUsable 은 아직 끝나지 않은 초대인지 본다. 만든 사람의 권한은 SetupLocal 이 확인한다.
func (s *Store) InviteUsable(ctx context.Context, token string) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `select exists (select 1 from access_invite where token_hash = $1 and expires_at > now())`, inviteHash(token)).Scan(&ok)
	if err != nil {
		return false, fmt.Errorf("초대 확인: %w", err)
	}
	return ok, nil
}

// SetupLocal 은 초대받은 사용자의 아이디와 비밀번호를 정한다. 초대를 만든 사람의 권한을 다시 확인한다.
func (s *Store) SetupLocal(ctx context.Context, token, login, passwordHash string) (LocalAccount, error) {
	user, err := s.changeAccess(ctx, Actor{ID: "invite", Name: login}, change{action: "user.password.setup"},
		func(tx pgx.Tx, st *access.State) (string, error) {
			user, err := useInvite(ctx, tx, st, token)
			if err != nil {
				return "", err
			}
			tag, err := tx.Exec(ctx, `insert into access_password (user_id, login, hash) values ($1,$2,$3) on conflict do nothing`, user, login, passwordHash)
			if err != nil {
				return "", fmt.Errorf("비밀번호 저장: %w", err)
			}
			if tag.RowsAffected() == 0 {
				var has bool
				if err := tx.QueryRow(ctx, `select exists (select 1 from access_password where user_id = $1)`, user).Scan(&has); err != nil {
					return "", fmt.Errorf("비밀번호 확인: %w", err)
				}
				if has {
					return "", access.ErrNotFound
				}
				return "", ErrLoginTaken // 초대는 그대로 남아 다른 아이디로 다시 쓸 수 있다
			}
			// 연결을 끊기 전의 세션이 새 비밀번호로 되살아나지 않게 한다.
			return user, clearLogin(ctx, tx, user, login)
		})
	if errors.Is(err, access.ErrNotFound) {
		return LocalAccount{}, ErrNotFound
	}
	if err != nil {
		return LocalAccount{}, err
	}
	return LocalAccount{User: user, Login: login, Hash: passwordHash}, nil
}

// clearLogin 은 사용자의 자체 로그인 세션과 막힌 시도를 없앤다.
func clearLogin(ctx context.Context, tx pgx.Tx, user, login string) error {
	if _, err := tx.Exec(ctx, `delete from auth_session where issuer = $1 and subject = $2`, LocalIssuer, user); err != nil {
		return fmt.Errorf("세션 끝내기: %w", err)
	}
	if _, err := tx.Exec(ctx, `delete from auth_attempt where key = $1`, attemptKey(login)); err != nil {
		return fmt.Errorf("로그인 시도 정리: %w", err)
	}
	return nil
}

// ChangePassword 는 a.Hash 를 확인한 뒤로 비밀번호가 바뀌지 않았을 때만 바꾸고, 모든 세션을 끝낸다.
func (s *Store) ChangePassword(ctx context.Context, a LocalAccount, newHash string) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `update access_password set hash = $3, updated_at = now() where user_id = $1 and hash = $2`, a.User, a.Hash, newHash)
		if err != nil {
			return fmt.Errorf("비밀번호 변경: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		if err := clearLogin(ctx, tx, a.User, a.Login); err != nil {
			return err
		}
		return audit(ctx, tx, Actor{ID: a.User, Name: a.Login}, change{action: "user.password.change", target: a.User}, "allowed")
	})
}

// RootUser 는 복구할 최고 관리자 후보다.
type RootUser struct{ ID, Name string }

// ErrManyRoots 는 최고 관리자가 여럿이라 하나를 골라야 한다는 뜻이다.
type ErrManyRoots []RootUser

func (e ErrManyRoots) Error() string {
	var b strings.Builder
	b.WriteString("최고 관리자가 여럿이다. 하나의 ID 를 뒤에 적는다:")
	for _, v := range e {
		b.WriteString("\n  " + v.ID + "  " + v.Name)
	}
	return b.String()
}

// RootLink 는 최고 관리자의 초대를 만든다. 없으면 첫 최고 관리자를 만든다. 처음 설치할 때와 비밀번호를 잃었을 때
// 클러스터 안에서 명령으로만 쓴다. 그 사람의 기존 로그인 수단과 세션은 모두 없앤다.
func (s *Store) RootLink(ctx context.Context, id string) (string, time.Time, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", time.Time{}, fmt.Errorf("초대 값 만들기: %w", err)
	}
	token, expires := base64.RawURLEncoding.EncodeToString(raw), time.Now().Add(rootLinkTTL)
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock($1)`, accessLock); err != nil {
			return fmt.Errorf("잠금: %w", err)
		}
		roots, err := collect[RootUser](ctx, tx, `select id::text, name from access_user where root and not disabled order by created_at, id`,
			func(r pgx.CollectableRow, v *RootUser) error { return r.Scan(&v.ID, &v.Name) })
		if err != nil {
			return err
		}
		target := ""
		for _, v := range roots {
			if v.ID == id || id == "" && len(roots) == 1 {
				target = v.ID
			}
		}
		switch {
		case target != "":
		case id != "":
			return fmt.Errorf("최고 관리자가 아니다: %q", id)
		case len(roots) > 1:
			return ErrManyRoots(roots)
		default:
			if target, err = createRoot(ctx, tx); err != nil {
				return err
			}
		}
		if err := dropIdentity(ctx, tx, target); err != nil {
			return err
		}
		if err := putInvite(ctx, tx, target, token, target, expires); err != nil {
			return err
		}
		return audit(ctx, tx, Actor{ID: "system", Name: "system"}, change{action: "root.link", target: target}, "allowed")
	})
	if err != nil {
		return "", time.Time{}, err
	}
	return token, expires, nil
}

// rootLinkTTL: 명령을 실행한 사람이 바로 쓰므로 짧게 둔다.
const rootLinkTTL = time.Hour

// dropIdentity 는 사용자의 모든 로그인 수단(OIDC 연결, 비밀번호), 세션, 초대를 없앤다.
func dropIdentity(ctx context.Context, tx pgx.Tx, user string) error {
	for _, sql := range []string{
		`delete from auth_session s using access_identity i where i.user_id = $1 and s.issuer = i.issuer and s.subject = i.subject`,
		`delete from access_password where user_id = $1`,
		`delete from auth_session where issuer = '` + LocalIssuer + `' and subject = $1::uuid::text`,
		`delete from access_identity where user_id = $1`,
		`delete from access_invite where user_id = $1`,
	} {
		if _, err := tx.Exec(ctx, sql, user); err != nil {
			return fmt.Errorf("로그인 수단 없애기: %w", err)
		}
	}
	return nil
}
