package store

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

func TestDraftLine(t *testing.T) {
	diff := "# app/a.py 3번째 줄부터\n x\n+y\n# app/b.py 1번째 줄부터\n-  z"
	if q, f, ok := draftLine(diff, "app", 4); !ok || q != "-  z" || f != "app/b.py" {
		t.Errorf("둘째 파일: %q %q %v", q, f, ok)
	}
	if q, f, ok := draftLine("+a", "v.yaml", 0); !ok || q != "+a" || f != "v.yaml" {
		t.Errorf("머리 없는 초안: %q %q %v", q, f, ok)
	}
	for _, n := range []int{-1, 0, 5} {
		if _, _, ok := draftLine(diff, "app", n); ok {
			t.Errorf("%d 번째 줄에 달렸다", n)
		}
	}
}

func TestFixTalk(t *testing.T) {
	s, ctx := open(t)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	want := func(name string, err, target error) {
		t.Helper()
		if !errors.Is(err, target) {
			t.Errorf("%s: %v (바란 것 %v)", name, err, target)
		}
	}
	_, err := s.EnsureRoot(ctx, "https://idp", "boss")
	must(err)
	boss, err := s.ActorFor(ctx, "https://idp", "boss")
	must(err)
	var unit string
	must(s.pool.QueryRow(ctx, `select unit_id::text from access_user where id = $1`, boss.ID).Scan(&unit))
	user := func(name string) Actor {
		id, err := s.CreateUser(ctx, boss, unit, name)
		must(err)
		return Actor{ID: id, Name: name}
	}
	kim, lee := user("kim_cheol"), user("lee")
	demo, err := s.CreateChannel(ctx, boss, unit, "demo 알림", "")
	must(err)
	must(s.UpdateChannel(ctx, boss, demo, "demo 알림", "", []ChannelRoute{{Source: AnySource, Matchers: []Matcher{{Label: "namespace", Op: "=", Value: "demo"}}}}))
	_, err = s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Fingerprint: "300.2", Thread: "300.1", Title: "조사", Labels: map[string]string{"namespace": "demo"}, Origin: json.RawMessage(`{"channel":"C1","ts":"300.1"}`)}})
	must(err)
	const id = "ab12cd34ef56"
	in := FixIncoming{ID: id, State: "ready", Kind: "config", Title: "메모리", Path: "v.yaml", Diff: "# v.yaml 3번째 줄부터\n-  memory: 1Gi\n+  memory: 2Gi", Thread: "300.1", Place: "300.9", Slack: "C012345",
		Actions: []BotAction{{ID: "act_fix_pr", Value: id, Label: "PR 올리기"}, {ID: FixRewriteAction, Value: id, Label: "댓글로 다시 쓰기"}}}
	save := func() { t.Helper(); x := in; must(s.SaveFix(ctx, Hook{ID: "h"}, x)) }
	save()

	// 초대 전에는 없는 것과 같고, 초대할 수 있는 사람만 찾고 초대한다
	_, err = s.FixTalk(ctx, kim, id)
	want("초대 전", err, access.ErrNotFound)
	people, err := s.FixPeople(ctx, boss, id, "m_c")
	must(err)
	if len(people) != 1 || people[0].ID != kim.ID {
		t.Fatalf("사람 찾기: %+v", people)
	}
	if none, _ := s.FixPeople(ctx, boss, id, "k"); len(none) != 0 {
		t.Errorf("한 글자로 찾았다: %+v", none)
	}
	must(s.InviteFix(ctx, boss, id, kim.ID))
	must(s.InviteFix(ctx, boss, id, kim.ID)) // 두 번 초대해도 하나
	want("모르는 사람", s.InviteFix(ctx, boss, id, "00000000-0000-0000-0000-000000000000"), access.ErrInvalid)

	// 초대받은 사람: 이 수정안만, 채널 글 없이. 결정은 못 한다
	d, err := s.FixDetail(ctx, kim, id)
	must(err)
	if !d.Invited || d.Channel != "" || d.Message != nil || len(d.Investigation) != 0 || d.Diff == "" {
		t.Errorf("초대받은 사람이 본 것: %+v", d)
	}
	if mine, err := s.Fixes(ctx, kim, FixFilter{}); err != nil || len(mine) != 1 || !mine[0].Invited {
		t.Errorf("초대받은 사람의 목록: %+v %v", mine, err)
	}
	if ch, _ := s.Channels(ctx, kim); len(ch) != 0 {
		t.Errorf("채널이 보인다: %+v", ch)
	}
	news := func(name string, who Actor, n int) {
		t.Helper()
		d, err := s.FixDetail(ctx, who, id)
		must(err)
		total, err := s.FixNews(ctx, who)
		must(err)
		if d.News != n || total != min(n, 1) {
			t.Errorf("%s 새 글: %d (수정안 %d건), 바란 것 %d", name, d.News, total, n)
		}
	}
	news("열어 보지 않은 초대", kim, 1)
	news("초대한 사람", boss, 0)
	must(s.SeeFix(ctx, kim, id, 1<<40, 99)) // 없는 번호를 보내도 앞으로 달릴 댓글은 새 글이다
	news("열어 본 초대", kim, 0)
	want("볼 수 없는 사람의 읽음", s.SeeFix(ctx, lee, id, 0, 0), access.ErrNotFound)

	want("초대받은 사람의 초대", s.InviteFix(ctx, kim, id, lee.ID), access.ErrDenied)
	want("초대받은 사람의 버튼", s.ActFix(ctx, kim, id, "act_fix_pr"), access.ErrDenied)
	_, err = s.FixPeople(ctx, kim, id, "lee")
	want("초대받은 사람의 찾기", err, access.ErrDenied)

	// 댓글: 지금 초안의 줄에만
	talk, err := s.FixTalk(ctx, kim, id)
	must(err)
	if talk.Manage || !talk.Open || talk.Draft == "" || len(talk.Members) != 1 || !talk.Members[0].Me {
		t.Fatalf("초대받은 사람의 논의: %+v", talk)
	}
	two, zero := 2, 0
	want("옛 초안", s.CommentFix(ctx, kim, id, NewFixComment{Body: "x", Draft: "old", Line: &two}), ErrDraftChanged)
	want("머리 줄", s.CommentFix(ctx, kim, id, NewFixComment{Body: "x", Draft: talk.Draft, Line: &zero}), access.ErrInvalid)
	want("빈 글", s.CommentFix(ctx, kim, id, NewFixComment{Body: " "}), access.ErrInvalid)
	must(s.CommentFix(ctx, kim, id, NewFixComment{Body: "4Gi 로 해 주세요", Draft: talk.Draft, Line: &two}))
	must(s.CommentFix(ctx, boss, id, NewFixComment{Body: "제목을 짧게"}))
	talk, _ = s.FixTalk(ctx, boss, id)
	first, second := talk.Comments[0], talk.Comments[1]
	if first.Quote != "+  memory: 2Gi" || first.Path != "v.yaml" || first.Line == nil || first.Mine || first.Author != "kim_cheol" || !second.Mine || !talk.Manage {
		t.Fatalf("댓글: %+v", talk)
	}
	news("남이 단 댓글만", kim, 1)
	news("초대한 사람도", boss, 1)
	must(s.SeeFix(ctx, boss, id, second.ID, 0))
	must(s.SeeFix(ctx, boss, id, 0, 0)) // 뒤로 가지 않는다
	news("읽은 뒤", boss, 0)
	must(s.CommentFix(ctx, boss, id, NewFixComment{Body: "3Gi 면 됩니다", Parent: first.ID}))
	want("답글의 답글", s.CommentFix(ctx, boss, id, NewFixComment{Body: "x", Parent: first.ID + 2}), access.ErrInvalid)
	want("답글 달린 것 지우기", s.DeleteFixComment(ctx, kim, id, first.ID), access.ErrNotFound)
	want("남의 것 지우기", s.DeleteFixComment(ctx, kim, id, second.ID), access.ErrNotFound)

	// 다시 쓰기: 승인하는 사람만, 고른 것만, 이름 없이
	want("초대받은 사람의 다시 쓰기", s.ReviseFix(ctx, kim, id, []int64{first.ID}), access.ErrDenied)
	want("보통 버튼으로", s.ActFix(ctx, boss, id, FixRewriteAction), access.ErrInvalid)
	want("답글 고르기", s.ReviseFix(ctx, boss, id, []int64{first.ID + 2}), ErrPickChanged)
	want("없이", s.ReviseFix(ctx, boss, id, nil), access.ErrInvalid)
	must(s.ReviseFix(ctx, boss, id, []int64{first.ID, second.ID}))
	acts, err := s.TakeActions(ctx, Hook{ID: "h"}, 5)
	must(err)
	if len(acts) != 1 || acts[0].Action != FixRewriteAction || !strings.Contains(acts[0].Value, `답글: 3Gi 면 됩니다`) || strings.Contains(acts[0].Value, "kim_cheol") {
		t.Fatalf("넘긴 것: %+v", acts)
	}

	// 새 초안: 답을 한 번만 적고, 옛 줄 댓글은 줄 없이 인용만 남는다
	in.Diff, in.Review = "-  memory: 1Gi\n+  memory: 3Gi", &FixRewrite{Round: 1, Replies: []FixRewriteReply{{Comment: first.ID, Done: true, Text: "3Gi 로 올렸습니다"}, {Comment: second.ID, Text: "제목은 저절로 정합니다"}}}
	save()
	talk, _ = s.FixTalk(ctx, boss, id)
	if c := talk.Comments[0]; c.Line != nil || c.Quote == "" || !c.Resolved || c.Reply == nil || !c.Reply.Done || c.Reply.Round != 1 {
		t.Errorf("반영한 댓글: %+v", c)
	}
	if c := talk.Comments[1]; c.Resolved || c.Reply == nil || c.Reply.Done {
		t.Errorf("반영하지 않은 댓글: %+v", c)
	}
	news("챗봇의 답", boss, 1)
	must(s.SeeFix(ctx, boss, id, second.ID, 1))
	news("답을 읽은 뒤", boss, 0)
	must(s.ResolveFixComment(ctx, kim, id, first.ID, false))
	save() // 같은 결과가 다시 와도 사람이 연 것을 덮지 않는다
	if talk, _ = s.FixTalk(ctx, boss, id); talk.Comments[0].Resolved {
		t.Error("다시 연 댓글이 또 해결됐다")
	}

	// PR 을 올리면 읽기만, 나가면 보이지 않고 댓글은 남는다
	pr := 9
	in.State, in.PR = "pr_open", &pr
	save()
	want("PR 뒤 댓글", s.CommentFix(ctx, kim, id, NewFixComment{Body: "늦은 글"}), ErrTalkClosed)
	news("PR 뒤", kim, 0)
	want("PR 뒤 초대", s.InviteFix(ctx, boss, id, lee.ID), ErrTalkClosed)
	must(s.UninviteFix(ctx, kim, id, kim.ID))
	_, err = s.FixDetail(ctx, kim, id)
	want("나간 뒤", err, access.ErrNotFound)
	if talk, _ = s.FixTalk(ctx, boss, id); len(talk.Members) != 0 || len(talk.Comments) != 3 || talk.Open {
		t.Errorf("나간 뒤의 논의: %+v", talk)
	}
}
