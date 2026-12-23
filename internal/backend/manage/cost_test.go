package manage

import (
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestCostPriceRoutes(t *testing.T) {
	c := setupWith(t, func(s *Server, st *store.Store) { s.Cost, s.Cluster = st, "default" })
	c.want(403, "lead", "GET", "/api/v1/cost/price", "")
	c.want(403, "lead", "PUT", "/api/v1/cost/price", `{"mode":"rate","currency":"USD","cpuHour":1}`)
	if p := c.want(200, "root", "GET", "/api/v1/cost/price", ""); p["default"] != true || p["currency"] != "USD" {
		t.Fatalf("기본 단가: %v", p)
	}
	c.want(400, "root", "PUT", "/api/v1/cost/price", `{"mode":"node","currency":"KRW"}`)
	c.want(400, "root", "PUT", "/api/v1/cost/price", `{"mode":"rate","currency":"EUR","cpuHour":1}`)
	c.want(404, "root", "PUT", "/api/v1/cost/price?cluster=east", `{"mode":"rate","currency":"USD","cpuHour":1}`)
	p := c.want(200, "root", "PUT", "/api/v1/cost/price", `{"mode":"node","currency":"KRW","nodeMonth":150000}`)
	if p["default"] != false || p["nodeMonth"] != float64(150000) || p["mode"] != "node" {
		t.Fatalf("저장한 단가: %v", p)
	}
	if p := c.want(200, "root", "GET", "/api/v1/cost/price", ""); p["nodeMonth"] != float64(150000) {
		t.Fatalf("다시 읽기: %v", p)
	}
	// 단가를 바꾼 것은 감사 기록(클러스터 묶음)에 남는다
	items := c.want(200, "root", "GET", "/api/v1/access/audit?type=cluster", "")["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["action"] != "cost.price.update" {
		t.Fatalf("감사: %v", items)
	}
}
