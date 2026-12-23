package store

import (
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
	if err := s.SetSIEMRule(ctx, who, "node-shell", false); err != nil {
		t.Fatal(err)
	}
	if _, err := s.pool.Exec(ctx, `insert into audit_log (actor_id, actor, action, target, outcome, detail) values ('u1', '김', 'node.shell', 'kube-gpu', 'allowed', '{"phase":"started"}')`); err != nil {
		t.Fatal(err)
	}
	if _, again, err := s.SIEMRun(ctx, "medium"); err != nil || len(again) != 0 {
		t.Fatalf("끈 규칙: %+v %v", again, err)
	}
	if err := s.SetSIEMRule(ctx, who, "node-shell", true); err != nil {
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
	if err := s.SetSIEMRule(ctx, who, "nope", true); err != ErrNotFound {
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
