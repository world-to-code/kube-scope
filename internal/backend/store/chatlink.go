package store

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// 대화 도구 계정 연결: Slack 같은 대화 도구의 사용자를 KubeScope 사용자에 잇는다. 이어진 사람이 대화 도구에서 물으면
// 챗봇이 그 사람의 권한으로 조회한다 (채널 질문과 같은 위임). 이름이나 메일로 저절로 잇지 않는다:
// 챗봇이 그 사람에게만 보낸 일회용 링크를 KubeScope 에 로그인한 본인이 열어 확인해야 이어진다.

// ChatCodeTTL 은 연결 링크가 유효한 시간이다.
const ChatCodeTTL = 10 * time.Minute

// chatID 는 대화 도구와 그 안의 팀·사용자 ID 의 모양이다 (Slack 의 T…, U… 같은 값).
var chatID = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)

// ChatAccount 는 대화 도구의 계정 하나다.
type ChatAccount struct {
	Provider string `json:"provider"`
	Team     string `json:"team"`
	User     string `json:"user"`
}

// Valid 는 세 값이 모두 있고 모양이 맞는지다.
func (c ChatAccount) Valid() bool {
	return chatID.MatchString(c.Provider) && chatID.MatchString(c.Team) && chatID.MatchString(c.User)
}

// actor 는 질문 토큰에 적는 값이다 ("<provider>/<team>/<user>"). 모양을 확인한 값이라 '/' 가 들어 있지 않다.
func (c ChatAccount) actor() string { return c.Provider + "/" + c.Team + "/" + c.User }

// Login 은 감사 기록에 남는 행위자다 (chatbot:slack/U123).
func (c ChatAccount) Login() string { return "chatbot:" + c.Provider + "/" + c.User }

func (c ChatAccount) detail() map[string]any {
	return map[string]any{"provider": c.Provider, "team": c.Team, "chatUser": c.User}
}

// chatLogin 은 토큰에 적힌 대화 도구 계정에서 감사 기록의 행위자를 만든다.
func chatLogin(actor string) string {
	parts := strings.SplitN(actor, "/", 3)
	if len(parts) != 3 {
		return "chatbot:" + actor
	}
	return ChatAccount{Provider: parts[0], Team: parts[1], User: parts[2]}.Login()
}

// ChatCode 는 연결 링크의 값이 가리키는 계정이다. 확인 화면에 보인다.
type ChatCode struct {
	ChatAccount
	ExpiresAt time.Time `json:"expiresAt"`
}

// ChatLink 는 KubeScope 사용자에 이어진 대화 도구 계정이다.
type ChatLink struct {
	ID string `json:"id"`
	ChatAccount
	CreatedAt time.Time `json:"createdAt"`
}

// CreateChatCode 는 연결 링크의 일회용 값을 만든다. 해시만 두고, 같은 계정의 전 값은 지운다 (계정마다 하나).
// 챗봇(채널에 묶이지 않은 받는 토큰)만 부른다. 링크는 그 사람에게만 보내야 한다.
func (s *Store) CreateChatCode(ctx context.Context, c ChatAccount, now time.Time) (string, time.Time, error) {
	if !c.Valid() {
		return "", time.Time{}, access.ErrInvalid
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", time.Time{}, fmt.Errorf("연결 링크 만들기: %w", err)
	}
	code := base64.RawURLEncoding.EncodeToString(raw)
	expires := now.Add(ChatCodeTTL)
	_, err := s.pool.Exec(ctx, `
insert into chat_link_code (hash, provider, team, chat_user, expires_at) values ($1, $2, $3, $4, $5)
on conflict (provider, team, chat_user) do update set hash = excluded.hash, expires_at = excluded.expires_at`,
		HashToken(code), c.Provider, c.Team, c.User, expires)
	if err != nil {
		return "", time.Time{}, fmt.Errorf("연결 링크 저장: %w", err)
	}
	return code, expires, nil
}

// ChatCodeInfo 는 연결 링크가 가리키는 계정이다. 값을 쓰지는 않는다. 없거나 만료면 access.ErrNotFound.
func (s *Store) ChatCodeInfo(ctx context.Context, code string, now time.Time) (ChatCode, error) {
	var out ChatCode
	if code == "" || len(code) > 128 {
		return out, access.ErrNotFound
	}
	err := s.pool.QueryRow(ctx, `
select provider, team, chat_user, expires_at from chat_link_code where hash = $1 and expires_at > $2`, HashToken(code), now).
		Scan(&out.Provider, &out.Team, &out.User, &out.ExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return ChatCode{}, access.ErrNotFound
	}
	if err != nil {
		return ChatCode{}, fmt.Errorf("연결 링크 조회: %w", err)
	}
	return out, nil
}

// ClaimChatLink 는 연결 링크의 계정을 who 에 잇고 값을 지운다. 그 계정이 다른 사용자에 이어져 있었으면 옮긴다
// (링크를 받은 사람이 지금 그 계정의 주인이다).
func (s *Store) ClaimChatLink(ctx context.Context, who Actor, code string, now time.Time) (ChatLink, error) {
	var out ChatLink
	// 감사 기록에 남길 계정은 미리 읽는다. 값을 쓰는 것은 아래 트랜잭션이고, 그사이 바뀌었으면 거기서 없음이 된다.
	c := change{action: "chat.link"}
	if info, err := s.ChatCodeInfo(ctx, code, now); err == nil {
		c.detail = info.detail()
		var before string
		err := s.pool.QueryRow(ctx, `select user_id::text from chat_link where provider = $1 and team = $2 and chat_user = $3`,
			info.Provider, info.Team, info.User).Scan(&before)
		if err == nil && before != who.ID {
			c.detail["previousUser"] = before
		}
	}
	_, err := s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		if code == "" || len(code) > 128 {
			return "", access.ErrNotFound
		}
		if !st.HasUser(who.ID) {
			return "", access.ErrDenied
		}
		err := tx.QueryRow(ctx, `delete from chat_link_code where hash = $1 and expires_at > $2 returning provider, team, chat_user`,
			HashToken(code), now).Scan(&out.Provider, &out.Team, &out.User)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", access.ErrNotFound
		}
		if err != nil {
			return "", fmt.Errorf("연결 링크 쓰기: %w", err)
		}
		err = tx.QueryRow(ctx, `
insert into chat_link (provider, team, chat_user, user_id) values ($1, $2, $3, $4)
on conflict (provider, team, chat_user) do update set user_id = excluded.user_id, created_at = now()
returning id::text, created_at`, out.Provider, out.Team, out.User, who.ID).Scan(&out.ID, &out.CreatedAt)
		if err != nil {
			return "", fmt.Errorf("연결 저장: %w", err)
		}
		return out.ID, nil
	})
	if err != nil {
		return ChatLink{}, err
	}
	return out, nil
}

// ChatLinks 는 who 에 이어진 대화 도구 계정이다.
func (s *Store) ChatLinks(ctx context.Context, who Actor) ([]ChatLink, error) {
	rows, err := s.pool.Query(ctx, `
select id::text, provider, team, chat_user, created_at from chat_link where user_id::text = $1 order by created_at desc`, who.ID)
	if err != nil {
		return nil, fmt.Errorf("연결 조회: %w", err)
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (ChatLink, error) {
		var l ChatLink
		return l, r.Scan(&l.ID, &l.Provider, &l.Team, &l.User, &l.CreatedAt)
	})
}

// RemoveChatLink 는 who 의 연결 하나를 끊는다. 남의 연결이면 없는 것으로 답한다.
func (s *Store) RemoveChatLink(ctx context.Context, who Actor, id string) error {
	_, err := s.changeAccess(ctx, who, change{action: "chat.unlink", target: id}, func(tx pgx.Tx, _ *access.State) (string, error) {
		tag, err := tx.Exec(ctx, `delete from chat_link where id::text = $1 and user_id::text = $2`, id, who.ID)
		if err != nil {
			return "", fmt.Errorf("연결 끊기: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return "", access.ErrNotFound
		}
		return id, nil
	})
	return err
}

// UnlinkChat 은 대화 도구에서 "연결 해제" 를 요청한 계정의 연결을 끊는다 (챗봇이 부른다). 끊은 것이 있었는지 돌려준다.
func (s *Store) UnlinkChat(ctx context.Context, hook string, c ChatAccount) (bool, error) {
	if !c.Valid() {
		return false, access.ErrInvalid
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("연결 끊기 시작: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	var id string
	var who Actor
	err = tx.QueryRow(ctx, `
delete from chat_link l using access_user u where u.id = l.user_id and l.provider = $1 and l.team = $2 and l.chat_user = $3
returning l.id::text, u.id::text, u.name`, c.Provider, c.Team, c.User).Scan(&id, &who.ID, &who.Name)
	removed := err == nil
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return false, fmt.Errorf("연결 끊기: %w", err)
	}
	who.Login = c.Login()
	ch := change{action: "chat.unlink", target: id, detail: c.detail()}
	outcome := "allowed"
	if !removed {
		who = Actor{ID: "hook:" + hook, Name: "chatbot", Login: c.Login()}
		ch.target, ch.reason, outcome = c.actor(), "not_found", "denied"
	}
	if err := audit(ctx, tx, who, ch, outcome); err != nil {
		return false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return false, fmt.Errorf("연결 끊기 저장: %w", err)
	}
	return removed, nil
}

// ChatUser 는 대화 도구 계정에 이어진 KubeScope 사용자다. 감사 기록의 행위자는 chatbot:<provider>/<user> 다.
// 이어져 있지 않거나 사용 중지된 사용자면 ErrNotFound.
func (s *Store) ChatUser(ctx context.Context, c ChatAccount) (Actor, error) {
	if !c.Valid() {
		return Actor{}, access.ErrInvalid
	}
	var a Actor
	err := s.pool.QueryRow(ctx, `
select u.id::text, u.name from chat_link l join access_user u on u.id = l.user_id
where l.provider = $1 and l.team = $2 and l.chat_user = $3 and not u.disabled`, c.Provider, c.Team, c.User).Scan(&a.ID, &a.Name)
	if errors.Is(err, pgx.ErrNoRows) {
		return Actor{}, ErrNotFound
	}
	if err != nil {
		return Actor{}, fmt.Errorf("연결 조회: %w", err)
	}
	a.Login = c.Login()
	return a, nil
}

// chatQuestionMax 는 감사 기록에 남기는 질문의 길이다.
const chatQuestionMax = 200

func chatDelegation(c ChatAccount, question string, issued bool) change {
	if r := []rune(question); len(r) > chatQuestionMax {
		question = string(r[:chatQuestionMax])
	}
	d := c.detail()
	d["question"], d["token"] = question, issued
	return change{action: "chat.delegate", target: c.actor(), detail: d}
}

// ChatToken 은 대화 도구에서 이어진 사람이 물은 질문 하나에 답하는 동안 챗봇이 쓸 토큰을 그 사람 이름으로 만들고,
// 만든 것을 감사 기록에 남긴다. 권한은 그 사람의 것 그대로이고, 토큰 목록에 보이지 않으며 QuestionTokenTTL 뒤에 만료된다.
func (s *Store) ChatToken(ctx context.Context, who Actor, c ChatAccount, question string, now time.Time) (string, error) {
	if !c.Valid() {
		return "", access.ErrInvalid
	}
	token, err := newToken()
	if err != nil {
		return "", err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", fmt.Errorf("질문 토큰 시작: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	tag, err := tx.Exec(ctx, `
insert into api_token (user_id, name, hash, created_by, expires_at, chat_actor)
select u.id, $2, $3, 'kubescope', $4, $5 from access_user u where u.id::text = $1 and not u.disabled`,
		who.ID, "챗봇 "+c.Provider+" 질문", HashToken(token), now.Add(QuestionTokenTTL), c.actor())
	if err != nil {
		return "", fmt.Errorf("질문 토큰 저장: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return "", ErrNotFound
	}
	if err := audit(ctx, tx, who, chatDelegation(c, question, true), "allowed"); err != nil {
		return "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", fmt.Errorf("질문 토큰 저장: %w", err)
	}
	return token, nil
}

// AuditChatDelegation 은 이어진 사람의 질문에 토큰 없이 빈 범위만 준 것을 남긴다 (범위를 정하지 못했을 때).
func (s *Store) AuditChatDelegation(ctx context.Context, who Actor, c ChatAccount, question string) error {
	return audit(ctx, s.pool, who, chatDelegation(c, question, false), "allowed")
}
