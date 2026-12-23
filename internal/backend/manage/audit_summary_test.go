package manage

import (
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestAuditSummaryRoute(t *testing.T) {
	c := setupWith(t, func(*Server, *store.Store) {})
	c.want(403, "lead", "GET", "/api/v1/access/audit/summary", "")
	c.want(400, "root", "GET", "/api/v1/access/audit/summary?from=yesterday", "")
	c.want(400, "root", "GET", "/api/v1/access/audit/summary?from="+time.Now().Add(-200*24*time.Hour).UTC().Format(time.RFC3339), "")
	sum := c.want(200, "root", "GET", "/api/v1/access/audit/summary?from="+time.Now().Add(-7*24*time.Hour).UTC().Format(time.RFC3339), "")
	if sum["bucketSeconds"] != float64(86400) || len(sum["types"].([]any)) != len(store.AuditSummaryTypes) {
		t.Fatalf("요약: %v", sum)
	}
}
