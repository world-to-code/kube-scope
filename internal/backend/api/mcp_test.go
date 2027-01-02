package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type toolLog struct {
	calls []string
	fail  bool
}

func (l *toolLog) AuditTool(_ context.Context, who store.Actor, tool string, args map[string]any, outcome string) error {
	if l.fail {
		return context.DeadlineExceeded
	}
	raw, _ := json.Marshal(args)
	l.calls = append(l.calls, who.ID+" "+tool+" "+outcome+" "+string(raw))
	return nil
}

func mcpServer(t *testing.T, kinds ...string) (*Server, http.Handler, *toolLog) {
	t.Helper()
	s, _ := newTestServer(&fakeReader{rows: sample().Rows, scoped: true})
	l := &toolLog{}
	s.Tools, s.PublicURL = l, "https://ks.example"
	s.Authz = &fixedScope{scope: scopeOf(t, kinds...)}
	mux := http.NewServeMux()
	s.Routes(mux)
	return s, mux, l
}

func rpc(t *testing.T, h http.Handler, body string) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(body))
	req = req.WithContext(auth.WithTokenActor(req.Context(), store.Actor{ID: "bot", Name: "bot"}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var out map[string]any
	if rec.Body.Len() > 0 {
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("JSON 이 아니다: %s", rec.Body.String())
		}
	}
	return rec.Code, out
}

func toolText(t *testing.T, out map[string]any) (string, bool) {
	t.Helper()
	res, _ := out["result"].(map[string]any)
	content, _ := res["content"].([]any)
	if len(content) != 1 {
		t.Fatalf("content: %v", out)
	}
	text, _ := content[0].(map[string]any)["text"].(string)
	isErr, _ := res["isError"].(bool)
	return text, isErr
}

func TestMCPHandshakeAndTools(t *testing.T) {
	_, h, _ := mcpServer(t, "Pod")
	code, out := rpc(t, h, `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}`)
	res, _ := out["result"].(map[string]any)
	if code != 200 || res["protocolVersion"] != "2025-03-26" {
		t.Fatalf("initialize: %d %v", code, out)
	}
	if code, _ := rpc(t, h, `{"jsonrpc":"2.0","method":"notifications/initialized"}`); code != http.StatusAccepted {
		t.Errorf("알림: %d", code)
	}
	_, out = rpc(t, h, `{"jsonrpc":"2.0","id":"a","method":"tools/list"}`)
	tools, _ := out["result"].(map[string]any)["tools"].([]any)
	var names []string
	for _, v := range tools {
		tool := v.(map[string]any)
		names = append(names, tool["name"].(string))
		if tool["annotations"].(map[string]any)["readOnlyHint"] != true {
			t.Errorf("%s: 읽기 전용 표시가 없다", tool["name"])
		}
	}
	if strings.Join(names, ",") != "find_resources,resource_state,recent_changes,cause_chain,current_problems,rollouts,incidents,incident_evidence" {
		t.Errorf("도구: %v", names)
	}
	if _, out := rpc(t, h, `{"jsonrpc":"2.0","id":2,"method":"resources/list"}`); out["error"].(map[string]any)["code"] != float64(-32601) {
		t.Errorf("없는 메서드: %v", out)
	}
	if _, out := rpc(t, h, `[{"jsonrpc":"2.0","id":2,"method":"ping"}]`); out["error"] == nil {
		t.Errorf("묶음 요청을 받았다: %v", out)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/mcp", nil))
	if rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("GET: %d", rec.Code)
	}
}

// 도구는 토큰 주인의 범위로 거르고, 이름으로 찾고, 화면 링크를 붙이고, 호출마다 감사 기록을 남긴다.
func TestMCPToolsUseScopeAndAudit(t *testing.T) {
	_, h, l := mcpServer(t, "Pod")
	_, out := rpc(t, h, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"find_resources","arguments":{"namespace":"demo"}}}`)
	text, isErr := toolText(t, out)
	if isErr || !strings.Contains(text, `"web-1-b"`) || strings.Contains(text, `"Deployment"`) {
		t.Fatalf("Pod 만 보여야 한다: %s", text)
	}
	if !strings.Contains(text, `https://ks.example/inspect/p2`) {
		t.Errorf("링크가 없다: %s", text)
	}

	_, out = rpc(t, h, `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"resource_state","arguments":{"kind":"Pod","namespace":"demo","name":"web-1-b"}}}`)
	if text, isErr := toolText(t, out); isErr || !strings.Contains(text, `"uid":"p2"`) {
		t.Errorf("이름으로 찾기: %s", text)
	}
	// 범위 밖: 있는지조차 알려 주지 않는다
	_, out = rpc(t, h, `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"resource_state","arguments":{"kind":"Deployment","namespace":"demo","name":"web"}}}`)
	if text, isErr := toolText(t, out); !isErr || strings.Contains(text, "degraded") {
		t.Errorf("범위 밖 리소스: %v %s", isErr, text)
	}
	_, out = rpc(t, h, `{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"resource_state","arguments":{"uid":"d1"}}}`)
	if text, isErr := toolText(t, out); !isErr || strings.Contains(text, "degraded") {
		t.Errorf("범위 밖 uid: %v %s", isErr, text)
	}
	want := []string{
		`bot find_resources allowed {"namespace":"demo"}`,
		`bot resource_state allowed {"kind":"Pod","name":"web-1-b","namespace":"demo"}`,
		`bot resource_state denied {"kind":"Deployment","name":"web","namespace":"demo"}`,
		`bot resource_state denied {"uid":"d1"}`,
	}
	if strings.Join(l.calls, "\n") != strings.Join(want, "\n") {
		t.Errorf("감사 기록:\n%s", strings.Join(l.calls, "\n"))
	}

	// 감사 기록을 남기지 못하면 결과를 주지 않는다
	l.fail = true
	_, out = rpc(t, h, `{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"find_resources","arguments":{}}}`)
	if text, isErr := toolText(t, out); !isErr || strings.Contains(text, "web") {
		t.Errorf("감사 실패에도 결과를 줬다: %s", text)
	}
}

func TestMCPSameNameInSeveralNamespacesAsksWhich(t *testing.T) {
	rows := sample().Rows
	for _, r := range rows {
		if r.UID == "p2" {
			r.UID, r.Namespace = "p2-shop", "shop"
			rows = append(rows, r)
			break
		}
	}
	s, _ := newTestServer(&fakeReader{rows: rows, scoped: true})
	s.Tools, s.Authz = &toolLog{}, &fixedScope{scope: scopeOf(t, "Pod")}
	mux := http.NewServeMux()
	s.Routes(mux)
	_, out := rpc(t, mux, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"resource_state","arguments":{"kind":"Pod","name":"web-1-b"}}}`)
	if text, isErr := toolText(t, out); !isErr || !strings.Contains(text, "demo, shop") {
		t.Errorf("어느 네임스페이스인지 되물어야 한다: %s", text)
	}
	_, out = rpc(t, mux, `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"resource_state","arguments":{"kind":"Pod","name":"web-1-b","namespace":"shop"}}}`)
	if text, isErr := toolText(t, out); isErr || !strings.Contains(text, `"uid":"p2-shop"`) {
		t.Errorf("네임스페이스를 주면 그것이어야 한다: %s", text)
	}
}

func TestMCPAuditsBadArgumentsAsFailedNotDenied(t *testing.T) {
	_, h, l := mcpServer(t, "Pod")
	_, out := rpc(t, h, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"find_resources","arguments":{"at":"어제"}}}`)
	if _, isErr := toolText(t, out); !isErr {
		t.Fatal("잘못된 시각은 오류여야 한다")
	}
	if want := `bot find_resources allowed {"at":"어제","phase":"failed"}`; len(l.calls) != 1 || l.calls[0] != want {
		t.Errorf("감사 기록 %q", l.calls)
	}
}

func TestFitResultStaysValidJSON(t *testing.T) {
	if got := fitResult(map[string]any{"a": 1}); got != `{"a":1}` {
		t.Errorf("짧은 결과는 그대로: %s", got)
	}
	items := make([]map[string]any, 3000)
	for i := range items {
		items[i] = map[string]any{"name": fmt.Sprintf("pod-%d", i), "message": strings.Repeat("가", 300)}
	}
	var got struct {
		Truncated string
		Result    struct {
			Total int
			Items []struct{ Name string }
		}
	}
	text := fitResult(map[string]any{"total": 3000, "items": items})
	if err := json.Unmarshal([]byte(text), &got); err != nil || len(text) > mcpResultMax {
		t.Fatalf("상한 안의 JSON 이어야 한다: %d바이트 %v", len(text), err)
	}
	if got.Truncated == "" || got.Result.Total != 3000 || len(got.Result.Items) != 50 || got.Result.Items[0].Name != "pod-0" {
		t.Errorf("줄인 결과 %q %d %d개", got.Truncated, got.Result.Total, len(got.Result.Items))
	}
}

func TestMCPOffWithoutAuditor(t *testing.T) {
	_, h := newTestServer(&fakeReader{rows: sample().Rows})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(`{}`)))
	if rec.Code != http.StatusNotFound {
		t.Errorf("감사 기록 없이 열렸다: %d", rec.Code)
	}
}
