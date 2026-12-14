// Package metrics defines and registers all Prometheus counters and gauges for
// the KubeScope agent, and exposes the /metrics HTTP handler.
//
// # Metrics exposed (docs/early-design/AGENT.md §10)
//
//   - observations_produced_total   — Counter: ResourceObservation records emitted by the
//     diff-gate normalizer (OnAdd/OnUpdate/OnDelete paths that pass the gate).
//   - events_produced_total         — Counter: RuntimeEvent records emitted by the event
//     normalizer for both core/v1 and events.k8s.io/v1 sources.
//   - flush_batches_sent_total      — Counter: batches successfully delivered to the backend
//     sink (each gRPC message / SendBatch call that returned nil).
//   - flush_failures_total          — Counter: batches that failed delivery (SendBatch
//     returned a non-nil error).
//   - dropped_records_total         — Counter: records silently evicted from the in-memory
//     ring buffer by drop-oldest backpressure.
//   - buffer_utilization_pct        — Gauge [0–100]: current ring-buffer fill percentage,
//     sampled before each flush.
//   - informers_synced              — Gauge {0,1}: 1 when all SharedInformer caches are
//     fully synced, 0 during initial list or after reconnect.
//
// # Usage
//
//	reg := prometheus.NewRegistry()
//	m   := metrics.New(reg)
//	// wire m into flusher, normalizer, health…
//	mux.Handle("/metrics", metrics.Handler(reg))
package metrics

import (
	"net/http"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// Reporter is the narrow interface that agent components use to report
// telemetry events. The zero value is a no-op; passing nil is always safe
// through the helper functions below.
//
// *Metrics implements Reporter. Tests can inject a stub or use NopReporter{}.
type Reporter interface {
	// ObservationProduced increments observations_produced_total by 1.
	ObservationProduced()
	// EventProduced increments events_produced_total by 1.
	EventProduced()
	// FlushSent increments flush_batches_sent_total by 1.
	FlushSent()
	// FlushFailed increments flush_failures_total by 1.
	FlushFailed()
	// RecordDropped increments dropped_records_total by 1.
	RecordDropped()
	// SetBufferUtilization sets buffer_utilization_pct to pct.
	// pct is a percentage in [0, 100].
	SetBufferUtilization(pct float64)
	// SetInformersSynced sets informers_synced to 1 (synced) or 0 (not synced).
	SetInformersSynced(synced bool)
}

// NopReporter is a no-op implementation of Reporter.
// It is useful in tests that wire components without caring about metrics.
type NopReporter struct{}

func (NopReporter) ObservationProduced()           {}
func (NopReporter) EventProduced()                 {}
func (NopReporter) FlushSent()                     {}
func (NopReporter) FlushFailed()                   {}
func (NopReporter) RecordDropped()                 {}
func (NopReporter) SetBufferUtilization(_ float64) {}
func (NopReporter) SetInformersSynced(_ bool)      {}

// Metrics holds all registered Prometheus instruments for the KubeScope agent.
// Construct with New; the zero value is not usable.
type Metrics struct {
	ObservationsTotal    prometheus.Counter
	EventsTotal          prometheus.Counter
	FlushBatchesSentTotal prometheus.Counter
	FlushFailuresTotal   prometheus.Counter
	DroppedRecordsTotal  prometheus.Counter
	BufferUtilizationPct prometheus.Gauge
	InformersSynced      prometheus.Gauge
}

// New creates and registers all agent metrics with reg.
// Panics if any metric fails to register (which only happens on name collision;
// this cannot occur in production because New is called once at startup).
//
// Use prometheus.NewRegistry() for isolated test registries.
func New(reg prometheus.Registerer) *Metrics {
	m := &Metrics{
		ObservationsTotal: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "observations_produced_total",
			Help: "Total ResourceObservation records produced by the diff-gate normalizer.",
		}),
		EventsTotal: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "events_produced_total",
			Help: "Total RuntimeEvent records produced by the event normalizer.",
		}),
		FlushBatchesSentTotal: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "flush_batches_sent_total",
			Help: "Total number of record batches successfully sent to the backend sink.",
		}),
		FlushFailuresTotal: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "flush_failures_total",
			Help: "Total number of batch-send failures to the backend sink.",
		}),
		DroppedRecordsTotal: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "dropped_records_total",
			Help: "Total records dropped from the in-memory ring buffer due to drop-oldest backpressure.",
		}),
		BufferUtilizationPct: prometheus.NewGauge(prometheus.GaugeOpts{
			Name: "buffer_utilization_pct",
			Help: "Current fill percentage of the in-memory ring buffer (0–100), sampled before each flush.",
		}),
		InformersSynced: prometheus.NewGauge(prometheus.GaugeOpts{
			Name: "informers_synced",
			Help: "1 when all SharedInformer caches are fully synced, 0 during initial list or reconnect.",
		}),
	}
	reg.MustRegister(
		m.ObservationsTotal,
		m.EventsTotal,
		m.FlushBatchesSentTotal,
		m.FlushFailuresTotal,
		m.DroppedRecordsTotal,
		m.BufferUtilizationPct,
		m.InformersSynced,
	)
	return m
}

// ─────────────────────────────────────────────────────────────────────────────
// Reporter implementation on *Metrics
// ─────────────────────────────────────────────────────────────────────────────

// ObservationProduced implements Reporter.
func (m *Metrics) ObservationProduced() { m.ObservationsTotal.Inc() }

// EventProduced implements Reporter.
func (m *Metrics) EventProduced() { m.EventsTotal.Inc() }

// FlushSent implements Reporter.
func (m *Metrics) FlushSent() { m.FlushBatchesSentTotal.Inc() }

// FlushFailed implements Reporter.
func (m *Metrics) FlushFailed() { m.FlushFailuresTotal.Inc() }

// RecordDropped implements Reporter.
func (m *Metrics) RecordDropped() { m.DroppedRecordsTotal.Inc() }

// SetBufferUtilization implements Reporter.
// pct is expected in [0, 100].
func (m *Metrics) SetBufferUtilization(pct float64) { m.BufferUtilizationPct.Set(pct) }

// SetInformersSynced implements Reporter.
// Sets informers_synced to 1 when synced, 0 otherwise.
func (m *Metrics) SetInformersSynced(synced bool) {
	if synced {
		m.InformersSynced.Set(1)
	} else {
		m.InformersSynced.Set(0)
	}
}

// Ensure *Metrics implements Reporter at compile time.
var _ Reporter = (*Metrics)(nil)

// ─────────────────────────────────────────────────────────────────────────────
// HTTP handler
// ─────────────────────────────────────────────────────────────────────────────

// Handler returns an http.Handler that serves Prometheus metrics in text format.
// Pass the same prometheus.Gatherer that was used when constructing Metrics
// (e.g. a *prometheus.Registry).
//
//	mux.Handle("/metrics", metrics.Handler(reg))
func Handler(gatherer prometheus.Gatherer) http.Handler {
	return promhttp.HandlerFor(gatherer, promhttp.HandlerOpts{})
}
