package api

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/cost"
)

type costFake struct {
	*fakeReader
	asked string
}

func (c *costFake) CostInput(_ context.Context, cluster string, _ time.Time) (cost.Input, error) {
	c.asked = cluster
	return cost.Input{Price: cost.DefaultPrice(), Pods: []cost.Pod{{Namespace: "shop", Name: "web", Workload: cost.Ref{Kind: "Pod", Name: "web"}, CPU: 1, Memory: 1 << 30}}}, nil
}

func TestCostReport(t *testing.T) {
	// 저장소가 비용 재료를 주지 않으면 404
	_, h := newTestServer(&fakeReader{})
	if code := get(t, h, "/api/v1/cost", nil); code != http.StatusNotFound {
		t.Fatalf("비용 없는 저장소: %d", code)
	}

	f := &costFake{fakeReader: &fakeReader{}}
	s := New(f, "default", 7, slog.New(slog.NewTextHandler(io.Discard, nil)))
	s.now = func() time.Time { return t0 }
	mux := http.NewServeMux()
	s.Routes(mux)
	var rep cost.Report
	if code := get(t, mux, "/api/v1/cost", &rep); code != http.StatusOK {
		t.Fatalf("상태 %d", code)
	}
	if f.asked != "default" || !rep.Price.Default || len(rep.Namespaces) != 1 || rep.Summary.Compute < 30 || rep.Summary.Unmeasured != 1 {
		t.Errorf("보고서: %+v (클러스터 %q)", rep, f.asked)
	}
}
