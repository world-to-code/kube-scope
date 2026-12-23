package store

import (
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"
)

func TestSIEM(t *testing.T) {
	s, ctx := open(t)
	// 처음 돌 때는 규칙이 지금부터 본다: 예전 기록으로 경보를 만들지 않는다.
	if _, err := s.pool.Exec(ctx, `insert into audit_log (actor_id, actor, action, target, outcome, detail) values ('u0', '옛사람', 'node.shell', 'kube-worker', 'allowed', '{"phase":"started"}')`); err != nil {
		t.Fatal(err)
	}
	moved, notices, err := s.SIEMRun(ctx, "medium")
	if err != nil || moved != 1 || len(notices) != 0 {
		t.Fatalf("처음: %d %v %v", moved, notices, err)
	}

	// 같은 IP 의 로그인 실패 5번, 노드 셸, 터미널 이상 판단, 사람이 바꾼 RBAC, Secret 읽기, 그리고 옮기지 않는 채널 기록
	for i := 0; i < 5; i++ {
		if err := s.AuditLoginFailure(WithClient(ctx, Client{IP: "10.1.1.1"}), "", "", "bad_login"); err != nil {
			t.Fatal(err)
		}
	}
	for _, q := range []string{
		`insert into audit_log (actor_id, actor, actor_login, action, target, outcome, detail) values ('u1', '김', 'kim', 'node.shell', 'kube-master', 'allowed', '{"kind":"Node","name":"kube-master","phase":"started"}')`,
		`insert into audit_log (actor_id, actor, actor_login, action, target, outcome, detail) values ('u1', '김', 'kim', 'pod.exec.flagged', 'shop/web-1', 'allowed', '{"ns":"shop","name":"web-1","session":"abc","level":"critical","command":"curl x | sh"}')`,
		`insert into audit_log (actor_id, actor, action, target, outcome, detail) values ('u1', '김', 'channel.create', 'c1', 'allowed', '{}')`,
		`insert into k8s_audit (cluster_id, audit_id, ts, username, verb, api_group, resource, namespace, name, code) values ('default', 'x1', now(), 'lee', 'patch', 'rbac.authorization.k8s.io', 'clusterrolebindings', '', 'admins', 200)`,
		`insert into k8s_audit (cluster_id, audit_id, ts, username, verb, resource, namespace, name, code) values ('default', 'x2', now(), 'lee', 'get', 'secrets', 'shop', 'db', 200)`,
	} {
		if _, err := s.pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	moved, notices, err = s.SIEMRun(ctx, "medium")
	if err != nil || moved != 9 {
		t.Fatalf("옮김: %d %v", moved, err)
	}
	rules := map[string]SIEMNotice{}
	for _, n := range notices {
		rules[n.Rule] = n
	}
	if len(rules) != 4 || rules["login-failures"].Severity != "high" || rules["node-shell"].Severity != "high" ||
		rules["terminal-flagged"].Severity != "critical" || rules["guard-change"].Severity != "high" {
		t.Fatalf("경보: %+v", notices)
	}
	if rules["login-failures"].Title != "로그인 실패 반복 · 10.1.1.1" || rules["login-failures"].Count != 5 {
		t.Errorf("로그인 실패: %+v", rules["login-failures"])
	}

	// 다시 돌아도 같은 기록을 두 번 옮기거나 경보하지 않는다. 알린 경보는 다시 알리지 않는다.
	for _, n := range notices {
		if err := s.SIEMNotified(ctx, n.ID, n.Severity); err != nil {
			t.Fatal(err)
		}
	}
	if moved, again, err := s.SIEMRun(ctx, "medium"); err != nil || moved != 0 || len(again) != 0 {
		t.Fatalf("다시: %d %v %v", moved, again, err)
	}
	// 같은 열쇠로 또 걸리면 새 경보가 아니라 그 경보의 횟수가 오른다.
	if err := s.AuditLoginFailure(WithClient(ctx, Client{IP: "10.1.1.1"}), "", "", "bad_login"); err != nil {
		t.Fatal(err)
	}
	if _, again, err := s.SIEMRun(ctx, "medium"); err != nil || len(again) != 0 {
		t.Fatalf("같은 열쇠: %v %v", again, err)
	}
	alerts, err := s.SIEMAlerts(ctx, AlertFilter{Status: "active", Limit: 10})
	// 업무 시간 밖 바꿈은 테스트를 도는 시각에 따라 걸리므로 세지 않는다
	alerts = slices.DeleteFunc(alerts, func(a SIEMAlert) bool { return a.Rule == "off-hours-change" })
	if err != nil || len(alerts) != 4 {
		t.Fatalf("경보 목록: %d %v", len(alerts), err)
	}
	var login SIEMAlert
	for _, a := range alerts {
		if a.Rule == "login-failures" {
			login = a
		}
	}
	if login.Count != 6 {
		t.Errorf("횟수: %d", login.Count)
	}
	a, ev, err := s.SIEMAlertDetail(ctx, login.ID)
	if err != nil || len(ev) != 6 || ev[0].Action != "login.failed" || ev[0].SourceIP != "10.1.1.1" || ev[0].Category != "auth" || a.Status != "open" {
		t.Fatalf("근거: %+v %v", ev, err)
	}

	// 보안 이벤트 찾기: 원천, 심각도(그 이상), 검색어
	k8s, err := s.SecurityEvents(ctx, SecurityFilter{Source: "k8s-audit", Limit: 10})
	if err != nil || len(k8s) != 2 || k8s[0].Action != "secrets.get" || k8s[0].Category != "read" || k8s[0].ActorKind != "user" || k8s[1].Severity != "high" {
		t.Fatalf("API 서버 감사: %+v %v", k8s, err)
	}
	high, err := s.SecurityEvents(ctx, SecurityFilter{Severity: "high", Limit: 10})
	if err != nil || len(high) != 4 { // 옛 노드 셸, 새 노드 셸, 이상 판단(critical), RBAC 변경
		t.Fatalf("high 이상: %d %v", len(high), err)
	}
	found, err := s.SecurityEvents(ctx, SecurityFilter{Query: "curl", Limit: 10})
	if err != nil || len(found) != 1 || found[0].Namespace != "shop" || found[0].Name != "web-1" {
		t.Fatalf("검색: %+v %v", found, err)
	}

	// 닫으면 감사 기록에 남고, 다시 걸리면 새 경보가 열린다.
	who := Actor{ID: "u9", Name: "관리자"}
	if closed, err := s.SetSIEMAlert(ctx, who, login.ID, "closed", "시험 계정"); err != nil || closed.Status != "closed" || closed.HandledBy != "관리자" {
		t.Fatalf("닫기: %+v %v", closed, err)
	}
	if _, err := s.SetSIEMAlert(ctx, who, login.ID, "open", ""); err != ErrNotFound {
		t.Errorf("닫힌 경보는 다시 열지 않는다: %v", err)
	}
	var audited int
	if err := s.pool.QueryRow(ctx, `select count(*) from audit_log where action = 'siem.alert.closed' and target = $1`, fmt.Sprint(login.ID)).Scan(&audited); err != nil || audited != 1 {
		t.Errorf("감사 기록: %d %v", audited, err)
	}
	for i := 0; i < 5; i++ {
		if err := s.AuditLoginFailure(WithClient(ctx, Client{IP: "10.1.1.1"}), "", "", "bad_login"); err != nil {
			t.Fatal(err)
		}
	}
	if _, again, err := s.SIEMRun(ctx, "medium"); err != nil || len(again) != 1 || again[0].ID == login.ID {
		t.Fatalf("닫은 뒤 다시: %+v %v", again, err)
	}

	// 끈 규칙은 돌지 않는다. 다시 켜면 그때부터 본다.
	if err := s.SetSIEMRule(ctx, who, "node-shell", RuleUpdate{Enabled: ptr(false)}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.pool.Exec(ctx, `insert into audit_log (actor_id, actor, action, target, outcome, detail) values ('u1', '김', 'node.shell', 'kube-gpu', 'allowed', '{"phase":"started"}')`); err != nil {
		t.Fatal(err)
	}
	if _, again, err := s.SIEMRun(ctx, "medium"); err != nil || len(again) != 0 {
		t.Fatalf("끈 규칙: %+v %v", again, err)
	}
	if err := s.SetSIEMRule(ctx, who, "node-shell", RuleUpdate{Enabled: ptr(true)}); err != nil {
		t.Fatal(err)
	}
	if _, again, err := s.SIEMRun(ctx, "medium"); err != nil || len(again) != 0 {
		t.Fatalf("다시 켠 규칙은 그 뒤만 본다: %+v %v", again, err)
	}
	st, err := s.SIEMRules(ctx)
	if err != nil || len(st) != len(Rules) {
		t.Fatalf("규칙: %v", err)
	}
	for _, r := range st {
		if r.ID == "node-shell" && (!r.Enabled || r.Recent != 1) {
			t.Errorf("노드 셸 규칙: %+v", r)
		}
	}
	sum, err := s.SIEMSummaryCounts(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var open, acked, hi, events, denied int
	if err := s.pool.QueryRow(ctx, `select
  count(*) filter (where status = 'open'), count(*) filter (where status = 'ack'),
  count(*) filter (where status <> 'closed' and severity in ('high', 'critical')),
  (select count(*) from security_event), (select count(*) from security_event where outcome = 'denied')
from siem_alert`).Scan(&open, &acked, &hi, &events, &denied); err != nil {
		t.Fatal(err)
	}
	if sum != (SIEMSummary{Open: open, Acked: acked, High: hi, Events: events, Denied: denied}) || sum.Events == 0 || sum.Open+sum.Acked == 0 {
		t.Errorf("요약: %+v (기대 %d %d %d %d %d)", sum, open, acked, hi, events, denied)
	}
	if err := s.SetSIEMRule(ctx, who, "nope", RuleUpdate{Enabled: ptr(true)}); err != ErrNotFound {
		t.Errorf("없는 규칙: %v", err)
	}

	// 보존 기간이 지난 보안 이벤트는 지운다.
	if n, err := s.PurgeSIEM(ctx, time.Now().Add(time.Hour)); err != nil || n == 0 {
		t.Fatalf("정리: %d %v", n, err)
	}
}

func TestSIEMIncoming(t *testing.T) {
	in := SIEMIncoming(SIEMNotice{ID: 7, Rule: "node-shell", Title: "노드 셸 · kube-master", Severity: "high", Actor: "kim", Count: 1}, "https://ks.example/")
	if in.Source != "siem" || in.Fingerprint != "siem/7" || in.Severity != "critical" || in.Status != "firing" || in.Labels["rule"] != "node-shell" ||
		len(in.Links) != 1 || in.Links[0].URL != "https://ks.example/siem?alert=7" {
		t.Fatalf("%+v", in)
	}
	if r := SIEMIncoming(SIEMNotice{ID: 7, Severity: "medium", Resolved: true}, ""); r.Status != "resolved" || r.Severity != "warning" || len(r.Links) != 0 {
		t.Fatalf("해결: %+v", r)
	}
}

func ptr[T any](v T) *T { return &v }

func TestSIEMCustomRules(t *testing.T) {
	s, ctx := open(t)
	who := Actor{ID: "root", Name: "관리자"}
	if _, _, err := s.SIEMRun(ctx, "medium"); err != nil {
		t.Fatal(err)
	}
	fail := func(ip string, n int) {
		for i := 0; i < n; i++ {
			if err := s.AuditLoginFailure(WithClient(ctx, Client{IP: ip}), "", "", "bad_login"); err != nil {
				t.Fatal(err)
			}
		}
	}

	// 기본 규칙의 기준을 바꾼다: 로그인 실패 3번이면 경보, 심각도는 치명
	if err := s.SetSIEMRule(ctx, who, "login-failures", RuleUpdate{Limits: &RuleLimits{Threshold: 3, WindowSeconds: 600, Severity: "critical"}}); err != nil {
		t.Fatal(err)
	}
	fail("10.2.2.2", 3)
	_, notices, err := s.SIEMRun(ctx, "medium")
	if err != nil || len(notices) != 1 || notices[0].Rule != "login-failures" || notices[0].Severity != "critical" {
		t.Fatalf("바꾼 기준: %+v %v", notices, err)
	}
	if err := s.SetSIEMRule(ctx, who, "login-failures", RuleUpdate{Limits: &RuleLimits{Threshold: 0, WindowSeconds: 600, Severity: "high"}}); err != ErrInvalidRule {
		t.Errorf("0번 기준: %v", err)
	}
	if err := s.SetSIEMRule(ctx, who, "login-failures", RuleUpdate{Def: &RuleDef{Title: "x", GroupBy: "actor", Actions: []string{"a"}}}); err != ErrInvalidRule {
		t.Errorf("기본 규칙의 조건은 못 바꾼다: %v", err)
	}
	st, err := s.SIEMRules(ctx)
	if err != nil || !st[0].Changed || st[0].Threshold != 3 || st[0].Base == nil || st[0].Base.Threshold != 5 || st[0].UpdatedBy != "관리자" {
		t.Fatalf("바꾼 규칙: %+v %v", st[0], err)
	}
	if err := s.SetSIEMRule(ctx, who, "login-failures", RuleUpdate{Reset: true}); err != nil {
		t.Fatal(err)
	}
	if st, _ := s.SIEMRules(ctx); st[0].Changed || st[0].Threshold != 5 || st[0].Severity != "high" {
		t.Errorf("되돌림: %+v", st[0])
	}

	// 조건이 하나도 없거나 이상한 값은 받지 않는다
	for _, d := range []RuleDef{
		{Title: "빈 조건", GroupBy: "actor"},
		{Title: "묶음 없음", Actions: []string{"channel.*"}},
		{Title: "이상한 원천", GroupBy: "actor", Sources: []string{"nope"}},
		{Title: "가운데 별", GroupBy: "actor", Actions: []string{"a*b"}},
		{Title: "", GroupBy: "actor", Actions: []string{"channel.*"}},
	} {
		if _, err := s.CreateSIEMRule(ctx, who, d, RuleLimits{Threshold: 1, WindowSeconds: 60, Severity: "high"}); err != ErrInvalidRule {
			t.Errorf("%s: %v", d.Title, err)
		}
	}

	// shop 의 ConfigMap 값을 사람이 보면 바로 경보하는 규칙. 값은 인자로 넘어가므로 따옴표가 섞여도 된다.
	def := RuleDef{Title: "shop 설정 값 보기", Description: "사람이 shop 의 ConfigMap 값을 봄", Actions: []string{"configmap.value.view*", "it's*"},
		ActorKinds: []string{"user"}, Outcomes: []string{"allowed"}, Namespaces: []string{"shop"}, GroupBy: "actor"}
	limits := RuleLimits{Threshold: 1, WindowSeconds: 300, Severity: "high"}
	id, err := s.CreateSIEMRule(ctx, who, def, limits)
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`insert into audit_log (actor_id, actor, action, target, outcome, detail) values ('u1', '김', 'configmap.value.view', 'shop/db', 'allowed', '{"namespace":"shop","name":"db","key":"url"}')`,
		`insert into audit_log (actor_id, actor, action, target, outcome, detail) values ('u1', '김', 'configmap.value.view', 'pay/db', 'allowed', '{"namespace":"pay","name":"db","key":"url"}')`,
		`insert into audit_log (actor_id, actor, action, target, outcome, detail) values ('u1', '김', 'configmap.value.edit', 'shop/db', 'allowed', '{"namespace":"shop","name":"db","key":"url"}')`,
	} {
		if _, err := s.pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	_, notices, err = s.SIEMRun(ctx, "medium")
	if err != nil {
		t.Fatal(err)
	}
	var got []SIEMNotice
	for _, n := range notices {
		if n.Rule == id {
			got = append(got, n)
		}
	}
	if len(got) != 1 || got[0].Title != "shop 설정 값 보기 · 김" || got[0].Severity != "high" {
		t.Fatalf("만든 규칙: %+v (모두 %+v)", got, notices)
	}
	p, err := s.PreviewSIEMRule(ctx, def, limits)
	if err != nil || p.Events != 1 || p.Keys != 1 || p.Alerts != 1 || len(p.Sample) != 1 || p.Sample[0] != "김" {
		t.Fatalf("미리 보기: %+v %v", p, err)
	}
	if f, err := s.SIEMRuleFields(ctx); err != nil || !slices.Contains(f.Actions, "configmap.value.view") || !slices.Contains(f.Namespaces, "shop") {
		t.Errorf("칸 값: %+v %v", f, err)
	}
	if p, err := s.PreviewSIEMRule(ctx, def, RuleLimits{Threshold: 2, WindowSeconds: 300, Severity: "high"}); err != nil || p.Alerts != 0 {
		t.Fatalf("2번 기준 미리 보기: %+v %v", p, err)
	}

	// 조건을 바꾸면 그때부터 본다. 끄고 켜기, 지우기
	def.Title = "shop 설정 값 보기 (바꿈)"
	if err := s.SetSIEMRule(ctx, who, id, RuleUpdate{Def: &def, Limits: &RuleLimits{Threshold: 2, WindowSeconds: 600, Severity: "medium"}}); err != nil {
		t.Fatal(err)
	}
	st, err = s.SIEMRules(ctx)
	if err != nil || len(st) != len(Rules)+1 {
		t.Fatalf("규칙 수: %d %v", len(st), err)
	}
	last := st[len(st)-1]
	if last.ID != id || !last.Custom || last.Title != "shop 설정 값 보기 (바꿈)" || last.Threshold != 2 || last.Window != 600 || last.Recent != 1 || last.Def == nil {
		t.Errorf("바꾼 규칙: %+v", last)
	}
	if err := s.SetSIEMRule(ctx, who, id, RuleUpdate{Limits: &RuleLimits{Threshold: 2, WindowSeconds: 600, Severity: ""}}); err != ErrInvalidRule {
		t.Errorf("만든 규칙은 심각도가 있어야: %v", err)
	}
	if err := s.DeleteSIEMRule(ctx, who, "node-shell"); err != ErrNotFound {
		t.Errorf("기본 규칙은 못 지운다: %v", err)
	}
	if err := s.DeleteSIEMRule(ctx, who, id); err != nil {
		t.Fatal(err)
	}
	if err := s.SetSIEMRule(ctx, who, id, RuleUpdate{Enabled: ptr(true)}); err != ErrNotFound {
		t.Errorf("지운 규칙: %v", err)
	}
	var audited int
	if err := s.pool.QueryRow(ctx, `select count(*) from audit_log where action like 'siem.rule.%'`).Scan(&audited); err != nil || audited != 5 {
		t.Errorf("감사 기록: %d %v", audited, err)
	}
}

func TestSIEMSettings(t *testing.T) {
	s, ctx := open(t)
	who := Actor{Name: "root"}
	got, err := s.SIEMSettingsWith(ctx, "medium")
	if err != nil || got.NotifyMin != "" || got.Default != "medium" {
		t.Fatalf("처음: %+v %v", got, err)
	}
	if err := s.SetSIEMNotifyMin(ctx, who, "loud"); !errors.Is(err, ErrInvalidRule) {
		t.Fatalf("잘못된 심각도: %v", err)
	}
	if err := s.SetSIEMNotifyMin(ctx, who, "high"); err != nil {
		t.Fatal(err)
	}
	got, _ = s.SIEMSettingsWith(ctx, "medium")
	if got.NotifyMin != "high" || got.UpdatedBy != "root" || got.UpdatedAt == nil {
		t.Fatalf("바꾼 뒤: %+v", got)
	}
	// 기본값으로 돌리기
	if err := s.SetSIEMNotifyMin(ctx, who, ""); err != nil {
		t.Fatal(err)
	}
	if got, _ = s.SIEMSettingsWith(ctx, "low"); got.NotifyMin != "" || got.Default != "low" {
		t.Fatalf("되돌린 뒤: %+v", got)
	}
	var audited int
	if err := s.pool.QueryRow(ctx, `select count(*) from audit_log where action = 'siem.setting.update'`).Scan(&audited); err != nil || audited != 2 {
		t.Fatalf("감사 기록: %d %v", audited, err)
	}
}

func TestSIEMAlertPosts(t *testing.T) {
	s, ctx := open(t)
	if posts, err := s.SIEMAlertPosts(ctx, 7); err != nil || len(posts) != 0 {
		t.Fatalf("없을 때: %+v %v", posts, err)
	}
	var unit, ch string
	if _, err := s.pool.Exec(ctx, `insert into access_unit (name) values ('전체') on conflict do nothing`); err != nil {
		t.Fatal(err)
	}
	if err := s.pool.QueryRow(ctx, `select id::text from access_unit where parent_id is null`).Scan(&unit); err != nil {
		t.Fatal(err)
	}
	if err := s.pool.QueryRow(ctx, `insert into channel (unit_id, name, created_by) values ($1, '보안 알림', 'root') returning id::text`, unit).Scan(&ch); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`insert into channel_message (channel_id, source, kind, fingerprint, status, title) values ('` + ch + `', 'siem', 'alert', 'siem/7', 'firing', '노드 셸')`,
		`insert into channel_message (channel_id, source, kind, fingerprint, status, title) values (null, 'siem', 'alert', 'siem/7', 'firing', '노드 셸')`,
		`insert into channel_message (channel_id, source, kind, fingerprint, status, title) values ('` + ch + `', 'siem', 'alert', 'siem/70', 'firing', '다른 경보')`,
	} {
		if _, err := s.pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	posts, err := s.SIEMAlertPosts(ctx, 7)
	if err != nil || len(posts) != 1 || posts[0].Channel != ch || posts[0].ChannelName != "보안 알림" || posts[0].Status != "firing" || posts[0].Message == 0 {
		t.Fatalf("채널 글: %+v %v", posts, err)
	}
}
