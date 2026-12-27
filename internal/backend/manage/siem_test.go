package manage

import (
	"context"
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
	c.want(200, "root", "POST", "/api/v1/siem/rules/login-failures", `{"limits":{"threshold":3,"windowSeconds":600,"severity":"critical"}}`)
	c.want(400, "root", "POST", "/api/v1/siem/rules/login-failures", `{"limits":{"threshold":0,"windowSeconds":600,"severity":"high"}}`)
	c.want(200, "root", "POST", "/api/v1/siem/rules/login-failures", `{"reset":true}`)

	// 관리자 규칙: 만들고, 미리 보고, 지운다
	rule := `{"title":"설정 값 보기","actions":["configmap.value.view"],"groupBy":"actor","threshold":1,"windowSeconds":300,"severity":"high"}`
	c.want(403, "lead", "POST", "/api/v1/siem/rules", rule)
	c.want(400, "root", "POST", "/api/v1/siem/rules", `{"title":"빈 조건","groupBy":"actor","threshold":1,"windowSeconds":300,"severity":"high"}`)
	if p := c.want(200, "root", "POST", "/api/v1/siem/rules/preview", rule); p["events"] != float64(0) || p["alerts"] != float64(0) {
		t.Fatalf("미리 보기: %v", p)
	}
	if f := c.want(200, "root", "GET", "/api/v1/siem/rules/fields", ""); f["actions"] == nil || f["namespaces"] == nil {
		t.Fatalf("칸 값: %v", f)
	}
	id, _ := c.want(200, "root", "POST", "/api/v1/siem/rules", rule)["id"].(string)
	if rules := c.want(200, "root", "GET", "/api/v1/siem/rules", "")["items"].([]any); len(rules) != len(store.Rules)+1 || rules[len(rules)-1].(map[string]any)["custom"] != true {
		t.Fatalf("만든 규칙: %v", rules)
	}
	c.want(200, "root", "DELETE", "/api/v1/siem/rules/"+id, "")
	c.want(404, "root", "DELETE", "/api/v1/siem/rules/node-shell", "")

	// 규칙을 바꾼 것은 감사 기록(권한 변경 묶음)에 남는다
	items := c.want(200, "root", "GET", "/api/v1/access/audit?type=siem", "")["items"].([]any)
	if len(items) != 5 || items[0].(map[string]any)["action"] != "siem.rule.delete" {
		t.Fatalf("감사: %v", items)
	}
}

// 맨 위 영역에서 받은 권한만큼만 열린다. 경보를 보는 사람은 이벤트 검색과 규칙 변경을 못 한다.
func TestFeaturePermissions(t *testing.T) {
	c := setupWith(t, func(s *Server, st *store.Store) { s.SIEM, s.Cost = st, st })
	d := c.want(200, "root", "GET", "/directory", "")
	top := d["units"].([]any)[0].(map[string]any)
	if top["top"] != true {
		t.Fatalf("맨 위 영역: %v", top)
	}
	unit := top["id"].(string)
	lead := c.want(200, "root", "POST", "/users", `{"unit":"`+unit+`","name":"lead"}`)["id"].(string)
	if _, err := c.conn.Exec(context.Background(), `insert into access_identity values ($1, 'lead', $2)`, issuer, lead); err != nil {
		t.Fatal(err)
	}
	grant := func(p string) {
		t.Helper()
		c.want(200, "root", "POST", "/grants", `{"user":"`+lead+`","permission":"`+p+`","scope":{"unit":"`+unit+`"}}`)
	}
	c.want(403, "lead", "GET", "/audit", "")
	c.want(403, "lead", "GET", "/audit/summary", "")
	c.want(403, "lead", "GET", "/audit/questions", "")
	grant("siem.alert.view")
	c.want(200, "lead", "GET", "/api/v1/siem/alerts", "")
	c.want(200, "lead", "GET", "/api/v1/siem/rules", "")
	c.want(403, "lead", "GET", "/api/v1/siem/events", "")
	c.want(403, "lead", "POST", "/api/v1/siem/alerts/99", `{"status":"closed"}`)
	c.want(403, "lead", "POST", "/api/v1/siem/rules/node-shell", `{"enabled":false}`)
	grant("siem.alert.manage")
	c.want(404, "lead", "POST", "/api/v1/siem/alerts/99", `{"status":"closed"}`)
	grant("audit.view")
	c.want(200, "lead", "GET", "/audit", "")
	c.want(200, "lead", "GET", "/audit/summary", "")
	c.want(403, "lead", "GET", "/audit/questions", "")
	c.want(403, "lead", "GET", "/api/v1/cost/price", "")
	grant("setting.cost")
	c.want(200, "lead", "GET", "/api/v1/cost/price", "")
	c.want(403, "lead", "GET", "/clusters", "")
	if f := c.want(200, "lead", "GET", "/me", "")["features"].([]any); len(f) != 4 || f[0] != "audit.view" {
		t.Errorf("기능: %v", f)
	}
}
