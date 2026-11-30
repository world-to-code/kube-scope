// Package health implements HTTP health probe handlers and the Prometheus
// /metrics endpoint for the KubeScope agent.
//
// Three endpoints are served:
//
//   - GET /healthz  — liveness probe: always returns 200 OK while the process is
//     alive. The kubelet uses this to decide whether to restart the container.
//
//   - GET /readyz   — readiness probe: returns 200 OK only when BOTH conditions
//     hold:
//     1. All SharedInformer caches have been populated (informers synced).
//     2. The gRPC ingest stream is connected (at least one server ack received
//        on the current stream connection).
//     Returns 503 Service Unavailable otherwise, with a plain-text body
//     describing which condition is not met.
//
//   - GET /metrics  — Prometheus text-format metrics: registered via
//     RegisterMetrics or by passing a non-nil metricsHandler to
//     RegisterHandlers.
//
// Both handlers are registered on an *http.ServeMux via RegisterHandlers, which
// lets the caller compose them with any existing HTTP server. A standalone
// Handler is also available for testing or single-purpose servers.
//
// # Dependency injection
//
// SyncChecker and ConnectedChecker are pure interfaces so tests can inject any
// implementation — including the function-adapter types SyncCheckerFunc and
// ConnectedCheckerFunc — without starting real informers or gRPC connections.
//
// In production wire-up:
//
//	factory    *informer.Factory   implements SyncChecker via HasSynced()
//	client     *transport.Client   implements ConnectedChecker via Connected()
package health

import (
	"fmt"
	"net/http"
)

// ─────────────────────────────────────────────────────────────────────────────
// Checker interfaces
// ─────────────────────────────────────────────────────────────────────────────

// SyncChecker reports whether all SharedInformer caches have been populated.
//
// The real implementation is *informer.Factory.HasSynced; inject a stub in tests.
type SyncChecker interface {
	InformersSynced() bool
}

// ConnectedChecker reports whether the gRPC ingest stream is currently
// connected — i.e. has received at least one server ack on the current stream.
//
// The real implementation is *transport.Client.Connected; inject a stub in tests.
type ConnectedChecker interface {
	Connected() bool
}

// ─────────────────────────────────────────────────────────────────────────────
// Function adapters — convenience for tests and inline wire-up
// ─────────────────────────────────────────────────────────────────────────────

// SyncCheckerFunc is a func()-bool adapter for SyncChecker.
//
//	health.New(health.SyncCheckerFunc(factory.HasSynced), ...)
type SyncCheckerFunc func() bool

// InformersSynced implements SyncChecker.
func (f SyncCheckerFunc) InformersSynced() bool { return f() }

// ConnectedCheckerFunc is a func()-bool adapter for ConnectedChecker.
//
//	health.New(..., health.ConnectedCheckerFunc(client.Connected))
type ConnectedCheckerFunc func() bool

// Connected implements ConnectedChecker.
func (f ConnectedCheckerFunc) Connected() bool { return f() }

// ─────────────────────────────────────────────────────────────────────────────
// Server
// ─────────────────────────────────────────────────────────────────────────────

// Server holds the liveness, readiness, and metrics handlers.
//
// Construct with New; register on any *http.ServeMux with RegisterHandlers.
// The zero value is not usable.
type Server struct {
	sync      SyncChecker
	connected ConnectedChecker
	// metricsHandler is the optional /metrics handler.
	// nil when Prometheus metrics are not wired up.
	metricsHandler http.Handler
}

// New creates a Server.
//
//   - sync:      reports whether all SharedInformer caches are populated.
//   - connected: reports whether the gRPC ingest stream is currently healthy.
func New(sync SyncChecker, connected ConnectedChecker) *Server {
	return &Server{sync: sync, connected: connected}
}

// WithMetrics attaches a Prometheus metrics handler to the Server.
// When attached, GET /metrics is registered alongside /healthz and /readyz.
// Use metrics.Handler(reg) to produce the handler argument.
// Returns s for chaining.
func (s *Server) WithMetrics(h http.Handler) *Server {
	s.metricsHandler = h
	return s
}

// RegisterHandlers registers the liveness and readiness handlers on mux.
// When a metrics handler has been attached via WithMetrics, /metrics is also
// registered.
//
//	mux := http.NewServeMux()
//	healthSrv.RegisterHandlers(mux)
func (s *Server) RegisterHandlers(mux *http.ServeMux) {
	mux.HandleFunc("/healthz", s.livenessHandler)
	mux.HandleFunc("/readyz", s.readinessHandler)
	if s.metricsHandler != nil {
		mux.Handle("/metrics", s.metricsHandler)
	}
}

// Handler returns a self-contained http.Handler that routes /healthz, /readyz,
// and (when configured) /metrics.  Useful for testing or when no shared mux is
// available.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	s.RegisterHandlers(mux)
	return mux
}

// ─────────────────────────────────────────────────────────────────────────────
// Handler implementations
// ─────────────────────────────────────────────────────────────────────────────

// livenessHandler always returns 200 OK.
//
// Liveness only indicates that the process is running and responsive; it must
// never block or perform any external I/O that could cause spurious restarts.
func (s *Server) livenessHandler(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	fmt.Fprintln(w, "ok")
}

// readinessHandler returns 200 when both conditions are met, 503 otherwise.
//
// The check order matters for diagnostics: informer sync is reported first
// because it is always the first gating condition during agent startup.
func (s *Server) readinessHandler(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")

	if !s.sync.InformersSynced() {
		w.WriteHeader(http.StatusServiceUnavailable)
		fmt.Fprintln(w, "informers not synced")
		return
	}
	if !s.connected.Connected() {
		w.WriteHeader(http.StatusServiceUnavailable)
		fmt.Fprintln(w, "gRPC stream not connected")
		return
	}
	w.WriteHeader(http.StatusOK)
	fmt.Fprintln(w, "ok")
}
