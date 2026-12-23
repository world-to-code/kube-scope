package store

import "testing"

func TestAnswerLabels(t *testing.T) {
	in := map[string]string{"k": "v"}
	if got := answerLabels(in, nil); got["tools"] != "" || got["k"] != "v" {
		t.Fatalf("실행 내역 없음: %v", got)
	}
	run := &Run{Tools: []RunTool{{Tool: "get_node_usage", Status: "ok"}, {Tool: "list_pods", Status: "ok"}, {Tool: "get_node_usage", Status: "ok"}, {Tool: "loki__search_logs", Status: "denied"}}}
	got := answerLabels(in, run)
	if got["tools"] != "get_node_usage,list_pods" || got["k"] != "v" {
		t.Fatalf("도구: %v", got)
	}
	if _, ok := in["tools"]; ok {
		t.Fatal("들어온 라벨을 고침")
	}
	if got := answerLabels(nil, &Run{Tools: []RunTool{{Tool: "x", Status: "denied"}}}); got != nil {
		t.Fatalf("막힌 것만: %v", got)
	}
}
