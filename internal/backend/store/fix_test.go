package store

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

func TestFixProposals(t *testing.T) {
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
	dev, err := s.CreateUser(ctx, boss, unit, "dev")
	must(err)
	devActor := Actor{ID: dev, Name: "dev"}
	demo, err := s.CreateChannel(ctx, boss, unit, "demo 알림", "")
	must(err)
	must(s.UpdateChannel(ctx, boss, demo, "demo 알림", "", []ChannelRoute{{Source: AnySource, Matchers: []Matcher{{Label: "namespace", Op: "=", Value: "demo"}}}}))

	// 보고서 카드와, 그 스레드의 수정안 진행 글 (버튼 있음)
	origin := json.RawMessage(`{"channel":"C1","ts":"200.5","thread":"200.1"}`)
	_, err = s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Fingerprint: "200.1", Title: "조사 결과", Labels: map[string]string{"namespace": "demo"},
		Origin: json.RawMessage(`{"channel":"C1","ts":"200.1"}`)}})
	must(err)
	_, err = s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Parent: "200.1", Fingerprint: "200.5", Title: "수정안", Body: "준비됨",
		Actions: []BotAction{{ID: "act_fix_pr", Value: "f3a9c1aa00bb", Label: "PR 올리기"}}, Origin: origin}})
	must(err)

	pr := 57
	inc := int64(812)
	at := time.Now().Add(-10 * time.Minute)
	fix := FixIncoming{ID: "f3a9c1aa00bb", State: "ready", Label: "PR 을 올릴 수 있음", Kind: "config", Incident: &inc, Title: "loki 메모리 한도 1Gi → 2Gi",
		Repo: "world-to-code/homelab", Path: "apps/loki/values.yaml", Branch: "fix/f3a9c1aa00bb", Attempts: 1,
		Targets:   []FixTarget{{Kind: "StatefulSet", Namespace: "demo", Name: "loki"}, {Kind: "Bad Kind", Namespace: "demo", Name: "x"}},
		Changes:   []string{"StatefulSet demo/loki · limits.memory 1Gi → 2Gi"},
		Diff:      "-  memory: 1Gi\n+  memory: 2Gi",
		History:   []FixStep{{At: at, To: "queued", By: "kubescope:" + dev}, {At: at.Add(time.Minute), From: "checking", To: "ready", Note: "dry-run 통과"}, {At: at.Add(2 * time.Minute), From: "ready", To: "pr_open", Note: "PR 올리기", By: "U0123ABCD"}, {At: at, To: "x", By: "<script>"}},
		Place:     "200.5",
		CreatedBy: "kubescope:" + dev,
		CreatedAt: &at,
	}
	if err := s.SaveFix(ctx, Hook{Channel: demo}, fix); !errors.Is(err, access.ErrDenied) {
		t.Errorf("채널에 묶인 토큰이 넣었다: %v", err)
	}
	for _, bad := range []FixIncoming{{ID: "x", State: "ready", Kind: "config"}, {ID: "f3a9c1aa00bb", State: "Ready!", Kind: "config"},
		{ID: "f3a9c1aa00bb", State: "ready", Kind: "other"}, {ID: "f3a9c1aa00bb", State: "ready", Kind: "config", Repo: "../x"}} {
		if err := s.SaveFix(ctx, Hook{ID: "h"}, bad); !errors.Is(err, access.ErrInvalid) {
			t.Errorf("틀린 모양 %+v: %v", bad, err)
		}
	}
	must(s.SaveFix(ctx, Hook{ID: "h"}, fix))

	// 최고 관리자는 진행 글이 있는 채널로 보고, 만든 사람은 KubeScope 사용자 이름
	got, err := s.Fixes(ctx, boss, FixFilter{})
	must(err)
	if len(got) != 1 || got[0].Channel != demo || got[0].ChannelName != "demo 알림" || got[0].CreatedBy != "dev" || got[0].CreatedVia != "kubescope" ||
		len(got[0].Targets) != 1 || got[0].Diff != "" || got[0].PR != nil {
		t.Fatalf("목록: %+v", got)
	}
	// 채널을 볼 수 없는 사람은 목록에도 상세에도 없다
	if mine, _ := s.Fixes(ctx, devActor, FixFilter{}); len(mine) != 0 {
		t.Errorf("채널을 못 보는데 보인다: %+v", mine)
	}
	if _, err := s.FixDetail(ctx, devActor, fix.ID); !errors.Is(err, access.ErrNotFound) {
		t.Errorf("채널을 못 보는데 상세: %v", err)
	}
	_, err = s.pool.Exec(ctx, `insert into access_grant (permission, unit_id, user_id) values ('channel.view', $1, $2)`, unit, dev)
	must(err)
	d, err := s.FixDetail(ctx, devActor, fix.ID)
	must(err)
	if d.Diff != fix.Diff || d.Message == nil || d.Message.Fingerprint != "200.5" || len(d.Message.Actions) != 1 || len(d.History) != 4 {
		t.Fatalf("상세: %+v %+v", d, d.Message)
	}
	// 조사: 보고서 카드와 수정안을 만들기 전에 달린 상세 조사. 진행 글과 만든 뒤의 답글은 빠진다
	_, err = s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Parent: "200.1", Fingerprint: "200.3", Title: "-", Body: "상세 조사: OOMKilled"}})
	must(err)
	_, err = s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Parent: "200.1", Fingerprint: "200.7", Title: "-", Body: "바뀌는 줄"}})
	must(err)
	_, err = s.pool.Exec(ctx, `update channel_message set created_at = now() - interval '20 minutes' where fingerprint in ('200.1', '200.3', '200.5')`)
	must(err)
	d, err = s.FixDetail(ctx, devActor, fix.ID)
	must(err)
	if len(d.Investigation) != 2 || d.Investigation[0].Fingerprint != "200.1" || d.Investigation[1].Body != "상세 조사: OOMKilled" {
		t.Errorf("조사: %+v", d.Investigation)
	}
	// 누른 사람은 이름으로만 나간다 (ID 를 내보내지 않음, 모르는 모양은 버림)
	if d.History[0].By != "dev" || d.History[1].By != "" || d.History[2].By != "Slack 사용자" || d.History[3].By != "" {
		t.Errorf("기록의 누른 사람: %+v", d.History)
	}

	// 다음 상태: diff 를 다시 보내지 않아도 남고, PR 번호가 붙는다. 끝난 것은 "진행 중" 에서 빠진다
	next := fix
	next.State, next.Label, next.Diff, next.PR, next.Terminal = "merged", "병합됨", "", &pr, true
	next.History = append(next.History, FixStep{At: time.Now(), From: "pr_open", To: "merged"})
	must(s.SaveFix(ctx, Hook{ID: "h"}, next))
	d, err = s.FixDetail(ctx, boss, fix.ID)
	must(err)
	if d.Diff != fix.Diff || d.PR == nil || *d.PR != 57 || d.State != "merged" || len(d.History) != 5 {
		t.Errorf("고친 뒤: %+v", d)
	}
	if open, _ := s.Fixes(ctx, boss, FixFilter{Open: true}); len(open) != 0 {
		t.Errorf("끝난 것이 진행 중에: %+v", open)
	}
	// 나아지지 않음 (12-17): 원인 분석과 다시 고치기로 이어진 수정안. 모르는 갈래는 버리고, 뒤 상태에 분석이 빠져도 남는다
	ni := next
	ni.State, ni.Label, ni.Terminal = "not_improved", "반영했지만 나아지지 않음", false
	ni.Retro = &FixRetro{Cause: "hypothesis_wrong", CauseLabel: "원인 가설이 틀림", Summary: strings.Repeat("가", 600), Recommend: "undo",
		Evidence: []FixEvidence{{Source: "metric", Summary: "0.97 → 0.95"}, {Source: "x", Summary: " "}}, NextHypothesis: "누수", CanRework: true, ReworkLeft: 2}
	ni.Previous = []string{"a1b2c3d4e5f6", "../x", fix.ID}
	must(s.SaveFix(ctx, Hook{ID: "h"}, ni))
	rw := ni
	rw.State, rw.Terminal, rw.Retro, rw.Next = "reworked", true, nil, "ffeeddccbbaa"
	must(s.SaveFix(ctx, Hook{ID: "h"}, rw))
	d, err = s.FixDetail(ctx, boss, fix.ID)
	must(err)
	if d.Retro == nil || d.Retro.Cause != "hypothesis_wrong" || len([]rune(d.Retro.Summary)) != 500 || len(d.Retro.Evidence) != 1 || !d.Retro.CanRework ||
		d.Retro.ReworkLeft != 2 || d.Retro.NextHypothesis != "누수" || d.Next != "ffeeddccbbaa" || len(d.Previous) != 1 || d.Previous[0] != "a1b2c3d4e5f6" {
		t.Errorf("원인 분석·이어진 수정안: %+v %+v", d.Retro, d)
	}
	unknown := ni
	unknown.Retro = &FixRetro{Cause: "모름"}
	must(s.SaveFix(ctx, Hook{ID: "h"}, unknown))
	if d, _ = s.FixDetail(ctx, boss, fix.ID); d.Retro == nil || d.Retro.Cause != "hypothesis_wrong" {
		t.Errorf("모르는 갈래가 지난 분석을 지웠다: %+v", d.Retro)
	}
	if other, _ := s.Fixes(ctx, boss, FixFilter{Namespace: "shop"}); len(other) != 0 {
		t.Errorf("다른 네임스페이스로 걸렀는데: %+v", other)
	}
	if same, _ := s.Fixes(ctx, boss, FixFilter{Namespace: "demo"}); len(same) != 1 {
		t.Errorf("같은 네임스페이스로 걸렀는데: %+v", same)
	}
	// 리소스 상세: 대상 하나가 종류·네임스페이스·이름 모두 맞아야
	if mine, _ := s.Fixes(ctx, boss, FixFilter{Namespace: "demo", Kind: "StatefulSet", Name: "loki"}); len(mine) != 1 {
		t.Errorf("대상으로 걸렀는데: %+v", mine)
	}
	if other, _ := s.Fixes(ctx, boss, FixFilter{Namespace: "demo", Kind: "Deployment", Name: "loki"}); len(other) != 0 {
		t.Errorf("다른 종류로 걸렀는데: %+v", other)
	}

	// Slack 은 진행 글을 스레드 첫 글(알림)의 답글로 준다. KubeScope 에 그 알림이 없으면 같은 스레드의 보고서 카드 아래에 붙인다
	_, err = s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Fingerprint: "300.2", Thread: "300.1", Title: "조사 결과", Labels: map[string]string{"namespace": "demo"}}})
	must(err)
	if n, err := s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "bot", Parent: "300.1", Fingerprint: "300.5", Title: "수정안", Body: "검사 중"}}); err != nil || n != 1 {
		t.Fatalf("스레드 첫 글의 답글: %d %v", n, err)
	}
	var parent string
	must(s.pool.QueryRow(ctx, `select parent from channel_message where fingerprint = '300.5'`).Scan(&parent))
	if parent != "300.2" {
		t.Errorf("답글의 위 글: %q", parent)
	}
	// 진행 글이 버려진 옛 수정안도 같은 스레드의 보고서 카드가 있는 채널로 보인다 (버튼이 있는 진행 글은 없음)
	old := fix
	old.ID, old.Place, old.Thread = "ddddeeeeffff", "300.9", "300.1"
	bad := old
	bad.Slack = "c1;drop"
	if err := s.SaveFix(ctx, Hook{ID: "h"}, bad); !errors.Is(err, access.ErrInvalid) {
		t.Errorf("틀린 Slack 채널: %v", err)
	}
	// 버튼은 수정안이 직접 갖는다: 수정안 버튼 이름이고 값이 그 수정안 id 인 것만
	old.Slack = "C0123ABCD"
	old.Actions = []BotAction{{ID: "act_fix_pr", Value: old.ID, Label: "PR 올리기", Style: "primary", Confirm: &Confirm{Title: "PR 올리기", Text: "PR 로 올립니다.", OK: "확인"}},
		{ID: "act_fix_discard", Value: "f3a9c1aa00bb", Label: "다른 수정안"}, {ID: "sec_delete_pod", Value: old.ID, Label: "파드 삭제"}, {ID: "act_fix_discard", Value: old.ID, Label: "버리기"}}
	must(s.SaveFix(ctx, Hook{ID: "h"}, old))
	od, err := s.FixDetail(ctx, boss, old.ID)
	must(err)
	if od.Channel != demo || od.Message != nil || len(od.Actions) != 2 || od.Actions[0].Confirm == nil || od.Acting != nil {
		t.Fatalf("스레드로 본 수정안: %+v %+v", od, od.Message)
	}
	// 누르기: 볼 수만 있는 사람은 못 누르고, 없는 버튼은 안 되고, 같은 버튼을 바로 다시 누를 수 없다
	if err := s.ActFix(ctx, devActor, old.ID, "act_fix_pr"); !errors.Is(err, access.ErrDenied) {
		t.Errorf("볼 수만 있는데 눌렀다: %v", err)
	}
	if err := s.ActFix(ctx, boss, old.ID, "act_fix_revert"); !errors.Is(err, access.ErrInvalid) {
		t.Errorf("없는 버튼: %v", err)
	}
	must(s.ActFix(ctx, boss, old.ID, "act_fix_pr"))
	if err := s.ActFix(ctx, boss, old.ID, "act_fix_pr"); !errors.Is(err, ErrTooMany) {
		t.Errorf("두 번 누름: %v", err)
	}
	od, err = s.FixDetail(ctx, boss, old.ID)
	must(err)
	if od.Acting == nil || od.Acting.Action != "act_fix_pr" || od.Acting.Status != "asked" || od.Acting.By == "" {
		t.Errorf("처리 중 표시: %+v", od.Acting)
	}
	// 챗봇은 진행 글이 채널에 없어도 수정안이 기억하는 Slack 글로 받는다
	taken, err := s.TakeActions(ctx, Hook{ID: "h"}, 10)
	must(err)
	if len(taken) != 1 || taken[0].Action != "act_fix_pr" || taken[0].Value != old.ID ||
		string(taken[0].Origin) != `{"ts": "300.9", "thread": "300.1", "channel": "C0123ABCD"}` {
		t.Fatalf("가져간 버튼: %+v %s", taken, taken[0].Origin)
	}
	// 챗봇이 처리하고 새 상태를 보내면 버튼과 처리 중 표시가 바뀐다 (Slack 채널은 비워 보내도 남는다)
	old.State, old.Slack, old.Actions = "pr_open", "", nil
	must(s.SaveFix(ctx, Hook{ID: "h"}, old))
	od, err = s.FixDetail(ctx, boss, old.ID)
	must(err)
	if len(od.Actions) != 0 || od.Acting != nil {
		t.Errorf("처리 뒤: %+v %+v", od.Actions, od.Acting)
	}
	var kept string
	must(s.pool.QueryRow(ctx, `select slack from fix_proposal where id = $1`, old.ID).Scan(&kept))
	if kept != "C0123ABCD" {
		t.Errorf("Slack 채널이 지워졌다: %q", kept)
	}
	_, err = s.pool.Exec(ctx, `delete from fix_proposal where id = $1`, old.ID)
	must(err)

	// 진행 글이 어느 채널에도 없으면 아무도 못 본다
	lost := fix
	lost.ID, lost.Place = "aaaabbbbcccc", "999.1"
	must(s.SaveFix(ctx, Hook{ID: "h"}, lost))
	if _, err := s.FixDetail(ctx, boss, lost.ID); !errors.Is(err, access.ErrNotFound) {
		t.Errorf("진행 글 없는 수정안: %v", err)
	}

	// 보관 기간이 지나면 지운다
	_, err = s.pool.Exec(ctx, `update fix_proposal set updated_at = now() - interval '40 days'`)
	must(err)
	_, err = s.PurgeChannels(ctx, time.Now())
	must(err)
	var left int
	must(s.pool.QueryRow(ctx, `select count(*) from fix_proposal`).Scan(&left))
	if left != 0 {
		t.Errorf("정리 뒤 남은 수정안: %d", left)
	}
}

func TestFixRetroFromChatbot(t *testing.T) {
	var in FixIncoming
	raw := `{"id":"a1b2c3d4e5f6","retro":{"cause":"change_too_small","cause_label":"방향은 맞지만 모자람","summary":"s","evidence":[],
	  "recommend":"build_on","recommend_label":"더 고치기","next_hypothesis":"n","before":"b","after":"a","can_rework":true,"rework_left":1},
	  "previous":["ffeeddccbbaa"],"next":""}`
	if err := json.Unmarshal([]byte(raw), &in); err != nil {
		t.Fatal(err)
	}
	r := in.Retro
	if r == nil || r.CauseLabel != "방향은 맞지만 모자람" || r.RecommendLabel != "더 고치기" || r.NextHypothesis != "n" || !r.CanRework || r.ReworkLeft != 1 {
		t.Fatalf("받은 분석: %+v", r)
	}
	out, _ := json.Marshal(r)
	var back FixRetro
	if err := json.Unmarshal(out, &back); err != nil {
		t.Fatalf("다시 읽은 분석: %+v %v", back, err)
	}
	if back.CauseLabel != r.CauseLabel || back.ReworkLeft != 1 || !back.CanRework || back.NextHypothesis != "n" {
		t.Errorf("저장한 모양에서 다시 읽기: %+v", back)
	}
}

func TestFixReportFromChatbot(t *testing.T) {
	var in FixIncoming
	raw := `{"id":"a1b2c3d4e5f6","state":"verifying","kind":"code","report":{"subject":"Deployment demo/app","category":"backend",
	  "evidence":[{"source":"loki__error_summary","summary":"ZeroDivisionError 212회","at":"10:02"},{"source":"x","summary":" "}],
	  "frames":["app/main.py:42 get_order"],
	  "checks":[{"name":"재현 테스트","detail":"test_zero 가 실패해야 함","result":"pass"},{"name":"모름","detail":"","result":"maybe"}],
	  "verify":{"query":"sum(rate(x[5m]))","op":"<","threshold":0.01,"window":"15m","waitMinutes":20,"from":"2026-12-18T01:00:00+00:00","before":"b","after":""}}}`
	if err := json.Unmarshal([]byte(raw), &in); err != nil {
		t.Fatal(err)
	}
	if err := in.Clean(); err != nil {
		t.Fatal(err)
	}
	r := in.Report
	if r == nil || len(r.Evidence) != 1 || len(r.Checks) != 1 || r.Frames[0] != "app/main.py:42 get_order" {
		t.Fatalf("받은 report: %+v", r)
	}
	if v := r.Verify; v == nil || v.Threshold != 0.01 || v.WaitMinutes != 20 || v.From == nil || v.Before != "b" {
		t.Fatalf("판정 기준: %+v", v)
	}
	bad := FixReport{Verify: &FixVerify{Query: "x", Op: "=="}}
	if bad.clean().Verify != nil {
		t.Error("모르는 비교는 버린다")
	}
}
