package api

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/cost"
	"github.com/world-to-code/kube-scope/internal/backend/prom"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type costFake struct {
	*fakeReader
	asked string
	usage int
}

func (c *costFake) CostInput(_ context.Context, cluster string) (cost.Input, error) {
	c.asked = cluster
	return cost.Input{Price: cost.DefaultPrice(), Pods: []cost.Pod{{UID: "p1", Namespace: "shop", Name: "web", Workload: cost.Ref{Kind: "Pod", Name: "web"}, CPU: 1, Memory: 1 << 30}}}, nil
}

func (c *costFake) CostPodUIDs(context.Context, string) ([]string, error) { return []string{"p1"}, nil }

func (c *costFake) CostUsage(_ context.Context, _ string, uids []string, _ time.Time) (map[string]cost.Usage, error) {
	c.usage++
	return map[string]cost.Usage{uids[0]: {CPU: 0.5, Memory: 1 << 29}}, nil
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
	if f.asked != "default" || !rep.Price.Default || len(rep.Namespaces) != 1 || rep.Summary.Compute < 30 || rep.Summary.Unmeasured != 0 {
		t.Errorf("보고서: %+v (클러스터 %q)", rep, f.asked)
	}
	if rep.Partial || f.usage != 1 {
		t.Errorf("전부를 물었는데 일부다: %+v", rep)
	}
	// 요청량만: 사용량을 읽지 않는다
	rep = cost.Report{}
	if code := get(t, mux, "/api/v1/cost?part=requests", &rep); code != http.StatusOK || !rep.Partial || f.usage != 1 || rep.Summary.Compute < 30 {
		t.Errorf("요청량만: %d %+v", code, rep)
	}
	// 다시 열면 앞서 센 사용량을 쓴다
	if code := get(t, mux, "/api/v1/cost", &rep); code != http.StatusOK || f.usage != 1 || rep.Summary.Unmeasured != 0 {
		t.Errorf("이어 쓰기: %d 센 횟수 %d", code, f.usage)
	}
	if code := get(t, mux, "/api/v1/cost?part=x", nil); code != http.StatusBadRequest {
		t.Errorf("모르는 part: %d", code)
	}
}

// 사용량은 클러스터 전체로 한 번 읽어 함께 쓰지만, 사용량 권한이 없는 사람에게는 붙이지 않는다.
func TestCostUsageScope(t *testing.T) {
	f := &costFake{fakeReader: &fakeReader{}}
	s := New(f, "default", 7, slog.New(slog.NewTextHandler(io.Discard, nil)))
	s.now = func() time.Time { return t0 }
	report := func(sc *store.Scope) cost.Report {
		t.Helper()
		r := httptest.NewRequest(http.MethodGet, "/api/v1/cost", nil)
		v, err := s.costReport(r.WithContext(store.WithScope(r.Context(), sc)))
		if err != nil {
			t.Fatal(err)
		}
		return v.(cost.Report)
	}
	if rep := report(nil); rep.Summary.Measured != 1 {
		t.Errorf("제한 없는 사람: %+v", rep.Summary)
	}
	if rep := report(&store.Scope{}); rep.Summary.Measured != 0 || len(rep.Workloads) != 0 || f.usage != 1 {
		t.Errorf("사용량 권한이 없는 사람: %+v 센 횟수 %d", rep.Summary, f.usage)
	}
}

// Prometheus 가 느리면 p95 로 먼저 답하고, 다 읽은 뒤에는 최대로 답한다.
func TestCostRefining(t *testing.T) {
	old := peakPatience
	peakPatience = 10 * time.Millisecond
	defer func() { peakPatience = old }()
	release := make(chan struct{})
	ps := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		<-release
		_, _ = io.WriteString(w, `{"status":"success","data":{"resultType":"matrix","result":[]}}`)
	}))
	defer ps.Close()
	p, err := prom.New(ps.URL)
	if err != nil {
		t.Fatal(err)
	}
	s := New(&costFake{fakeReader: &fakeReader{}}, "default", 7, slog.New(slog.NewTextHandler(io.Discard, nil)))
	s.now = func() time.Time { return t0 }
	s.WithPrometheus(p, 48*time.Hour)
	mux := http.NewServeMux()
	s.Routes(mux)
	var rep cost.Report
	if code := get(t, mux, "/api/v1/cost", &rep); code != http.StatusOK || !rep.Refining || rep.Basis.Kind != "p95" || rep.Summary.Measured != 1 {
		t.Fatalf("읽는 중: %d %+v", code, rep)
	}
	close(release)
	for range 100 {
		rep = cost.Report{}
		get(t, mux, "/api/v1/cost", &rep)
		if !rep.Refining {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if rep.Refining || rep.Basis.Kind != "peak" {
		t.Errorf("다 읽은 뒤: %+v", rep.Basis)
	}
}
