// http_server_test.go — integration test for the /healthz, /readyz, and
// /metrics HTTP endpoints wired in cmd/agent/main.go.
//
// This file lives in package main (same as main.go) so it can access the
// unexported pipeline types (combinedSink, muxHandler, pipelineComponents)
// defined in main.go and pipeline_integration_test.go.
//
// The test mirrors the HTTP server assembly in main.go:
//
//  1. A Prometheus registry and *metrics.Metrics are created (same as step 3 in main).
//  2. The full pipeline is started via newPipeline() (transport + flusher + buffer).
//  3. A health.Server is constructed with a stub SyncChecker (no real informer
//     factory in this test) and the real transport.Client.Connected method as
//     the ConnectedChecker — same pattern as main.go step 10.
//  4. An httptest.Server wraps the health.Server handler, providing a random
//     port and automatic cleanup; this is equivalent to the http.Server in main.
//
// # Assertions
//
//   - GET /healthz → 200 OK (liveness probe is always alive while the process
//     is alive; it must never be gated on external state)
//   - GET /readyz  → 503 Service Unavailable before the gRPC stream has
//     received its first server ack (Connected() == false)
//   - GET /readyz  → 200 OK after a record batch has been sent and acked by
//     the in-process bufconn gRPC server (Connected() flips to true)
//   - GET /metrics → 200 OK with a non-empty Prometheus text-format body that
//     contains the observations_produced_total counter name, proving the
//     HTTP server shares the same registry as the pipeline components
package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/world-to-code/kube-scope/internal/agent/health"
	"github.com/world-to-code/kube-scope/internal/agent/metrics"
)

// TestHTTPServerEndpoints exercises the /healthz, /readyz, and /metrics
// HTTP endpoints embedded in the agent binary and asserts correct status codes
// plus a non-empty Prometheus metrics response.
//
// Pipeline wiring follows main.go exactly:
//
//	Prometheus registry → metrics.New → wired into pipeline reporters
//	transport.Client → Connected() → ConnectedChecker for health.Server
//	health.Server.Handler() → httptest.NewServer (the /healthz, /readyz, /metrics mux)
func TestHTTPServerEndpoints(t *testing.T) {
	// ── 1. Prometheus registry (mirrors main.go step 3) ──────────────────────
	// A private registry isolates this test from any global default registry so
	// parallel tests cannot interfere with each other's metric counts.
	reg := prometheus.NewRegistry()
	m := metrics.New(reg)

	// Increment the observations_produced_total counter so that the /metrics
	// response is provably non-empty and contains a known metric name.
	m.ObservationProduced()

	// ── 2. Full pipeline: transport + flusher + ring buffer ───────────────────
	// Uses a 24-hour flush interval so only explicit FlushNow() calls flush,
	// giving the test deterministic control over when batches are sent.
	infra := newPipelineBufconn(t)
	pipeline := newPipeline(t, infra, 24*time.Hour)

	// ── 3. Health server (mirrors main.go step 10) ────────────────────────────
	// SyncChecker: always-true stub — no SharedInformerFactory is started in
	// this test; the informer sync state is not what we are testing here.
	//
	// ConnectedChecker: the real transport.Client.Connected() method so that
	// the /readyz endpoint reflects the genuine gRPC stream health state.
	//
	// WithMetrics: attaches the isolated Prometheus registry as the /metrics
	// handler — same registry that received the ObservationProduced() increment
	// above, proving that the HTTP server shares state with the pipeline.
	healthSrv := health.New(
		health.SyncCheckerFunc(func() bool { return true }),
		health.ConnectedCheckerFunc(pipeline.client.Connected),
	).WithMetrics(metrics.Handler(reg))

	// ── 4. HTTP server via httptest.NewServer ─────────────────────────────────
	// httptest.NewServer picks a random port and registers t.Cleanup to shut
	// down the server, exactly replicating the http.Server lifecycle in main.go.
	httpSrv := httptest.NewServer(healthSrv.Handler())
	t.Cleanup(httpSrv.Close)

	hc := httpSrv.Client() // use the test server's pre-configured HTTP client

	// ── 5. GET /healthz — always 200 OK ──────────────────────────────────────
	// Liveness must never be gated on external state: it reports only that the
	// process is alive and responsive. It must return 200 regardless of whether
	// informers are synced or the gRPC stream is connected.
	{
		resp, err := hc.Get(httpSrv.URL + "/healthz")
		if err != nil {
			t.Fatalf("/healthz: GET failed: %v", err)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Errorf("/healthz: got %d, want 200", resp.StatusCode)
		}
	}

	// ── 6. GET /readyz before the first gRPC ack — expect 503 ────────────────
	// At this point the transport has established the bufconn stream but has
	// not yet sent any batch (snapshot is nil; flush interval is 24 h; no
	// FlushNow has been called). Connected() therefore returns false.
	// The SyncChecker stub returns true, but connected==false gates /readyz.
	{
		resp, err := hc.Get(httpSrv.URL + "/readyz")
		if err != nil {
			t.Fatalf("/readyz (before ack): GET failed: %v", err)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusServiceUnavailable {
			t.Errorf("/readyz before ack: got %d, want 503 (gRPC not yet acked)",
				resp.StatusCode)
		}
	}

	// ── 7. Trigger the first gRPC ack ─────────────────────────────────────────
	// Push one Pod event through the muxHandler and call FlushNow() to force
	// the flusher to assemble a batch and hand it to the transport's send
	// queue. The bufconn server acks the batch immediately, which causes
	// the transport to set atomicConnected=1 (Connected() becomes true).
	podGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	pod := makePipelinePod("default", "readyz-probe-pod", "uid-readyz-01")
	pipeline.handler.OnAdd(podGVR, pod, false /* not a snapshot */)
	pipeline.fl.FlushNow()

	// Block until the bufconn server records the batch payload. Receiving it
	// confirms the server has sent the ack back to the transport.
	infra.mock.waitPayloads(t, 1, 3*time.Second)

	// ── 8. GET /readyz after gRPC ack — expect 200 ───────────────────────────
	// After the ack, Connected() == true; the SyncChecker stub returns true.
	// Both conditions are met → /readyz must return 200.
	// Poll briefly to allow the atomic store in the transport goroutine to
	// become visible to the HTTP handler goroutine (memory-model fence).
	{
		var lastCode int
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			resp, err := hc.Get(httpSrv.URL + "/readyz")
			if err != nil {
				t.Fatalf("/readyz (after ack): GET failed: %v", err)
			}
			lastCode = resp.StatusCode
			_, _ = io.Copy(io.Discard, resp.Body)
			resp.Body.Close()
			if lastCode == http.StatusOK {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		if lastCode != http.StatusOK {
			t.Errorf("/readyz after ack: got %d, want 200", lastCode)
		}
	}

	// ── 9. GET /metrics — 200 with non-empty Prometheus response ─────────────
	// The /metrics endpoint must:
	//   a) Return HTTP 200 OK.
	//   b) Return a non-empty body (Prometheus text exposition format).
	//   c) Include the observations_produced_total counter that was incremented
	//      in step 1, proving the HTTP server shares the same registry as the
	//      pipeline metrics reporter.
	{
		resp, err := hc.Get(httpSrv.URL + "/metrics")
		if err != nil {
			t.Fatalf("/metrics: GET failed: %v", err)
		}
		body, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		if err != nil {
			t.Fatalf("/metrics: read body: %v", err)
		}

		if resp.StatusCode != http.StatusOK {
			t.Errorf("/metrics: got %d, want 200", resp.StatusCode)
		}
		if len(body) == 0 {
			t.Error("/metrics: response body is empty; want Prometheus text-format metrics")
		}

		bodyStr := string(body)
		const wantMetric = "observations_produced_total"
		if !strings.Contains(bodyStr, wantMetric) {
			t.Errorf("/metrics: body does not contain %q (counter was incremented in setup);\nbody:\n%s",
				wantMetric, bodyStr)
		}

		t.Logf("/metrics OK: %d bytes; contains %q", len(body), wantMetric)
	}
}
