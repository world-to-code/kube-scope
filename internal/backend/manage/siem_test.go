package manage

import (
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestSIEMRoutes(t *testing.T) {
	c := setupWith(t, func(s *Server, st *store.Store) { s.SIEM = st })
	c.want(403, "lead", "GET", "/api/v1/siem/alerts", "")
	c.want(403, "lead", "GET", "/api/v1/siem/events", "")
	c.want(403, "lead", "GET", "/api/v1/siem/summary", "")
	if sum := c.want(200, "root", "GET", "/api/v1/siem/summary", ""); sum["open"] != float64(0) || sum["high"] != float64(0) || sum["events"] != float64(0) {
		t.Fatalf("요약: %v", sum)
	}
	c.want(400, "root", "GET", "/api/v1/siem/alerts?status=gone", "")
	c.want(400, "root", "GET", "/api/v1/siem/events?severity=huge", "")
	if out := c.want(200, "root", "GET", "/api/v1/siem/alerts?status=active", ""); len(out["items"].([]any)) != 0 {
		t.Fatalf("경보: %v", out)
	}
	rules := c.want(200, "root", "GET", "/api/v1/siem/rules", "")["items"].([]any)
	if len(rules) != len(store.Rules) || rules[0].(map[string]any)["id"] != "login-failures" || rules[0].(map[string]any)["enabled"] != true {
		t.Fatalf("규칙: %v", rules)
	}
	c.want(200, "root", "POST", "/api/v1/siem/rules/node-shell", `{"enabled":false}`)
	c.want(404, "root", "POST", "/api/v1/siem/rules/nope", `{"enabled":false}`)
	c.want(400, "root", "POST", "/api/v1/siem/rules/node-shell", `{}`)
	c.want(404, "root", "GET", "/api/v1/siem/alerts/99", "")
	c.want(404, "root", "POST", "/api/v1/siem/alerts/99", `{"status":"closed"}`)
	c.want(400, "root", "POST", "/api/v1/siem/alerts/99", `{"status":"gone"}`)
	// 규칙을 바꾼 것은 감사 기록(권한 변경 묶음)에 남는다
	items := c.want(200, "root", "GET", "/api/v1/access/audit?type=siem", "")["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["action"] != "siem.rule.update" {
		t.Fatalf("감사: %v", items)
	}
}
