// Package health_test contains unit tests for the HTTP health probe handlers.
//
// Test plan:
//
//   - TestLiveness_AlwaysOK:              /healthz returns 200 regardless of sync/connected state.
//   - TestReadiness_BothReady:            /readyz returns 200 when synced AND connected.
//   - TestReadiness_NotSynced:            /readyz returns 503 when informers are not synced.
//   - TestReadiness_NotConnected:         /readyz returns 503 when gRPC stream is not connected.
//   - TestReadiness_NeitherSyncedNorConnected: /readyz returns 503 with "informers not synced" body.
//   - TestReadiness_BodyContent:          response body matches expected text for each state.
//   - TestFuncAdapters:                   SyncCheckerFunc and ConnectedCheckerFunc delegate correctly.
//   - TestLiveness_ContentType:           /healthz sets Content-Type: text/plain.
//   - TestReadiness_ContentType:          /readyz sets Content-Type: text/plain.
//   - TestRegisterHandlers:               handlers are reachable on a shared ServeMux.
//
// All tests are self-contained (no network, no goroutines, no real clock).
// Sync and connection state are injected via function-adapter stubs.
package health_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/agent/health"
)

// ─────────────────────────────────────────────────────────────────────────────
// helpers
// ─────────────────────────────────────────────────────────────────────────────

// newServer constructs a health.Server whose SyncChecker returns synced and
// whose ConnectedChecker returns connected.
func newServer(synced, connected bool) *health.Server {
	return health.New(
		health.SyncCheckerFunc(func() bool { return synced }),
		health.ConnectedCheckerFunc(func() bool { return connected }),
	)
}

// get issues a GET request to path on the server's Handler and returns the
// recorded response.
func get(srv *health.Server, path string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	rw := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rw, req)
	return rw
}

// ─────────────────────────────────────────────────────────────────────────────
// Liveness tests
// ─────────────────────────────────────────────────────────────────────────────

// TestLiveness_AlwaysOK verifies that /healthz returns 200 regardless of the
// sync and connected state.  The liveness probe must never gate on external
// state so that a temporarily disconnected agent is not restarted by kubelet.
func TestLiveness_AlwaysOK(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name      string
		synced    bool
		connected bool
	}{
		{"synced and connected", true, true},
		{"not synced, not connected", false, false},
		{"synced but not connected", true, false},
		{"connected but not synced", false, true},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			rw := get(newServer(tc.synced, tc.connected), "/healthz")
			if rw.Code != http.StatusOK {
				t.Errorf("/healthz: got %d, want %d (synced=%v connected=%v)",
					rw.Code, http.StatusOK, tc.synced, tc.connected)
			}
		})
	}
}

// TestLiveness_ContentType verifies the Content-Type header on /healthz.
func TestLiveness_ContentType(t *testing.T) {
	t.Parallel()
	rw := get(newServer(false, false), "/healthz")
	ct := rw.Header().Get("Content-Type")
	if !strings.HasPrefix(ct, "text/plain") {
		t.Errorf("/healthz Content-Type = %q, want text/plain prefix", ct)
	}
}

// TestLiveness_Body verifies /healthz returns "ok\n".
func TestLiveness_Body(t *testing.T) {
	t.Parallel()
	rw := get(newServer(true, true), "/healthz")
	body := rw.Body.String()
	if !strings.Contains(body, "ok") {
		t.Errorf("/healthz body = %q, want to contain \"ok\"", body)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Readiness tests
// ─────────────────────────────────────────────────────────────────────────────

// TestReadiness_BothReady verifies /readyz returns 200 when informers are
// synced AND the gRPC stream is connected.
func TestReadiness_BothReady(t *testing.T) {
	t.Parallel()
	rw := get(newServer(true, true), "/readyz")
	if rw.Code != http.StatusOK {
		t.Errorf("/readyz (synced=true connected=true): got %d, want %d",
			rw.Code, http.StatusOK)
	}
}

// TestReadiness_NotSynced verifies /readyz returns 503 when informers are not
// yet synced, even when the gRPC stream is connected.
func TestReadiness_NotSynced(t *testing.T) {
	t.Parallel()
	rw := get(newServer(false, true), "/readyz")
	if rw.Code != http.StatusServiceUnavailable {
		t.Errorf("/readyz (synced=false connected=true): got %d, want %d",
			rw.Code, http.StatusServiceUnavailable)
	}
}

// TestReadiness_NotConnected verifies /readyz returns 503 when informers are
// synced but the gRPC stream is not connected.
func TestReadiness_NotConnected(t *testing.T) {
	t.Parallel()
	rw := get(newServer(true, false), "/readyz")
	if rw.Code != http.StatusServiceUnavailable {
		t.Errorf("/readyz (synced=true connected=false): got %d, want %d",
			rw.Code, http.StatusServiceUnavailable)
	}
}

// TestReadiness_NeitherSyncedNorConnected verifies /readyz returns 503 with
// the "informers not synced" message (checked first) when both conditions fail.
func TestReadiness_NeitherSyncedNorConnected(t *testing.T) {
	t.Parallel()
	rw := get(newServer(false, false), "/readyz")
	if rw.Code != http.StatusServiceUnavailable {
		t.Errorf("/readyz (synced=false connected=false): got %d, want %d",
			rw.Code, http.StatusServiceUnavailable)
	}
	body := rw.Body.String()
	if !strings.Contains(body, "informers not synced") {
		t.Errorf("/readyz body = %q, want to contain \"informers not synced\"", body)
	}
}

// TestReadiness_ContentType verifies the Content-Type header on /readyz.
func TestReadiness_ContentType(t *testing.T) {
	t.Parallel()
	rw := get(newServer(true, true), "/readyz")
	ct := rw.Header().Get("Content-Type")
	if !strings.HasPrefix(ct, "text/plain") {
		t.Errorf("/readyz Content-Type = %q, want text/plain prefix", ct)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Response body content tests
// ─────────────────────────────────────────────────────────────────────────────

// TestReadiness_BodyContent verifies the plain-text body for each state
// transition so that log-aggregators and human operators get clear diagnostics.
func TestReadiness_BodyContent(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name      string
		synced    bool
		connected bool
		wantCode  int
		wantBody  string // substring that must appear in the body
	}{
		{
			name:      "ok",
			synced:    true,
			connected: true,
			wantCode:  http.StatusOK,
			wantBody:  "ok",
		},
		{
			name:      "informers not synced",
			synced:    false,
			connected: true,
			wantCode:  http.StatusServiceUnavailable,
			wantBody:  "informers not synced",
		},
		{
			name:      "gRPC not connected",
			synced:    true,
			connected: false,
			wantCode:  http.StatusServiceUnavailable,
			wantBody:  "gRPC stream not connected",
		},
		{
			name:      "neither ready (reports sync first)",
			synced:    false,
			connected: false,
			wantCode:  http.StatusServiceUnavailable,
			wantBody:  "informers not synced",
		},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			rw := get(newServer(tc.synced, tc.connected), "/readyz")
			if rw.Code != tc.wantCode {
				t.Errorf("status code: got %d, want %d", rw.Code, tc.wantCode)
			}
			body := rw.Body.String()
			if !strings.Contains(body, tc.wantBody) {
				t.Errorf("body = %q, want to contain %q", body, tc.wantBody)
			}
		})
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Function adapter tests
// ─────────────────────────────────────────────────────────────────────────────

// TestFuncAdapters verifies that SyncCheckerFunc and ConnectedCheckerFunc
// correctly delegate to their underlying functions.
func TestFuncAdapters(t *testing.T) {
	t.Parallel()

	t.Run("SyncCheckerFunc true", func(t *testing.T) {
		t.Parallel()
		sc := health.SyncCheckerFunc(func() bool { return true })
		if !sc.InformersSynced() {
			t.Error("SyncCheckerFunc(true).InformersSynced() = false, want true")
		}
	})

	t.Run("SyncCheckerFunc false", func(t *testing.T) {
		t.Parallel()
		sc := health.SyncCheckerFunc(func() bool { return false })
		if sc.InformersSynced() {
			t.Error("SyncCheckerFunc(false).InformersSynced() = true, want false")
		}
	})

	t.Run("ConnectedCheckerFunc true", func(t *testing.T) {
		t.Parallel()
		cc := health.ConnectedCheckerFunc(func() bool { return true })
		if !cc.Connected() {
			t.Error("ConnectedCheckerFunc(true).Connected() = false, want true")
		}
	})

	t.Run("ConnectedCheckerFunc false", func(t *testing.T) {
		t.Parallel()
		cc := health.ConnectedCheckerFunc(func() bool { return false })
		if cc.Connected() {
			t.Error("ConnectedCheckerFunc(false).Connected() = true, want false")
		}
	})
}

// ─────────────────────────────────────────────────────────────────────────────
// RegisterHandlers test
// ─────────────────────────────────────────────────────────────────────────────

// TestRegisterHandlers verifies that RegisterHandlers makes both endpoints
// reachable on a shared http.ServeMux alongside other routes.
func TestRegisterHandlers(t *testing.T) {
	t.Parallel()

	mux := http.NewServeMux()
	mux.HandleFunc("/other", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	})

	srv := newServer(true, true)
	srv.RegisterHandlers(mux)

	for _, path := range []string{"/healthz", "/readyz"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		rw := httptest.NewRecorder()
		mux.ServeHTTP(rw, req)
		if rw.Code != http.StatusOK {
			t.Errorf("RegisterHandlers: %s returned %d, want 200", path, rw.Code)
		}
	}

	// Ensure unrelated routes are unaffected.
	req := httptest.NewRequest(http.MethodGet, "/other", nil)
	rw := httptest.NewRecorder()
	mux.ServeHTTP(rw, req)
	if rw.Code != http.StatusTeapot {
		t.Errorf("/other returned %d, want 418", rw.Code)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// WithMetrics test
// ─────────────────────────────────────────────────────────────────────────────

// TestWithMetrics verifies that WithMetrics registers /metrics on the mux and
// that it responds, while /healthz and /readyz remain functional.
func TestWithMetrics(t *testing.T) {
	t.Parallel()

	// A minimal handler that returns 200 with a simple body.
	metricsHandler := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		w.WriteHeader(http.StatusOK)
		fmt.Fprintln(w, "# HELP test_metric a test counter")
	})

	srv := newServer(true, true).WithMetrics(metricsHandler)

	for _, tc := range []struct {
		path     string
		wantCode int
	}{
		{"/healthz", http.StatusOK},
		{"/readyz", http.StatusOK},
		{"/metrics", http.StatusOK},
	} {
		req := httptest.NewRequest(http.MethodGet, tc.path, nil)
		rw := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rw, req)
		if rw.Code != tc.wantCode {
			t.Errorf("WithMetrics %s: got %d, want %d", tc.path, rw.Code, tc.wantCode)
		}
	}
}

// TestRegisterHandlers_WithMetrics verifies that RegisterHandlers also wires
// /metrics on a shared mux when WithMetrics has been called.
func TestRegisterHandlers_WithMetrics(t *testing.T) {
	t.Parallel()

	metricsHandler := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})

	mux := http.NewServeMux()
	srv := newServer(true, true).WithMetrics(metricsHandler)
	srv.RegisterHandlers(mux)

	req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	rw := httptest.NewRecorder()
	mux.ServeHTTP(rw, req)
	if rw.Code != http.StatusOK {
		t.Errorf("RegisterHandlers /metrics: got %d, want 200", rw.Code)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// State transition test
// ─────────────────────────────────────────────────────────────────────────────

// TestReadiness_StateTransitions simulates the typical agent lifecycle:
//
//  1. Startup: informers not synced, gRPC not connected → 503
//  2. After sync: informers synced, gRPC not yet connected → 503
//  3. After first gRPC ack: informers synced, gRPC connected → 200
//  4. gRPC stream drops briefly: still 200 within DisconnectGrace (TestReadyGrace covers the timeout)
//  5. Reconnect: informers synced, gRPC connected → 200
//
// The injected state is updated via a pointer so a single health.Server
// instance sees all transitions.
func TestReadiness_StateTransitions(t *testing.T) {
	t.Parallel()

	var synced, connected bool

	srv := health.New(
		health.SyncCheckerFunc(func() bool { return synced }),
		health.ConnectedCheckerFunc(func() bool { return connected }),
	)

	step := func(name string, s, c bool, wantCode int) {
		t.Helper()
		synced = s
		connected = c
		rw := get(srv, "/readyz")
		if rw.Code != wantCode {
			t.Errorf("%s: /readyz = %d, want %d", name, rw.Code, wantCode)
		}
	}

	step("1. startup", false, false, http.StatusServiceUnavailable)
	step("2. informers synced, gRPC pending", true, false, http.StatusServiceUnavailable)
	step("3. fully ready", true, true, http.StatusOK)
	step("4. gRPC stream dropped briefly", true, false, http.StatusOK)
	step("5. gRPC reconnected", true, true, http.StatusOK)
}
