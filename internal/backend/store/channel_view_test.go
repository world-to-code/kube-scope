package store

import (
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// 좁힌 채널 권한: 범위에 맞는 알림과 그 답글, 자기가 물은 스레드만 보인다. 수와 버튼도 같은 범위다.
func TestChannelAlertScope(t *testing.T) {
	s, ctx := open(t)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	const idp = "https://idp"
	_, err := s.EnsureRoot(ctx, idp, "boss")
	must(err)
	boss, err := s.ActorFor(ctx, idp, "boss")
	must(err)
	var unit string
	must(s.pool.QueryRow(ctx, `select unit_id::text from access_user where id = $1`, boss.ID).Scan(&unit))
	id, err := s.CreateUser(ctx, boss, unit, "dev")
	must(err)
	dev := Actor{ID: id, Name: "dev"}
	ch, err := s.CreateChannel(ctx, boss, unit, "알림", "")
	must(err)
	other, err := s.CreateChannel(ctx, boss, unit, "다른 채널", "")
	must(err)

	btn := []BotAction{{ID: "act_go", Label: "재시작", Value: "v"}}
	origin := json.RawMessage(`{"channel":"C1","ts":"1.1"}`)
	alert := func(fp, ns, sev, source string) Incoming {
		return Incoming{Channel: ch, Source: source, Kind: "alert", Fingerprint: fp, Status: "firing", Severity: sev, Title: fp, Labels: map[string]string{"namespace": ns}}
	}
	_, err = s.Deliver(ctx, []Incoming{
		alert("mine", "demo-a", "critical", "alertmanager"),
		alert("low", "demo-a", "warning", "alertmanager"),
		alert("theirs", "shop", "critical", "alertmanager"),
		alert("trick", "xdemo-a", "critical", "alertmanager"),
		{Channel: ch, Source: "alertmanager", Kind: "alert", Fingerprint: "bare", Status: "firing", Severity: "critical", Title: "bare"},
		{Channel: ch, Source: "chatops", Kind: "bot", Fingerprint: "b1", Severity: "critical", Title: "b1", Labels: map[string]string{"namespace": "demo-b"}, Actions: btn, Origin: origin},
		{Channel: ch, Source: "chatops", Kind: "bot", Fingerprint: "b2", Severity: "critical", Title: "b2", Labels: map[string]string{"namespace": "shop"}, Actions: btn, Origin: origin},
	})
	must(err)
	_, err = s.Deliver(ctx, []Incoming{
		{Source: "chatops", Kind: "bot", Fingerprint: "r1", Parent: "b1", Title: "r1", Actions: btn, Origin: origin},
		{Source: "chatops", Kind: "bot", Fingerprint: "r2", Parent: "b2", Title: "r2", Actions: btn, Origin: origin},
	})
	must(err)
	bossQ, err := s.Ask(ctx, boss, ch, "", "관리자의 질문", nil)
	must(err)

	soon := time.Now().Add(time.Hour)
	narrow := access.Scope{Channel: ch, Namespace: "demo-*", Severity: "critical"}
	_, err = s.CreateGrants(ctx, boss, []access.Grant{
		{User: id, Permission: access.ChannelAsk, Scope: narrow},
		{User: id, Permission: access.ChannelAct, Scope: narrow, Expires: soon},
	})
	must(err)
	devQ, err := s.Ask(ctx, dev, ch, "", "내 질문", nil)
	must(err)
	_, err = s.Deliver(ctx, []Incoming{
		{Source: "chatops", Kind: "answer", ReplyTo: devQ, Title: "내 답"},
		{Source: "chatops", Kind: "answer", ReplyTo: bossQ, Title: "관리자의 답"},
	})
	must(err)

	titles := func(who Actor, firing bool) []string {
		t.Helper()
		list, err := s.Messages(ctx, who, ch, 0, 50, firing)
		must(err)
		out := []string{}
		for _, m := range list {
			out = append(out, m.Title)
		}
		slices.Sort(out)
		return out
	}
	if got := titles(dev, false); !slices.Equal(got, []string{"b1", "mine", "r1", "내 답", "내 질문"}) {
		t.Errorf("좁힌 글: %v", got)
	}
	if got := titles(boss, false); len(got) != 13 {
		t.Errorf("전체 글: %d %v", len(got), got)
	}
	list, err := s.Channels(ctx, dev)
	must(err)
	if len(list) != 1 || list[0].Unread != 5 || list[0].Firing != 1 || len(list[0].Alerts) != 1 || !list[0].CanAsk || !list[0].CanAct || list[0].CanEdit || list[0].CanHook || list[0].Routes != nil {
		t.Errorf("채널 목록: %+v", list)
	}
	if _, err := s.Messages(ctx, dev, other, 0, 10, false); !errors.Is(err, access.ErrNotFound) {
		t.Errorf("받지 않은 채널: %v", err)
	}
	if _, err := s.Ask(ctx, dev, ch, strconv.FormatInt(bossQ, 10), "끼어들기", nil); !errors.Is(err, access.ErrInvalid) {
		t.Errorf("보이지 않는 스레드에 물었다: %v", err)
	}
	if _, err := s.Ask(ctx, dev, ch, strconv.FormatInt(devQ, 10), "이어서", nil); err != nil {
		t.Errorf("자기 스레드: %v", err)
	}
	mid := func(fp string) int64 {
		var n int64
		must(s.pool.QueryRow(ctx, `select id from channel_message where fingerprint = $1`, fp).Scan(&n))
		return n
	}
	if err := s.Act(ctx, dev, ch, mid("r2"), "act_go"); !errors.Is(err, access.ErrNotFound) {
		t.Errorf("보이지 않는 글의 버튼: %v", err)
	}
	must(s.Act(ctx, dev, ch, mid("r1"), "act_go"))
	if ok, err := s.MayAsk(ctx, dev); err != nil || ok {
		t.Errorf("채널 하나에만 받은 사람의 질문방: %v %v", ok, err)
	}
	if got, err := s.AboutPod(ctx, dev, "shop", "x", time.Now().Add(-time.Hour), soon, 5); err != nil || len(got) != 0 {
		t.Errorf("파드 글: %v %v", got, err)
	}
	if _, err := s.Proposals(ctx, dev, "c", time.Now().Add(-time.Hour), 5); err != nil {
		t.Error(err)
	}
	if _, err := s.Fixes(ctx, dev, FixFilter{}); err != nil {
		t.Error(err)
	}
	if _, err := s.FixDetail(ctx, dev, "0123456789abcdef"); !errors.Is(err, access.ErrNotFound) {
		t.Error(err)
	}
	if _, err := s.FixNews(ctx, dev); err != nil {
		t.Error(err)
	}
	// 채널을 지우면 그 채널에 준 권한도 사라진다
	must(s.DeleteChannel(ctx, boss, ch))
	var n int
	must(s.pool.QueryRow(ctx, `select count(*) from access_grant where user_id = $1`, id).Scan(&n))
	if n != 0 {
		t.Errorf("남은 권한: %d", n)
	}
}

// 아래 영역의 감사 기록: 그 영역 사람의 기록만, 권한을 바꾼 기록과 챗봇 질문은 빼고.
func TestAuditScope(t *testing.T) {
	s, ctx := open(t)
	for _, v := range [][3]string{{"u1", "config.view", ""}, {"login:u1", "login", ""}, {"u1", "grant.create", ""}, {"u1", "channel.ask", ""}, {"u2", "config.view", ""}} {
		if _, err := s.pool.Exec(ctx, `insert into audit_log (actor_id, actor, action, target, outcome) values ($1, $1, $2, 'x', 'allowed')`, v[0], v[1]); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range []struct {
		scope AuditScope
		n     int
	}{{AuditScope{}, 5}, {AuditScope{NoChat: true}, 4}, {AuditScope{People: []string{"u1"}}, 3}, {AuditScope{People: []string{"u1"}, NoChat: true}, 2}, {AuditScope{People: []string{}}, 0}} {
		got, err := s.Audit(ctx, AuditFilter{Limit: 50, AuditScope: c.scope})
		if err != nil || len(got) != c.n {
			t.Errorf("%+v: %d %v", c.scope, len(got), err)
		}
		sum, err := s.AuditSummaryFrom(ctx, time.Now().Add(-time.Hour), c.scope)
		if err != nil || sum.Total != c.n {
			t.Errorf("합계 %+v: %d %v", c.scope, sum.Total, err)
		}
	}
}
