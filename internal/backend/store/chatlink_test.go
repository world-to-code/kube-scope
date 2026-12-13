package store

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// 대화 도구 계정 연결 (12-13): 일회용 링크로 본인이 잇고, 이어진 계정의 질문에는 그 사람 이름의 짧은 토큰을 준다.
func TestChatLinks(t *testing.T) {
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
	devID, err := s.CreateUser(ctx, boss, unit, "dev")
	must(err)
	dev := Actor{ID: devID, Name: "dev"}
	otherID, err := s.CreateUser(ctx, boss, unit, "other")
	must(err)
	other := Actor{ID: otherID, Name: "other"}

	slack := ChatAccount{Provider: "slack", Team: "T123", User: "U456"}
	now := time.Now()

	// 잘못된 모양
	for _, bad := range []ChatAccount{{}, {Provider: "slack", Team: "T1"}, {Provider: "sl ack", Team: "T", User: "U"}, {Provider: "slack", Team: "T", User: strings.Repeat("u", 65)}, {Provider: "slack", Team: "T/1", User: "U"}} {
		if _, _, err := s.CreateChatCode(ctx, bad, now); !errors.Is(err, access.ErrInvalid) {
			t.Errorf("잘못된 계정 %+v: %v", bad, err)
		}
	}

	// 이어지지 않은 계정은 사용자가 없다
	if _, err := s.ChatUser(ctx, slack); !errors.Is(err, ErrNotFound) {
		t.Fatalf("이어지기 전: %v", err)
	}

	// 링크는 계정마다 하나: 새로 만들면 전의 것은 쓸 수 없다. 값은 해시만 둔다.
	first, _, err := s.CreateChatCode(ctx, slack, now)
	must(err)
	code, expires, err := s.CreateChatCode(ctx, slack, now)
	must(err)
	if len(code) < 43 || first == code || !expires.Equal(now.Add(ChatCodeTTL)) {
		t.Fatalf("링크 값: %q %v", code, expires)
	}
	if _, err := s.ChatCodeInfo(ctx, first, now); !errors.Is(err, access.ErrNotFound) {
		t.Fatalf("전의 링크: %v", err)
	}
	var rows int
	must(s.pool.QueryRow(ctx, `select count(*) from chat_link_code`).Scan(&rows))
	if rows != 1 {
		t.Fatalf("링크 수: %d", rows)
	}
	info, err := s.ChatCodeInfo(ctx, code, now)
	must(err)
	if info.ChatAccount != slack {
		t.Fatalf("링크 내용: %+v", info)
	}
	// 보기만으로는 쓰지 않는다. 만료된 값은 없다.
	if _, err := s.ChatCodeInfo(ctx, code, now.Add(ChatCodeTTL+time.Second)); !errors.Is(err, access.ErrNotFound) {
		t.Fatalf("만료된 링크: %v", err)
	}
	if _, err := s.ClaimChatLink(ctx, dev, code, now.Add(ChatCodeTTL+time.Second)); !errors.Is(err, access.ErrNotFound) {
		t.Fatalf("만료된 링크로 이음: %v", err)
	}

	// 잇기: 값은 한 번만
	link, err := s.ClaimChatLink(ctx, dev, code, now)
	must(err)
	if link.ChatAccount != slack || link.ID == "" {
		t.Fatalf("연결: %+v", link)
	}
	if _, err := s.ClaimChatLink(ctx, other, code, now); !errors.Is(err, access.ErrNotFound) {
		t.Fatalf("같은 링크를 두 번: %v", err)
	}
	who, err := s.ChatUser(ctx, slack)
	must(err)
	if who.ID != devID || who.Name != "dev" || who.Login != "chatbot:slack/U456" {
		t.Fatalf("이어진 사용자: %+v", who)
	}

	// 질문 토큰: 그 사람의 권한, 행위자는 chatbot:slack/U456, 토큰 목록에 없음, 감사 기록, 만료
	tok, err := s.ChatToken(ctx, who, slack, strings.Repeat("왜", 300), now)
	must(err)
	a, err := s.TokenActor(ctx, tok, now)
	must(err)
	if a.ID != devID || a.Namespace != "" || a.Login != "chatbot:slack/U456" {
		t.Fatalf("질문 토큰 주인: %+v", a)
	}
	if list, _ := s.Tokens(ctx, dev, devID); len(list) != 0 {
		t.Fatalf("질문 토큰이 목록에 보인다: %+v", list)
	}
	var q string
	must(s.pool.QueryRow(ctx, `select detail->>'question' from audit_log where action = 'chat.delegate' and actor_login = 'chatbot:slack/U456'`).Scan(&q))
	if len([]rune(q)) != chatQuestionMax {
		t.Fatalf("감사 기록의 질문 길이: %d", len([]rune(q)))
	}
	if _, err := s.TokenActor(ctx, tok, now.Add(QuestionTokenTTL+time.Second)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("만료된 질문 토큰: %v", err)
	}
	// 정리: 만료된 질문 토큰과 링크
	_, _, err = s.CreateChatCode(ctx, ChatAccount{Provider: "slack", Team: "T123", User: "U999"}, now)
	must(err)
	_, err = s.PurgeChannels(ctx, now.Add(QuestionTokenTTL+time.Minute))
	must(err)
	var left int
	must(s.pool.QueryRow(ctx, `select (select count(*) from api_token where chat_actor is not null) + (select count(*) from chat_link_code)`).Scan(&left))
	if left != 0 {
		t.Fatalf("만료된 것이 남았다: %d", left)
	}

	// 다른 사람이 새 링크로 이으면 옮겨 간다 (계정 하나에 사용자 하나)
	code, _, err = s.CreateChatCode(ctx, slack, now)
	must(err)
	moved, err := s.ClaimChatLink(ctx, other, code, now)
	must(err)
	if who, _ := s.ChatUser(ctx, slack); who.ID != otherID {
		t.Fatalf("옮긴 연결: %+v", who)
	}
	if l, _ := s.ChatLinks(ctx, dev); len(l) != 0 {
		t.Fatalf("옮긴 뒤 전 사용자의 연결: %+v", l)
	}
	mine, err := s.ChatLinks(ctx, other)
	must(err)
	if len(mine) != 1 || mine[0].ID != moved.ID || mine[0].User != "U456" {
		t.Fatalf("연결 목록: %+v", mine)
	}

	// 남의 연결은 끊지 못한다
	if err := s.RemoveChatLink(ctx, dev, moved.ID); !errors.Is(err, access.ErrNotFound) {
		t.Fatalf("남의 연결 끊기: %v", err)
	}
	// 사용 중지된 사람은 이어져 있어도 쓸 수 없다
	must(s.SetUserDisabled(ctx, boss, otherID, true))
	if _, err := s.ChatUser(ctx, slack); !errors.Is(err, ErrNotFound) {
		t.Fatalf("사용 중지된 사람: %v", err)
	}
	must(s.SetUserDisabled(ctx, boss, otherID, false))
	must(s.RemoveChatLink(ctx, other, moved.ID))
	if _, err := s.ChatUser(ctx, slack); !errors.Is(err, ErrNotFound) {
		t.Fatalf("끊은 뒤: %v", err)
	}

	// 대화 도구에서 끊기
	code, _, err = s.CreateChatCode(ctx, slack, now)
	must(err)
	_, err = s.ClaimChatLink(ctx, dev, code, now)
	must(err)
	removed, err := s.UnlinkChat(ctx, "h1", slack)
	must(err)
	if !removed {
		t.Fatal("끊지 못했다")
	}
	if removed, err := s.UnlinkChat(ctx, "h1", slack); err != nil || removed {
		t.Fatalf("다시 끊기: %v %v", removed, err)
	}
	var links, unlinks int
	must(s.pool.QueryRow(ctx, `select count(*) filter (where action = 'chat.link' and outcome = 'allowed'), count(*) filter (where action = 'chat.unlink')
from audit_log`).Scan(&links, &unlinks))
	if links != 3 || unlinks != 4 {
		t.Fatalf("감사 기록: 잇기 %d, 끊기 %d", links, unlinks)
	}
}
