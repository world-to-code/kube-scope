package store

import (
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// 채널: 영역 권한으로 보고, 연결 조건으로 나누고, 같은 알림은 한 줄을 고치고, 받는 토큰은 만료가 있다 (12-03).
func TestChannels(t *testing.T) {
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
	dev, err := s.CreateUser(ctx, boss, unit, "dev")
	must(err)
	devActor := Actor{ID: dev, Name: "dev"}

	// 권한 없는 사람은 만들지 못한다
	if _, err := s.CreateChannel(ctx, devActor, unit, "demo", ""); err == nil {
		t.Fatal("권한 없이 채널을 만들었다")
	}
	demo, err := s.CreateChannel(ctx, boss, unit, "demo 알림", "demo 네임스페이스")
	must(err)
	sec, err := s.CreateChannel(ctx, boss, unit, "보안", "")
	must(err)
	must(s.UpdateChannel(ctx, boss, demo, "demo 알림", "demo 네임스페이스", []ChannelRoute{
		{Source: AnySource, Matchers: []Matcher{{Label: "namespace", Op: "=", Value: "demo"}}},
	}))
	must(s.UpdateChannel(ctx, boss, sec, "보안", "", []ChannelRoute{
		{Source: "alertmanager", Matchers: []Matcher{{Label: "category", Op: "=", Value: "security"}, {Label: "severity", Op: "=~", Value: "critical|warning"}}},
	}))
	for _, bad := range [][]ChannelRoute{
		{{Source: "x", Matchers: []Matcher{{Label: "a", Op: "=", Value: "b"}}}},
		{{Source: "alertmanager"}},
		{{Source: "alertmanager", Matchers: []Matcher{{Label: "a", Op: "=~", Value: "("}}}},
		{{Source: "alertmanager", Matchers: []Matcher{{Label: "a-b", Op: "=", Value: "b"}}}},
	} {
		if err := s.UpdateChannel(ctx, boss, demo, "demo 알림", "", bad); !errors.Is(err, access.ErrInvalid) {
			t.Errorf("잘못된 조건 %+v: %v", bad, err)
		}
	}

	start := time.Now().Add(-time.Minute)
	firing := []Incoming{
		{Source: "alertmanager", Kind: "alert", Fingerprint: "f1", Status: "firing", Severity: "warning", Title: "DemoHighErrorRate",
			Labels: map[string]string{"namespace": "demo", "alertname": "DemoHighErrorRate"}, StartsAt: &start,
			Links: []Link{{Label: "런북", URL: "https://runbook.example/x"}, {Label: "나쁜", URL: "javascript:alert(1)"}}},
		{Source: "alertmanager", Kind: "alert", Fingerprint: "f2", Status: "firing", Severity: "critical", Title: "DemoWebshell",
			Labels: map[string]string{"namespace": "demo", "category": "security", "severity": "critical"}},
		{Source: "alertmanager", Kind: "alert", Fingerprint: "f3", Status: "firing", Title: "NodeDown", Labels: map[string]string{"node": "n1"}},
	}
	n, err := s.Deliver(ctx, firing)
	must(err)
	if n != 4 { // f1→demo, f2→demo·보안, f3→기타 알림
		t.Fatalf("넣은 수: %d", n)
	}
	// 출처를 가리지 않는 조건은 챗봇 글도 받는다. 보안 채널(Alertmanager 만)은 받지 않는다
	if n, err := s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Title: "조사 결과", Labels: map[string]string{"namespace": "demo", "category": "security", "severity": "critical"}}}); err != nil || n != 1 {
		t.Fatalf("챗봇 글: %d %v", n, err)
	}
	// 같은 알림이 해소되면 한 줄을 고친다
	firing[0].Status = "resolved"
	_, err = s.Deliver(ctx, firing[:1])
	must(err)
	msgs, err := s.Messages(ctx, boss, demo, 0, 50, false)
	must(err)
	if len(msgs) != 3 || msgs[0].Source != "chatops" || msgs[2].Fingerprint != "f1" || msgs[2].Status != "resolved" || len(msgs[2].Links) != 1 {
		t.Fatalf("demo 기록: %+v", msgs)
	}
	if f, _ := s.Messages(ctx, boss, demo, 0, 50, true); len(f) != 1 || f[0].Fingerprint != "f2" {
		t.Errorf("발생 중만: %+v", f)
	}
	if u, err := s.Messages(ctx, boss, UnsortedChannel, 0, 50, false); err != nil || len(u) != 1 || u[0].Title != "NodeDown" {
		t.Errorf("기타 알림: %+v %v", u, err)
	}

	// 보는 권한: dev 는 아무것도 못 보다가, 영역의 channel.view 를 받으면 본다 (연결 조건은 못 본다)
	if list, err := s.Channels(ctx, devActor); err != nil || len(list) != 0 {
		t.Fatalf("권한 없는 목록: %+v %v", list, err)
	}
	if _, err := s.Messages(ctx, devActor, demo, 0, 10, false); !errors.Is(err, access.ErrNotFound) {
		t.Errorf("권한 없이 읽었다: %v", err)
	}
	// 기타 알림도 읽음을 기억한다 (최고 관리자만)
	unread := func() int {
		list, err := s.Channels(ctx, boss)
		must(err)
		return list[len(list)-1].Unread
	}
	if unread() != 1 {
		t.Errorf("기타 알림 새 글: %d", unread())
	}
	u, _ := s.Messages(ctx, boss, UnsortedChannel, 0, 10, false)
	must(s.MarkRead(ctx, boss, UnsortedChannel, u[0].ID))
	if unread() != 0 {
		t.Errorf("읽은 뒤 기타 알림 새 글: %d", unread())
	}
	if err := s.MarkRead(ctx, devActor, UnsortedChannel, 1); !errors.Is(err, access.ErrNotFound) {
		t.Errorf("최고 관리자가 아닌데 기타 알림 읽음: %v", err)
	}
	if _, err := s.Messages(ctx, devActor, UnsortedChannel, 0, 10, false); !errors.Is(err, access.ErrNotFound) {
		t.Errorf("기타 알림을 읽었다: %v", err)
	}
	_, err = s.pool.Exec(ctx, `insert into access_grant (permission, unit_id, user_id) values ('channel.view', $1, $2)`, unit, dev)
	must(err)
	list, err := s.Channels(ctx, devActor)
	must(err)
	if len(list) != 2 || list[0].Routes != nil || list[0].CanManage || list[0].Unread == 0 {
		t.Fatalf("dev 의 목록: %+v", list)
	}
	must(s.MarkRead(ctx, devActor, demo, msgs[0].ID))
	list, _ = s.Channels(ctx, devActor)
	for _, c := range list {
		if c.ID == demo && (c.Unread != 0 || c.Firing != 1) {
			t.Errorf("읽음 뒤: %+v", c)
		}
	}
	if err := s.UpdateChannel(ctx, devActor, demo, "x", "", nil); !errors.Is(err, access.ErrDenied) {
		t.Errorf("보기 권한으로 고쳤다: %v", err)
	}

	// 받는 토큰
	if _, _, err := s.CreateHook(ctx, devActor, demo, "am", time.Hour*24); !errors.Is(err, access.ErrDenied) {
		t.Errorf("보기 권한으로 토큰: %v", err)
	}
	if _, _, err := s.CreateHook(ctx, devActor, "", "am", time.Hour*24); !errors.Is(err, access.ErrDenied) {
		t.Errorf("조건 토큰을 최고 관리자가 아닌데: %v", err)
	}
	tok, info, err := s.CreateHook(ctx, boss, "", "alertmanager", 30*24*time.Hour)
	must(err)
	h, err := s.HookFor(ctx, tok, time.Now())
	must(err)
	if h.Channel != "" || h.ID != info.ID {
		t.Errorf("조건 토큰: %+v", h)
	}
	bound, _, err := s.CreateHook(ctx, boss, sec, "n8n", 24*time.Hour)
	must(err)
	if h, err := s.HookFor(ctx, bound, time.Now()); err != nil || h.Channel != sec {
		t.Errorf("채널 토큰: %+v %v", h, err)
	}
	for _, bad := range []string{tok + "x", TokenPrefix + tok[4:], ""} {
		if _, err := s.HookFor(ctx, bad, time.Now()); !errors.Is(err, ErrNotFound) {
			t.Errorf("%q: %v", bad, err)
		}
	}
	if _, err := s.HookFor(ctx, bound, time.Now().Add(48*time.Hour)); !errors.Is(err, ErrNotFound) {
		t.Error("만료된 토큰을 받았다")
	}
	must(s.RevokeHook(ctx, boss, info.ID))
	if _, err := s.HookFor(ctx, tok, time.Now()); !errors.Is(err, ErrNotFound) {
		t.Error("지운 토큰을 받았다")
	}

	// 채널을 지우면 기록과 토큰도
	must(s.DeleteChannel(ctx, boss, sec))
	if _, err := s.HookFor(ctx, bound, time.Now()); !errors.Is(err, ErrNotFound) {
		t.Error("지운 채널의 토큰이 남았다")
	}
	got, err := s.Audit(ctx, AuditFilter{Limit: 100})
	must(err)
	seen := map[string]int{}
	for _, e := range got {
		seen[e.Action+" "+e.Outcome]++
	}
	for _, k := range []string{"channel.create allowed", "channel.create denied", "channel.update allowed", "channel.update denied", "channel.hook.create allowed", "channel.hook.create denied", "channel.hook.revoke allowed", "channel.delete allowed"} {
		if seen[k] == 0 {
			t.Errorf("감사 기록에 %s 가 없다: %v", k, seen)
		}
	}
	// 보관
	_, err = s.pool.Exec(ctx, `update channel_message set updated_at = now() - interval '40 days'`)
	must(err)
	gone, err := s.PurgeChannels(ctx, time.Now())
	must(err)
	if gone != 2 { // 해소된 f1 과 챗봇 글. 발생 중인 알림(f2, f3)은 오래돼도 남는다
		t.Errorf("지운 수: %d", gone)
	}
	left, _ := s.Messages(ctx, boss, demo, 0, 50, false)
	if len(left) != 1 || left[0].Status != "firing" {
		t.Errorf("보관 뒤 demo: %+v", left)
	}

	// 묻기 (12-04): 보기 권한만으로는 못 묻고, channel.ask 를 받으면 묻는다. 질문 글까지 감사 기록에 남는다.
	if _, err := s.Ask(ctx, devActor, demo, "", "demo-app 왜 느려?", nil); !errors.Is(err, access.ErrDenied) {
		t.Errorf("보기 권한으로 물었다: %v", err)
	}
	_, err = s.pool.Exec(ctx, `insert into access_grant (permission, unit_id, user_id) values ('channel.ask', $1, $2)`, unit, dev)
	must(err)
	for _, bad := range []string{"", "   ", strings.Repeat("가", askMax+1)} {
		if _, err := s.Ask(ctx, devActor, demo, "", bad, nil); !errors.Is(err, access.ErrInvalid) {
			t.Errorf("잘못된 질문 %d자: %v", len(bad), err)
		}
	}
	if _, err := s.Ask(ctx, devActor, UnsortedChannel, "", "x", nil); !errors.Is(err, access.ErrNotFound) {
		t.Errorf("기타 알림에 물었다: %v", err)
	}
	q1, err := s.Ask(ctx, devActor, demo, "", "  demo-app 왜 느려?  ", nil)
	must(err)
	if _, err := s.Ask(ctx, devActor, demo, "999999", "이어서", nil); !errors.Is(err, access.ErrInvalid) {
		t.Errorf("없는 스레드에 이어 물었다: %v", err)
	}
	q2, err := s.Ask(ctx, devActor, demo, strconv.FormatInt(q1, 10), "메모리는?", nil)
	must(err)
	// 채널에 묶인 토큰은 질문을 가져가지 못한다. 조건 토큰은 한 번만 가져간다
	if _, err := s.TakeQuestions(ctx, Hook{ID: "x", Channel: demo}, 5); !errors.Is(err, access.ErrDenied) {
		t.Errorf("채널 토큰이 질문을 가져갔다: %v", err)
	}
	qs, err := s.TakeQuestions(ctx, Hook{ID: "x"}, 5)
	must(err)
	if len(qs) != 2 || qs[0].ID != q1 || qs[0].Text != "demo-app 왜 느려?" || qs[0].Channel != demo || qs[0].User != dev ||
		qs[1].Thread != strconv.FormatInt(q1, 10) {
		t.Fatalf("가져간 질문: %+v", qs)
	}
	// 이어 물은 질문에는 스레드의 앞 글이 붙는다 (첫 질문에는 없다)
	if qs[0].History != "" || qs[1].History != "사람: demo-app 왜 느려?" {
		t.Errorf("앞 글: %q / %q", qs[0].History, qs[1].History)
	}
	if again, _ := s.TakeQuestions(ctx, Hook{ID: "x"}, 5); len(again) != 0 {
		t.Errorf("다시 가져갔다: %+v", again)
	}
	// 답: 질문의 채널·스레드로, 같은 key 면 한 줄을 고친다. 없는 질문에는 넣지 않는다
	for _, text := range []string{"조사 중", "원인: 메모리 누수"} {
		if n, err := s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "answer", ReplyTo: q2, Fingerprint: "k1", Title: "답", Body: text,
			Channel: sec, Labels: map[string]string{"namespace": "x"}}}); err != nil || n != 1 {
			t.Fatalf("답: %d %v", n, err)
		}
	}
	if n, err := s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "answer", ReplyTo: 999999, Title: "답"}}); err != nil || n != 0 {
		t.Errorf("없는 질문에 답: %d %v", n, err)
	}
	conv, err := s.Messages(ctx, devActor, demo, 0, 50, false)
	must(err)
	if len(conv) != 4 || conv[0].Kind != "answer" || conv[0].Body != "원인: 메모리 누수" || conv[0].Thread != strconv.FormatInt(q1, 10) ||
		conv[1].Kind != "question" || conv[1].AuthorName != "dev" || conv[1].Status != "taken" {
		t.Fatalf("대화: %+v", conv)
	}
	// 1분에 askPerMinute 번까지
	for i := 0; i < askPerMinute-2; i++ {
		_, err := s.Ask(ctx, devActor, demo, "", "또", nil)
		must(err)
	}
	if _, err := s.Ask(ctx, devActor, demo, "", "또", nil); !errors.Is(err, ErrTooMany) {
		t.Errorf("너무 많이 물었다: %v", err)
	}
	got, err = s.Audit(ctx, AuditFilter{Limit: 200})
	must(err)
	asked := map[string]int{}
	for _, e := range got {
		if e.Action == "channel.ask" {
			asked[e.Outcome]++
		}
	}
	if asked["allowed"] != askPerMinute || asked["denied"] < 5 {
		t.Errorf("묻기 감사 기록: %v", asked)
	}

	// 버튼 (12-04): 챗봇 글은 Slack 글(key)마다 한 줄, 버튼과 원래 글을 함께. 원래 글이 없거나 이상한 버튼은 버린다.
	origin := json.RawMessage(`{"channel":"C1","ts":"171.2","thread":"171.1","text":"보고서","blocks":[]}`)
	report := Incoming{Source: "chatops", Kind: "bot", Fingerprint: "171.2", Title: "조사 결과 · 주의", Body: "원인: 누수", Labels: map[string]string{"namespace": "demo"},
		Origin: origin, Actions: []BotAction{
			{ID: "act_restart", Value: "p-1", Label: "재시작 승인", Confirm: &Confirm{Title: "restart demo/demo-app", Text: "파드를 하나씩", OK: "실행"}},
			{ID: "evil", Value: "x", Label: "나쁜"},
			{ID: "sec_delete_pod", Value: "demo/p", Label: "격리 파드 삭제", Style: "danger"},
		}}
	for i := 0; i < 2; i++ { // 같은 key 로 두 번 와도 한 줄
		if n, err := s.Deliver(ctx, []Incoming{report}); err != nil || n != 1 {
			t.Fatalf("버튼 글: %d %v", n, err)
		}
	}
	if n, _ := s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Fingerprint: "171.3", Title: "x", Actions: report.Actions, Labels: map[string]string{"namespace": "demo"}}}); n != 1 {
		t.Fatal("원래 글 없는 글")
	}
	conv, err = s.Messages(ctx, boss, demo, 0, 50, false)
	must(err)
	var card, bare Message
	for _, m := range conv {
		switch m.Fingerprint {
		case "171.2":
			card = m
		case "171.3":
			bare = m
		}
	}
	if len(card.Actions) != 2 || card.Actions[0].Confirm == nil || card.Actions[1].Style != "danger" || len(bare.Actions) != 0 {
		t.Fatalf("버튼: %+v / %+v", card.Actions, bare.Actions)
	}
	// 누르기: 묻기 권한으로는 못 누른다. channel.act 는 만료가 있어야 준다
	if err := s.Act(ctx, devActor, demo, card.ID, "act_restart"); !errors.Is(err, access.ErrDenied) {
		t.Errorf("묻기 권한으로 눌렀다: %v", err)
	}
	_, err = s.pool.Exec(ctx, `insert into access_grant (permission, unit_id, user_id, expires_at) values ('channel.act', $1, $2, now() + interval '1 day')`, unit, dev)
	must(err)
	if err := s.Act(ctx, devActor, demo, card.ID, "act_rollback"); !errors.Is(err, access.ErrInvalid) {
		t.Errorf("없는 버튼: %v", err)
	}
	if err := s.Act(ctx, devActor, demo, msgs[0].ID, "act_restart"); !errors.Is(err, access.ErrInvalid) && !errors.Is(err, access.ErrNotFound) {
		t.Errorf("버튼 없는 글: %v", err)
	}
	must(s.Act(ctx, devActor, demo, card.ID, "act_restart"))
	if err := s.Act(ctx, boss, demo, card.ID, "act_restart"); !errors.Is(err, ErrTooMany) {
		t.Errorf("방금 누른 버튼을 또: %v", err)
	}
	conv, _ = s.Messages(ctx, boss, demo, 0, 50, false)
	for _, m := range conv {
		if m.ID == card.ID && (m.Acting == nil || m.Acting.By != "dev" || m.Acting.Status != "asked") {
			t.Errorf("누른 표시: %+v", m.Acting)
		}
	}
	// 가져가기: 채널 토큰은 못 가져가고, 한 번만, 원래 글과 함께
	if _, err := s.TakeActions(ctx, Hook{Channel: demo}, 5); !errors.Is(err, access.ErrDenied) {
		t.Errorf("채널 토큰이 버튼을 가져갔다: %v", err)
	}
	acts, err := s.TakeActions(ctx, Hook{ID: "x"}, 5)
	must(err)
	if len(acts) != 1 || acts[0].Action != "act_restart" || acts[0].Value != "p-1" || acts[0].UserName != "dev" || !strings.Contains(string(acts[0].Origin), `"ts": "171.2"`) {
		t.Fatalf("가져간 버튼: %+v %s", acts, acts[0].Origin)
	}
	if again, _ := s.TakeActions(ctx, Hook{ID: "x"}, 5); len(again) != 0 {
		t.Errorf("다시 가져갔다: %+v", again)
	}
	// 2분 넘게 가져가지 않은 것은 넘기지 않는다
	_, err = s.pool.Exec(ctx, `insert into channel_action (message_id, action_id, value, user_id, created_at) values ($1, 'sec_delete_pod', 'demo/p', $2, now() - interval '3 minutes')`, card.ID, dev)
	must(err)
	if late, _ := s.TakeActions(ctx, Hook{ID: "x"}, 5); len(late) != 0 {
		t.Errorf("늦은 버튼을 넘겼다: %+v", late)
	}
	// 챗봇이 카드를 고치면 (버튼 하나 빠짐) 모든 채널의 그 글이 바뀌고, 누른 표시는 사라진다
	if n, err := s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Fingerprint: "171.2", UpdateOnly: true, Title: "-", Body: "원인: 누수\n✅ 재시작 · dev 승인",
		Actions: report.Actions[2:], Origin: json.RawMessage(`{"channel":"C1","ts":"171.2","thread":"","blocks":[1]}`)}}); err != nil || n != 1 {
		t.Fatalf("카드 고치기: %d %v", n, err)
	}
	conv, _ = s.Messages(ctx, boss, demo, 0, 50, false)
	for _, m := range conv {
		if m.ID == card.ID && (len(m.Actions) != 1 || m.Title != "조사 결과 · 주의" || m.Acting != nil) {
			t.Errorf("고친 카드: %+v", m)
		}
	}
	var kept string
	must(s.pool.QueryRow(ctx, `select origin->>'thread' from channel_message where id = $1`, card.ID).Scan(&kept))
	if kept != "171.1" {
		t.Errorf("고친 뒤 스레드: %q", kept)
	}
	// 스레드 답글: 위 글이 있는 채널에만, 같은 key 면 한 줄을 고치고, 버튼(fix_)도 붙는다. 위 글이 없으면 버린다
	fixOrigin := json.RawMessage(`{"channel":"C1","ts":"171.5","thread":"171.2"}`)
	fixBtn := []BotAction{{ID: "fix_make", Value: "812", Label: "수정안 만들기"}, {ID: "act_fix_pr", Value: "f3a9c1aa00bb", Label: "PR 올리기"}}
	if n, err := s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Parent: "171.2", Fingerprint: "171.5", Title: "수정안", Body: "검사 중", Actions: fixBtn, Origin: fixOrigin}}); err != nil || n != 1 {
		t.Fatalf("스레드 답글: %d %v", n, err)
	}
	if n, err := s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Parent: "171.2", Fingerprint: "171.5", Title: "수정안", Body: "준비됨", Actions: fixBtn[1:], Origin: fixOrigin}}); err != nil || n != 1 {
		t.Fatalf("스레드 답글 고치기: %d %v", n, err)
	}
	if n, err := s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Parent: "999.9", Fingerprint: "999.10", Title: "x", Body: "y"}}); err != nil || n != 0 {
		t.Errorf("위 글이 없는 답글: %d %v", n, err)
	}
	conv, _ = s.Messages(ctx, boss, demo, 0, 50, false)
	replies := 0
	for _, m := range conv {
		if m.Parent == "171.2" {
			replies++
			if m.Body != "준비됨" || len(m.Actions) != 1 || m.Actions[0].ID != "act_fix_pr" {
				t.Errorf("스레드 답글: %+v", m)
			}
		}
	}
	if replies != 1 {
		t.Errorf("스레드 답글 수: %d", replies)
	}
	// 답글의 진행 글도 고치기(update_only)로 바뀐다
	if n, err := s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Fingerprint: "171.5", UpdateOnly: true, Title: "-", Body: "PR 올림", Origin: fixOrigin}}); err != nil || n != 1 {
		t.Errorf("답글 고치기(update_only): %d %v", n, err)
	}
	got, err = s.Audit(ctx, AuditFilter{Limit: 300})
	must(err)
	acted := map[string]int{}
	for _, e := range got {
		if e.Action == "channel.act" {
			acted[e.Outcome]++
		}
	}
	if acted["allowed"] != 1 || acted["denied"] < 3 {
		t.Errorf("버튼 감사 기록: %v", acted)
	}

	// 보고 있던 리소스와 시각: 챗봇에는 질문 앞에 붙고, 질문 글의 라벨로 남는다. 모양이 틀리면 거절
	ab := &About{UID: "0b6f7c1e-1111-4a5b-9c3d-2e4f6a8b0c1d", Kind: "Deployment", Namespace: "demo", Name: "demo-app", At: "2026-12-04T01:55:00+09:00"}
	for _, bad := range []*About{{UID: "x", Kind: "Pod", Name: "a"}, {UID: ab.UID, Kind: "Pod", Name: "A b"}, {UID: ab.UID, Kind: "Pod", Name: "a", At: "어제"}} {
		if _, err := s.Ask(ctx, boss, demo, "", "이건?", bad); !errors.Is(err, access.ErrInvalid) {
			t.Errorf("잘못된 맥락 %+v: %v", bad, err)
		}
	}
	q3, err := s.Ask(ctx, boss, demo, "", "왜 재시작해?", ab) // dev 는 1분 상한에 닿았다
	must(err)
	qs, err = s.TakeQuestions(ctx, Hook{ID: "x"}, 20)
	must(err)
	var withCtx Question
	for _, q := range qs {
		if q.ID == q3 {
			withCtx = q
		}
	}
	if qs = []Question{withCtx}; withCtx.Text != "[KubeScope 에서 보던 것: Deployment demo/demo-app (uid "+ab.UID+"), 2026-12-03T16:55:00Z 시점]\n왜 재시작해?" {
		t.Errorf("맥락 붙은 질문: %+v", qs)
	}
	// 파드 하나를 가리키는 글: 두 채널에 들어온 같은 알림은 하나, 시각 순, 볼 수 있는 채널만
	podLabels := map[string]string{"namespace": "demo", "pod": "web-x", "category": "security", "severity": "critical"}
	_, err = s.Deliver(ctx, []Incoming{
		{Source: "alertmanager", Kind: "alert", Fingerprint: "fx", Status: "firing", Severity: "critical", Title: "차단", Labels: podLabels},
		{Source: "chatops", Kind: "bot", Title: "조사 결과 · x", Labels: podLabels},
		{Source: "alertmanager", Kind: "alert", Fingerprint: "fy", Status: "firing", Title: "다른 파드", Labels: map[string]string{"namespace": "demo", "pod": "web-y"}},
	})
	must(err)
	about, err := s.AboutPod(ctx, boss, "demo", "web-x", time.Now().Add(-time.Hour), time.Now().Add(time.Minute), 10)
	must(err)
	if len(about) != 2 || about[0].Title != "차단" || about[1].Kind != "bot" || about[0].ChannelName == "" {
		t.Errorf("파드의 글: %+v", about)
	}
	// 제안 글: 번호마다 최근 것 하나, 번호를 이름 조각으로 담은 오브젝트가 있으면 적용됨 (비슷한 이름은 아님)
	propLabels := func(id string) map[string]string {
		return map[string]string{"namespace": "demo", "alertname": "PolicyProposal", "proposal": id}
	}
	_, err = s.Deliver(ctx, []Incoming{
		{Source: "chatops", Kind: "bot", Fingerprint: "p1", Title: "정책 제안 · 예전 카드", Labels: propLabels("e3d669c0ab85")},
		{Source: "chatops", Kind: "bot", Fingerprint: "p2", Title: "정책 제안 · 다른 것", Labels: propLabels("f96cb2ef592f")},
		{Source: "chatops", Kind: "bot", Fingerprint: "p3", Title: "번호가 이상함", Labels: propLabels("a b")},
	})
	must(err)
	_, err = s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Fingerprint: "p4", Title: "정책 제안 · PR #2 올림", Labels: propLabels("e3d669c0ab85")}})
	must(err)
	for _, name := range []string{"runtime-guard-learned-f96cb2ef592f-block", "xf96cb2ef592f"} {
		_, err = s.pool.Exec(ctx, `insert into catalog_object (cluster_id, api_group, resource, namespace, name, uid, scan_at) values ('c-prop', 'cilium.io', 'tracingpolicies', '', $1, 'u-'||$1, now())`, name)
		must(err)
	}
	props, err := s.Proposals(ctx, boss, "c-prop", time.Now().Add(-time.Hour), 10)
	must(err)
	if len(props) != 2 || props[0].ID != "e3d669c0ab85" || props[0].Title != "정책 제안 · PR #2 올림" || len(props[0].Applied) != 0 ||
		props[1].ID != "f96cb2ef592f" || len(props[1].Applied) != 1 || props[1].Applied[0].Name != "runtime-guard-learned-f96cb2ef592f-block" {
		t.Errorf("제안 목록: %+v", props)
	}
	nobody, err := s.CreateUser(ctx, boss, unit, "nobody")
	must(err)
	if about, err := s.AboutPod(ctx, Actor{ID: nobody, Name: "nobody"}, "demo", "web-x", time.Now().Add(-time.Hour), time.Now().Add(time.Minute), 10); err != nil || len(about) != 0 {
		t.Errorf("채널 권한 없음: %+v %v", about, err)
	}
	if props, err := s.Proposals(ctx, Actor{ID: nobody, Name: "nobody"}, "c-prop", time.Now().Add(-time.Hour), 10); err != nil || len(props) != 0 {
		t.Errorf("채널을 못 보는 사람의 제안 목록: %+v %v", props, err)
	}
	// 채널 밖 네임스페이스가 나온 질문 (12-17): 묻는 사람이 고를 때까지 챗봇에 넘기지 않는다
	_, err = s.pool.Exec(ctx, `update channel_message set created_at = created_at - interval '2 minutes' where kind = 'question'`) // 1분에 5번 제한을 비운다
	must(err)
	held, err := s.AskHeld(ctx, devActor, demo, "", "aiops 파드 뭐 있어?", nil, []string{"aiops"})
	must(err)
	if got, _ := s.TakeQuestions(ctx, Hook{ID: "x"}, 5); len(got) != 0 {
		t.Fatalf("확인 전에 넘겼다: %+v", got)
	}
	if err := s.WidenQuestion(ctx, boss, demo, held, true); !errors.Is(err, ErrNotFound) {
		t.Errorf("남이 넓혔다: %v", err)
	}
	must(s.WidenQuestion(ctx, devActor, demo, held, true))
	if err := s.WidenQuestion(ctx, devActor, demo, held, false); !errors.Is(err, ErrNotFound) {
		t.Errorf("두 번 골랐다: %v", err)
	}
	if got, _ := s.TakeQuestions(ctx, Hook{ID: "x"}, 5); len(got) != 1 || got[0].ID != held || !got[0].Wide {
		t.Fatalf("넓힌 질문: %+v", got)
	}
	narrow, err := s.AskHeld(ctx, devActor, demo, "", "aiops 는?", nil, []string{"aiops"})
	must(err)
	must(s.WidenQuestion(ctx, devActor, demo, narrow, false))
	if got, _ := s.TakeQuestions(ctx, Hook{ID: "x"}, 5); len(got) != 1 || got[0].Wide {
		t.Fatalf("채널 안에서만: %+v", got)
	}
	var widened int
	must(s.pool.QueryRow(ctx, `select count(*) from audit_log where action in ('channel.ask.widen', 'channel.ask.narrow')`).Scan(&widened))
	if widened != 2 {
		t.Errorf("감사 기록 %d", widened)
	}
	if routes, err := s.ChannelRoutesOf(ctx, demo); err != nil || len(routes) != 1 || routes[0].Matchers[0].Value != "demo" {
		t.Errorf("연결 조건: %+v %v", routes, err)
	}
}
