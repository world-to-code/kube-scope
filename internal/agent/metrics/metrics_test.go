package metrics_test

// Tests for Sub-AC 5b: Prometheus /metrics endpoint.
//
// Test plan:
//   - TestMetricsRegistered:          all 7 metric names appear in a fresh registry
//   - TestObservationProduced:        ObservationProduced() increments counter
//   - TestEventProduced:              EventProduced() increments counter
//   - TestFlushSent:                  FlushSent() increments counter
//   - TestFlushFailed:                FlushFailed() increments counter
//   - TestRecordDropped:              RecordDropped() increments counter
//   - TestBufferUtilization:          SetBufferUtilization() sets gauge value
//   - TestInformersSynced:            SetInformersSynced() sets 0/1
//   - TestHandler:                    /metrics HTTP endpoint returns 200 with metric names
//   - TestNopReporter:                NopReporter compiles and is safe to call
//   - TestMetricsEndToEnd:            exercise every metric path through real components,
//                                     then assert text-format output contains all names
//                                     and the correct cumulative values.
//
// All tests use isolated prometheus.NewRegistry() so they do not interfere with
// each other or the default prometheus.DefaultRegisterer.

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"

	"github.com/world-to-code/kube-scope/internal/agent/buffer"
	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/agent/metrics"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
)

// ─────────────────────────────────────────────────────────────────────────────
// helpers
// ─────────────────────────────────────────────────────────────────────────────

// newRegistry returns a fresh isolated Prometheus registry for each test.
func newRegistry() *prometheus.Registry {
	return prometheus.NewRegistry()
}

// gatherText returns the full Prometheus text-format output from reg.
func gatherText(t *testing.T, reg *prometheus.Registry) string {
	t.Helper()
	mfs, err := reg.Gather()
	if err != nil {
		t.Fatalf("gather: %v", err)
	}
	var sb strings.Builder
	for _, mf := range mfs {
		for _, m := range mf.GetMetric() {
			switch mf.GetType() {
			case dto.MetricType_COUNTER:
				fmt.Fprintf(&sb, "%s %g\n", mf.GetName(), m.GetCounter().GetValue())
			case dto.MetricType_GAUGE:
				fmt.Fprintf(&sb, "%s %g\n", mf.GetName(), m.GetGauge().GetValue())
			}
		}
	}
	return sb.String()
}

// assertContains calls t.Errorf when substr is not in s.
func assertContains(t *testing.T, s, substr string) {
	t.Helper()
	if !strings.Contains(s, substr) {
		t.Errorf("expected output to contain %q, but got:\n%s", substr, s)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestMetricsRegistered — all 7 metric names are registered
// ─────────────────────────────────────────────────────────────────────────────

func TestMetricsRegistered(t *testing.T) {
	t.Parallel()

	reg := newRegistry()
	metrics.New(reg)

	mfs, err := reg.Gather()
	if err != nil {
		t.Fatalf("Gather: %v", err)
	}

	want := []string{
		"observations_produced_total",
		"events_produced_total",
		"flush_batches_sent_total",
		"flush_failures_total",
		"dropped_records_total",
		"buffer_utilization_pct",
		"informers_synced",
	}

	got := make(map[string]bool)
	for _, mf := range mfs {
		got[mf.GetName()] = true
	}

	for _, name := range want {
		if !got[name] {
			t.Errorf("metric %q not registered; registered: %v", name, got)
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Counter increment tests
// ─────────────────────────────────────────────────────────────────────────────

func TestObservationProduced(t *testing.T) {
	t.Parallel()

	reg := newRegistry()
	m := metrics.New(reg)

	m.ObservationProduced()
	m.ObservationProduced()
	m.ObservationProduced()

	out := gatherText(t, reg)
	assertContains(t, out, "observations_produced_total 3")
}

func TestEventProduced(t *testing.T) {
	t.Parallel()

	reg := newRegistry()
	m := metrics.New(reg)

	m.EventProduced()
	m.EventProduced()

	out := gatherText(t, reg)
	assertContains(t, out, "events_produced_total 2")
}

func TestFlushSent(t *testing.T) {
	t.Parallel()

	reg := newRegistry()
	m := metrics.New(reg)

	m.FlushSent()
	m.FlushSent()
	m.FlushSent()
	m.FlushSent()

	out := gatherText(t, reg)
	assertContains(t, out, "flush_batches_sent_total 4")
}

func TestFlushFailed(t *testing.T) {
	t.Parallel()

	reg := newRegistry()
	m := metrics.New(reg)

	m.FlushFailed()

	out := gatherText(t, reg)
	assertContains(t, out, "flush_failures_total 1")
}

func TestRecordDropped(t *testing.T) {
	t.Parallel()

	reg := newRegistry()
	m := metrics.New(reg)

	for i := 0; i < 5; i++ {
		m.RecordDropped()
	}

	out := gatherText(t, reg)
	assertContains(t, out, "dropped_records_total 5")
}

// ─────────────────────────────────────────────────────────────────────────────
// Gauge tests
// ─────────────────────────────────────────────────────────────────────────────

func TestBufferUtilization(t *testing.T) {
	t.Parallel()

	reg := newRegistry()
	m := metrics.New(reg)

	m.SetBufferUtilization(42.5)

	out := gatherText(t, reg)
	assertContains(t, out, "buffer_utilization_pct 42.5")
}

func TestInformersSynced_True(t *testing.T) {
	t.Parallel()

	reg := newRegistry()
	m := metrics.New(reg)

	m.SetInformersSynced(true)

	out := gatherText(t, reg)
	assertContains(t, out, "informers_synced 1")
}

func TestInformersSynced_False(t *testing.T) {
	t.Parallel()

	reg := newRegistry()
	m := metrics.New(reg)

	m.SetInformersSynced(true)
	m.SetInformersSynced(false) // transition back

	out := gatherText(t, reg)
	assertContains(t, out, "informers_synced 0")
}

// ─────────────────────────────────────────────────────────────────────────────
// TestHandler — /metrics HTTP endpoint
// ─────────────────────────────────────────────────────────────────────────────

// TestHandler verifies that metrics.Handler returns a valid Prometheus HTTP
// handler that:
//   - returns 200 OK
//   - produces text/plain content
//   - includes all registered metric names in the body
func TestHandler(t *testing.T) {
	t.Parallel()

	reg := newRegistry()
	m := metrics.New(reg)

	// Produce some values so counters appear in output.
	m.ObservationProduced()
	m.EventProduced()
	m.FlushSent()
	m.FlushFailed()
	m.RecordDropped()
	m.SetBufferUtilization(75.0)
	m.SetInformersSynced(true)

	h := metrics.Handler(reg)
	req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)

	if rr.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rr.Code)
	}

	ct := rr.Header().Get("Content-Type")
	if !strings.Contains(ct, "text/plain") {
		t.Errorf("expected text/plain content type, got %q", ct)
	}

	body, _ := io.ReadAll(rr.Body)
	s := string(body)

	wantMetrics := []string{
		"observations_produced_total",
		"events_produced_total",
		"flush_batches_sent_total",
		"flush_failures_total",
		"dropped_records_total",
		"buffer_utilization_pct",
		"informers_synced",
	}
	for _, name := range wantMetrics {
		assertContains(t, s, name)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestNopReporter — NopReporter is safe to call
// ─────────────────────────────────────────────────────────────────────────────

func TestNopReporter(t *testing.T) {
	t.Parallel()

	var r metrics.Reporter = metrics.NopReporter{}
	// All methods must be callable without panicking.
	r.ObservationProduced()
	r.EventProduced()
	r.FlushSent()
	r.FlushFailed()
	r.RecordDropped()
	r.SetBufferUtilization(50.0)
	r.SetInformersSynced(true)
	r.SetInformersSynced(false)
}

// ─────────────────────────────────────────────────────────────────────────────
// TestMetricsEndToEnd — exercise every metric path through real components
// ─────────────────────────────────────────────────────────────────────────────

// TestMetricsEndToEnd wires metrics into real component instances and drives
// each metric increment path, then verifies the text-format output contains all
// required metric names and the expected cumulative values.
//
// Components exercised:
//   - normalizer.Normalizer     → observations_produced_total
//   - normalizer.EventNormalizer → events_produced_total
//   - flusher.Flusher           → dropped_records_total, buffer_utilization_pct,
//     flush_batches_sent_total, flush_failures_total

func TestMetricsEndToEnd(t *testing.T) {
	t.Parallel()

	// ── Registry & Metrics ───────────────────────────────────────────────────
	reg := newRegistry()
	m := metrics.New(reg)

	// ── Normalizer path — observations_produced_total ────────────────────────
	// Create a simple sink that accumulates pushed observations (no-op for
	// metric verification purposes).
	obsSink := &observationSink{}
	norm := normalizer.NewNormalizer("test-cluster", obsSink).WithReporter(m)

	podGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}

	// OnAdd → observation emitted → counter = 1
	norm.OnAdd(podGVR, makePod("pod-1", "rv1"), true)
	// OnAdd → counter = 2
	norm.OnAdd(podGVR, makePod("pod-2", "rv1"), false)
	// OnUpdate with same RV → suppressed (diff-gate) → counter stays 2
	norm.OnUpdate(podGVR, makePod("pod-1", "rv1"), makePod("pod-1", "rv1"))
	// OnDelete → counter = 3
	norm.OnDelete(podGVR, makePod("pod-1", "rv1"))

	// ── EventNormalizer path — events_produced_total ─────────────────────────
	evtSink := &eventSink{}
	evtNorm := normalizer.NewEventNormalizer("test-cluster", evtSink).WithReporter(m)

	coreEventGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "events"}

	// OnAdd of a core event → events_produced_total = 1
	evtNorm.OnAdd(coreEventGVR, makeCoreEvent("evt-1", "rv1"), false)
	// OnUpdate with new RV → events_produced_total = 2
	evtNorm.OnUpdate(coreEventGVR, makeCoreEvent("evt-1", "rv1"), makeCoreEvent("evt-1", "rv2"))
	// OnUpdate with same RV → suppressed → events_produced_total stays 2
	evtNorm.OnUpdate(coreEventGVR, makeCoreEvent("evt-1", "rv2"), makeCoreEvent("evt-1", "rv2"))
	// OnDelete → no-op for events → stays 2
	evtNorm.OnDelete(coreEventGVR, makeCoreEvent("evt-1", "rv2"))

	// ── Flusher path — dropped, buffer_utilization, flush sent/failed ────────
	//
	// Strategy: create a capacity-2 buffer, push 3 records → 1 drop.
	// Then run the flusher briefly to flush: first call to a succeeding sink
	// counts as sent, second call to a failing sink counts as failed.
	//
	// We use a controlled sink that alternates success/failure.
	capacity := 2
	ringBuf := buffer.New[flusher.Record](capacity)

	sinkCtrl := &controlledSink{
		responses: []error{nil, fmt.Errorf("simulated backend error"), nil},
	}

	fakeClock := newFakeClock()
	f := flusher.New(ringBuf, sinkCtrl, flusher.Config{
		Interval:   24 * time.Hour, // timer won't fire; we'll use FlushNow
		MaxRecords: 10_000,
		MaxBytes:   10 * 1024 * 1024,
	}, fakeClock).WithReporter(m)

	// Start the flusher.
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		f.Run(ctx)
		close(done)
	}()

	// Push 3 records into a capacity-2 buffer → 1 drop.
	f.Push(makeRecord("obs-1"))
	f.Push(makeRecord("obs-2"))
	f.Push(makeRecord("obs-3")) // drops obs-1 → dropped_records_total = 1

	// Trigger flush 1 (succeeds): buffer_utilization sampled, 1 batch → sent.
	f.FlushNow()
	// Give flush goroutine time to process.
	waitSinkCalls(t, sinkCtrl, 1, 500*time.Millisecond)

	// Push one more record and trigger flush 2 (fails).
	f.Push(makeRecord("obs-4"))
	f.FlushNow()
	waitSinkCalls(t, sinkCtrl, 2, 500*time.Millisecond)

	// Push one more record and trigger flush 3 (succeeds).
	f.Push(makeRecord("obs-5"))
	f.FlushNow()
	waitSinkCalls(t, sinkCtrl, 3, 500*time.Millisecond)

	// Shutdown.
	cancel()
	<-done

	// ── informers_synced ─────────────────────────────────────────────────────
	m.SetInformersSynced(true)

	// ── Gather text output ────────────────────────────────────────────────────
	mfs, err := reg.Gather()
	if err != nil {
		t.Fatalf("Gather: %v", err)
	}
	metricMap := buildMetricMap(mfs)

	// Assert metric names all present.
	wantNames := []string{
		"observations_produced_total",
		"events_produced_total",
		"flush_batches_sent_total",
		"flush_failures_total",
		"dropped_records_total",
		"buffer_utilization_pct",
		"informers_synced",
	}
	for _, name := range wantNames {
		if _, ok := metricMap[name]; !ok {
			t.Errorf("metric %q not found in output; have: %v", name, mapKeys(metricMap))
		}
	}

	// Assert specific values.
	assertGauge(t, metricMap, "observations_produced_total", 3)
	assertGauge(t, metricMap, "events_produced_total", 2)
	assertGauge(t, metricMap, "dropped_records_total", 1)
	assertGauge(t, metricMap, "flush_batches_sent_total", 2) // flush 1 + flush 3 succeed
	assertGauge(t, metricMap, "flush_failures_total", 1)     // flush 2 fails
	assertGauge(t, metricMap, "informers_synced", 1)

	// buffer_utilization_pct must be ≥ 0 (was sampled at least once).
	if _, ok := metricMap["buffer_utilization_pct"]; !ok {
		t.Error("buffer_utilization_pct not found in output")
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Test helpers and stubs
// ─────────────────────────────────────────────────────────────────────────────

// observationSink is a no-op normalizer.ObservationSink for tests.
type observationSink struct{}

func (o *observationSink) Push(_ normalizer.ResourceObservation) {}

// eventSink is a no-op normalizer.EventSink for tests.
type eventSink struct{}

func (e *eventSink) PushEvent(_ normalizer.RuntimeEvent) {}

// controlledSink is a flusher.Sink whose responses are pre-programmed.
// SendBatch runs on the flusher goroutine while the test goroutine reads the
// call count, so both are guarded by mu.
type controlledSink struct {
	mu         sync.Mutex
	responses  []error
	calls      int
	notifyOnce sync.Once
	notify     chan struct{}
}

func (s *controlledSink) ch() chan struct{} {
	s.notifyOnce.Do(func() { s.notify = make(chan struct{}, 128) })
	return s.notify
}

func (s *controlledSink) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.calls
}

func (s *controlledSink) SendBatch(_ context.Context, _ flusher.Batch) error {
	s.mu.Lock()
	var err error
	if s.calls < len(s.responses) {
		err = s.responses[s.calls]
	}
	s.calls++
	s.mu.Unlock()
	select {
	case s.ch() <- struct{}{}:
	default:
	}
	return err
}

// waitSinkCalls blocks until the sink has been called at least n times, or
// deadline is exceeded.
func waitSinkCalls(t *testing.T, s *controlledSink, n int, deadline time.Duration) {
	t.Helper()
	timeout := time.After(deadline)
	for s.count() < n {
		select {
		case <-s.ch():
		case <-timeout:
			t.Fatalf("timeout waiting for %d sink calls (got %d)", n, s.count())
		}
	}
}

// makePod creates a minimal Pod Unstructured object.
func makePod(name, rv string) *unstructured.Unstructured {
	u := &unstructured.Unstructured{}
	u.SetAPIVersion("v1")
	u.SetKind("Pod")
	u.SetNamespace("default")
	u.SetName(name)
	u.SetUID(types.UID("uid-" + name))
	u.SetResourceVersion(rv)
	return u
}

// makeCoreEvent creates a minimal core/v1 Event Unstructured object.
func makeCoreEvent(name, rv string) *unstructured.Unstructured {
	u := &unstructured.Unstructured{
		Object: map[string]interface{}{
			"apiVersion": "v1",
			"kind":       "Event",
			"metadata": map[string]interface{}{
				"name":            name,
				"namespace":       "default",
				"uid":             "uid-" + name,
				"resourceVersion": rv,
			},
			"involvedObject": map[string]interface{}{
				"kind":      "Pod",
				"name":      "some-pod",
				"namespace": "default",
			},
			"reason":  "BackOff",
			"message": "Back-off restarting failed container",
			"type":    "Warning",
		},
	}
	return u
}

// makeRecord creates a minimal flusher.Record for testing.
func makeRecord(uid string) flusher.Record {
	return flusher.Record{
		Observation: &normalizer.ResourceObservation{
			ClusterID:      "test-cluster",
			UID:            uid,
			Kind:           "Pod",
			Name:           "pod-" + uid,
			Namespace:      "default",
			IdempotencyKey: uid + "/rv1",
		},
	}
}

// ── FakeClock for deterministic timer control ─────────────────────────────────

type fakeClock struct{}

func newFakeClock() *fakeClock { return &fakeClock{} }

func (c *fakeClock) Now() time.Time { return time.Unix(0, 0) }
func (c *fakeClock) NewTicker(d time.Duration) flusher.Ticker {
	return &fakeTicker{ch: make(chan time.Time, 1)}
}

type fakeTicker struct{ ch chan time.Time }

func (ft *fakeTicker) C() <-chan time.Time { return ft.ch }
func (ft *fakeTicker) Stop()               {}

// ── Metric map helpers ────────────────────────────────────────────────────────

// buildMetricMap gathers all metric families into a name→value map.
func buildMetricMap(mfs []*dto.MetricFamily) map[string]float64 {
	result := make(map[string]float64)
	for _, mf := range mfs {
		for _, m := range mf.GetMetric() {
			var v float64
			switch mf.GetType() {
			case dto.MetricType_COUNTER:
				v = m.GetCounter().GetValue()
			case dto.MetricType_GAUGE:
				v = m.GetGauge().GetValue()
			}
			result[mf.GetName()] = v
		}
	}
	return result
}

// assertGauge checks that metricMap[name] == want.
func assertGauge(t *testing.T, m map[string]float64, name string, want float64) {
	t.Helper()
	got, ok := m[name]
	if !ok {
		t.Errorf("metric %q not found", name)
		return
	}
	if got != want {
		t.Errorf("metric %q = %g, want %g", name, got, want)
	}
}

// mapKeys returns the sorted key set of m for diagnostic output.
func mapKeys(m map[string]float64) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	return keys
}
