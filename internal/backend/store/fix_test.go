package store

import (
	"encoding/json"
	"errors"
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
	must(s.SaveFix(ctx, Hook{ID: "h"}, old))
	od, err := s.FixDetail(ctx, boss, old.ID)
	must(err)
	if od.Channel != demo || od.Message != nil {
		t.Errorf("스레드로 본 수정안: %+v %+v", od, od.Message)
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
