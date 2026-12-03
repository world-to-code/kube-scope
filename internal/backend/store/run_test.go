package store

import (
	"encoding/json"
	"testing"
)

func TestQuestionAudit(t *testing.T) {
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

	// 기타 알림에 묻는다 (최고 관리자). 감사 기록에 질문 번호가 붙는다.
	id, err := s.Ask(ctx, boss, UnsortedChannel, "", "demo-app 왜 재시작해?", nil)
	must(err)
	// 챗봇의 자리표시 답(실행 내역 없음), 마지막 답(실행 내역), 같은 답을 다시 보냄 → 실행 내역은 하나
	run, err := ParseRun(json.RawMessage(`{"result":"answer","seconds":12.5,"cost_usd":0.0123,"llm_calls":3,"tool_calls":2,"model":"m","stopped_by":"done",
	  "tools":[{"tool":"k8s__get_events","args":{"namespace":"demo"},"status":"ok","ms":80},{"tool":"loki__search_logs","args":{"namespace":"kube-system"},"status":"denied","ms":0}],
	  "denied":["loki__search_logs"],"unknown":1}`))
	must(err)
	_, err = s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "answer", ReplyTo: id, Fingerprint: "k1", Title: "확인하고 있습니다."}})
	must(err)
	for range 2 {
		_, err = s.Deliver(ctx, []Incoming{{Source: "chatops", Kind: "answer", ReplyTo: id, Fingerprint: "k1", Title: "재시작 없음", Run: run}})
		must(err)
	}
	// 질문 토큰으로 부른 KubeScope 도구
	must(s.AuditTool(ctx, Actor{ID: boss.ID, Name: boss.Name, Login: QuestionLogin(id)}, "list_resources", map[string]any{"namespace": "demo"}, "allowed"))

	items, err := s.QuestionAudits(ctx, QuestionFilter{Limit: 10})
	must(err)
	if len(items) != 1 {
		t.Fatalf("질문 %d개", len(items))
	}
	q := items[0]
	if q.Question != id || q.Text != "demo-app 왜 재시작해?" || q.Actor != boss.Name || q.Outcome != "allowed" || q.AnsweredAt == nil || q.MCPCalls != 1 {
		t.Fatalf("질문 감사 %+v", q)
	}
	if q.Run == nil || q.Run.CostUSD != 0.0123 || q.Run.LLMCalls != 3 || len(q.Run.Tools) != 2 || q.Run.Tools[1].Status != "denied" || q.Run.Denied[0] != "loki__search_logs" {
		t.Fatalf("실행 내역 %+v", q.Run)
	}
	var answers int
	must(s.pool.QueryRow(ctx, `select count(*) from audit_log where action = 'chatbot.answer'`).Scan(&answers))
	if answers != 1 {
		t.Fatalf("실행 내역 기록 %d개", answers)
	}
	// 검색과 감사 종류
	if items, err = s.QuestionAudits(ctx, QuestionFilter{Query: "재시작", Limit: 10}); err != nil || len(items) != 1 {
		t.Fatalf("검색 %d %v", len(items), err)
	}
	if items, err = s.QuestionAudits(ctx, QuestionFilter{Query: "없는 말", Limit: 10}); err != nil || len(items) != 0 {
		t.Fatalf("검색 %d %v", len(items), err)
	}
	entries, err := s.Audit(ctx, AuditFilter{Type: "chatbot", Limit: 10})
	must(err)
	if len(entries) != 2 || entries[0].Action != "chatbot.answer" || entries[0].ActorLogin != QuestionLogin(id) {
		t.Fatalf("챗봇 감사 %+v", entries)
	}
	if entries, err = s.Audit(ctx, AuditFilter{Type: "mcp", Limit: 10}); err != nil || len(entries) != 1 {
		t.Fatalf("MCP 감사 %d %v", len(entries), err)
	}
	// 너무 큰 실행 내역은 받지 않는다
	if _, err := ParseRun(make(json.RawMessage, runMax+1)); err == nil {
		t.Fatal("큰 실행 내역을 받았다")
	}
}
