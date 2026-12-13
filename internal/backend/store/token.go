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

// TokenPrefix 는 API 토큰의 앞머리다. 로그나 저장소에 흘러간 토큰을 찾기 쉽게 한다.
const TokenPrefix = "kst_"

// TokenMaxTTL 은 토큰의 가장 긴 유효 기간이다. 만료 없는 토큰은 만들지 않는다.
const TokenMaxTTL = 366 * 24 * time.Hour

// APIToken 은 발급한 토큰의 정보다. 토큰 자체는 발급할 때만 돌려준다.
type APIToken struct {
	ID         string     `json:"id"`
	User       string     `json:"user"`
	Name       string     `json:"name"`
	CreatedAt  time.Time  `json:"createdAt"`
	CreatedBy  string     `json:"createdBy"`
	ExpiresAt  time.Time  `json:"expiresAt"`
	LastUsedAt *time.Time `json:"lastUsedAt,omitempty"`
}

// HashToken 은 저장하고 찾을 때 쓰는 토큰의 해시다.
func HashToken(token string) []byte {
	h := sha256.Sum256([]byte(token))
	return h[:]
}

func newToken() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("토큰 만들기: %w", err)
	}
	return TokenPrefix + base64.RawURLEncoding.EncodeToString(raw), nil
}

// CreateToken 은 user 의 API 토큰을 만든다. 본인이나 최고 관리자만 만든다:
// 토큰은 그 사용자의 권한을 그대로 쓰므로, 사용자 관리 권한만 있는 사람이 만들면 자기보다 큰 권한을 얻을 수 있다.
func (s *Store) CreateToken(ctx context.Context, who Actor, user, name string, ttl time.Duration) (string, APIToken, error) {
	name = strings.TrimSpace(name)
	var out APIToken
	token, err := newToken()
	if err != nil {
		return "", out, err
	}
	c := change{action: "token.create", detail: map[string]any{"user": user, "name": name, "days": int(ttl.Hours() / 24)}}
	_, err = s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		if name == "" || len([]rune(name)) > 64 || ttl <= 0 || ttl > TokenMaxTTL {
			return "", access.ErrInvalid
		}
		if !st.HasUser(user) {
			return "", access.ErrNotFound
		}
		if who.ID != user && !st.Root(who.ID) {
			return "", access.ErrDenied
		}
		err := tx.QueryRow(ctx, `
insert into api_token (user_id, name, hash, created_by, expires_at)
values ($1, $2, $3, $4, now() + $5::interval)
returning id::text, user_id::text, name, created_at, created_by, expires_at`,
			user, name, HashToken(token), who.ID, fmt.Sprintf("%d seconds", int64(ttl.Seconds()))).
			Scan(&out.ID, &out.User, &out.Name, &out.CreatedAt, &out.CreatedBy, &out.ExpiresAt)
		if err != nil {
			return "", fmt.Errorf("토큰 저장: %w", err)
		}
		return out.ID, nil
	})
	if err != nil {
		return "", APIToken{}, err
	}
	return token, out, nil
}

// Tokens 는 user 의 토큰 목록이다. 본인, 또는 그 사용자를 볼 수 있는 관리자가 본다.
func (s *Store) Tokens(ctx context.Context, who Actor, user string) ([]APIToken, error) {
	st, err := s.LoadAccess(ctx)
	if err != nil {
		return nil, err
	}
	if who.ID != user {
		if _, err := st.User(who.ID, user, access.UserView); err != nil {
			return nil, err
		}
	}
	rows, err := s.pool.Query(ctx, `
select id::text, user_id::text, name, created_at, created_by, expires_at, last_used_at
from api_token where user_id::text = $1 and question is null and chat_actor is null order by created_at desc`, user)
	if err != nil {
		return nil, fmt.Errorf("토큰 조회: %w", err)
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (APIToken, error) {
		var t APIToken
		return t, r.Scan(&t.ID, &t.User, &t.Name, &t.CreatedAt, &t.CreatedBy, &t.ExpiresAt, &t.LastUsedAt)
	})
}

// RevokeToken 은 토큰을 지운다. 본인, 또는 그 사용자를 중지할 수 있는 관리자가 한다 (권한을 줄이는 쪽이다).
func (s *Store) RevokeToken(ctx context.Context, who Actor, id string) error {
	_, err := s.changeAccess(ctx, who, change{action: "token.revoke", target: id}, func(tx pgx.Tx, st *access.State) (string, error) {
		var user, name string
		err := tx.QueryRow(ctx, `select user_id::text, name from api_token where id::text = $1`, id).Scan(&user, &name)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", access.ErrNotFound
		}
		if err != nil {
			return "", fmt.Errorf("토큰 조회: %w", err)
		}
		if who.ID != user {
			if err := st.RevokeSessions(who.ID, user); err != nil {
				return "", err
			}
		}
		if _, err := tx.Exec(ctx, `delete from api_token where id::text = $1`, id); err != nil {
			return "", fmt.Errorf("토큰 지우기: %w", err)
		}
		return id, nil
	})
	return err
}

// TokenActor 는 토큰의 주인이다. 없거나 만료됐거나 주인이 사용 중지됐으면 ErrNotFound.
// 마지막으로 쓴 때는 1분에 한 번까지만 고친다.
func (s *Store) TokenActor(ctx context.Context, token string, now time.Time) (Actor, error) {
	var a Actor
	if !strings.HasPrefix(token, TokenPrefix) {
		return a, ErrNotFound
	}
	var id string
	var question *int64
	var chat *string
	err := s.pool.QueryRow(ctx, `
select t.id::text, u.id::text, u.name, coalesce(p.login, ''), coalesce(t.namespace, ''), t.question, t.chat_actor
from api_token t join access_user u on u.id = t.user_id
left join access_password p on p.user_id = u.id
where t.hash = $1 and t.expires_at > $2 and not u.disabled`, HashToken(token), now).Scan(&id, &a.ID, &a.Name, &a.Login, &a.Namespace, &question, &chat)
	if errors.Is(err, pgx.ErrNoRows) {
		return Actor{}, ErrNotFound
	}
	if err != nil {
		return Actor{}, fmt.Errorf("토큰 확인: %w", err)
	}
	if _, err := s.pool.Exec(ctx, `
update api_token set last_used_at = $2
where id::text = $1 and (last_used_at is null or last_used_at < $2::timestamptz - interval '1 minute')`, id, now); err != nil {
		return Actor{}, fmt.Errorf("토큰 사용 시각: %w", err)
	}
	if question != nil { // 감사 기록에서 사람이 직접 부른 것과 구분한다
		a.Login = fmt.Sprintf("chatbot:question/%d", *question)
	}
	if chat != nil { // 대화 도구에서 연결된 사람이 물은 것 (chatbot:slack/U123)
		a.Login = chatLogin(*chat)
	}
	if a.Login == "" {
		a.Login = "token:" + id
	}
	return a, nil
}

// QuestionTokenTTL 은 챗봇 질문 토큰의 유효 기간이다. 답 하나를 만드는 데 충분하고, 새어 나가도 곧 쓸 수 없다.
const QuestionTokenTTL = 15 * time.Minute

// QuestionToken 은 질문 하나에 답하는 동안 챗봇이 쓸 토큰을 묻는 사람 이름으로 만든다. 권한은 묻는 사람의 것 그대로이고,
// namespace 가 있으면 그 안으로 더 줄인다 (질문방). 사람에게 보이거나 사람이 쓰는 토큰이 아니므로 토큰 목록에 없다.
func (s *Store) QuestionToken(ctx context.Context, user, namespace string, question int64, now time.Time) (string, error) {
	token, err := newToken()
	if err != nil {
		return "", err
	}
	var ns *string
	if namespace != "" {
		ns = &namespace
	}
	tag, err := s.pool.Exec(ctx, `
insert into api_token (user_id, name, hash, created_by, expires_at, namespace, question)
select u.id, $2, $3, 'kubescope', $4, $5, $6 from access_user u where u.id::text = $1 and not u.disabled`,
		user, fmt.Sprintf("챗봇 질문 #%d", question), HashToken(token), now.Add(QuestionTokenTTL), ns, question)
	if err != nil {
		return "", fmt.Errorf("질문 토큰 저장: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return "", ErrNotFound
	}
	return token, nil
}

// AuditTool 은 토큰으로 부른 MCP 도구를 남긴다. 인자의 이름과 값(리소스 이름, 네임스페이스 등)만이고, 돌려준 내용은 남기지 않는다.
func (s *Store) AuditTool(ctx context.Context, who Actor, tool string, args map[string]any, outcome string) error {
	return audit(ctx, s.pool, who, change{action: "mcp.tool", target: tool, detail: args}, outcome)
}
