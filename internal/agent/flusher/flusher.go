// Package flusher implements the batch-flush loop for the KubeScope agent.
//
// The Flusher reads from an in-memory ring buffer and ships Batch values to a
// Sink on whichever-comes-first trigger:
//
//  1. Timer  — fires every Config.Interval (default 5 s).
//  2. Count  — fires when the buffer holds ≥ Config.MaxRecords (default 500).
//  3. Bytes  — fires when the estimated serialised size of buffered records
//     reaches Config.MaxBytes (default ~2 MB).
//
// Triggers 2 and 3 are detected synchronously inside Push and signal the
// flush goroutine via a buffered channel so the flush happens without waiting
// for the next timer tick.
//
// Each flush drains all currently-buffered records, splits them into
// ≤ MaxBytes sub-batches (to keep individual gRPC messages under the 8 MB
// protocol limit), and delivers each sub-batch to the Sink.
//
// The Clock interface is injectable so unit tests can advance time without
// real sleeps using a FakeClock.
package flusher

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/buffer"
	"github.com/world-to-code/kube-scope/internal/agent/metrics"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
)

// ─────────────────────────────────────────────────────────────────────────────
// Record — the multiplexed stream unit
// ─────────────────────────────────────────────────────────────────────────────

// Record is a single unit in the agent's two-stream delivery pipeline.
// Exactly one of Observation and Event must be non-nil.
type Record struct {
	// Observation carries a ResourceObservation (diff-gated resource state).
	Observation *normalizer.ResourceObservation
	// Event carries a RuntimeEvent (normalised Kubernetes Event).
	Event *normalizer.RuntimeEvent
}

// IsObservation reports whether the record carries a ResourceObservation.
func (r Record) IsObservation() bool { return r.Observation != nil }

// IsEvent reports whether the record carries a RuntimeEvent.
func (r Record) IsEvent() bool { return r.Event != nil }

// ─────────────────────────────────────────────────────────────────────────────
// Batch — the unit of delivery to the Sink
// ─────────────────────────────────────────────────────────────────────────────

// Batch is an ordered slice of records assembled for one Sink call.
// ByteSize is the estimated serialised size of all records in the batch;
// it is used by the gRPC transport layer to stay under the per-message limit.
type Batch struct {
	Records  []Record
	ByteSize int // estimated serialised byte size
	// Inventory, when set, lists everything that is alive right now so the
	// backend can mark what it still believes alive but is gone as deleted.
	Inventory *Inventory `json:",omitempty"`
	// NodeUsage, when set, is the current CPU/memory use of each node
	// (metrics.k8s.io). The backend keeps only the latest sample; history is
	// a metrics system's job.
	NodeUsage []NodeUsage `json:",omitempty"`
	// PodUsage, when set, is one measurement of each pod's CPU/memory use.
	// The backend keeps a short history. ClusterID is set with it.
	PodUsage  []PodUsage `json:",omitempty"`
	ClusterID string     `json:",omitempty"`
	// Catalog, when set, is one step of a scan over every API kind.
	Catalog *Catalog `json:",omitempty"`
}

// Catalog is one message of a catalog scan. A scan starts with the list of
// kinds and is followed by the pages of each readable kind. All messages of
// one scan share ScanAt.
type Catalog struct {
	ClusterID string
	ScanAt    time.Time
	Kinds     []CatalogKind `json:",omitempty"`
	// Complete is false when discovery returned only part of the kinds, so
	// a kind missing from Kinds must not be treated as removed.
	Complete bool         `json:",omitempty"`
	Page     *CatalogPage `json:",omitempty"`
}

// CatalogKind is one listable API kind.
type CatalogKind struct {
	Group, Version, Resource, Kind string
	Namespaced                     bool
	Access                         string
}

// CatalogPage is one page of a kind's objects. Done marks the last page:
// only then may objects not seen in this scan be removed.
type CatalogPage struct {
	Group, Resource string
	Columns         []string
	Items           []CatalogItem
	Done, Truncated bool
}

// CatalogItem is one object: metadata and a few allow-listed table cells.
type CatalogItem struct {
	UID, Namespace, Name string
	CreatedAt            time.Time
	Cells                map[string]string `json:",omitempty"`
	// ChangedAt and ChangedBy are the latest managedFields entry that is not a
	// status update: when and by which tool (argocd-controller, kubectl, helm …)
	// the object was last written. Empty when the server sends no managedFields.
	ChangedAt time.Time `json:",omitempty"`
	ChangedBy string    `json:",omitempty"`
	// Installer says what installed a CRD: "argo:<app>" or "helm:<namespace>/<release>".
	// Empty when neither left its mark (a chart's crds/ directory installed by helm itself).
	Installer string `json:",omitempty"`
}

// PodUsage is one measurement of one pod, summed over its containers. At is
// the end of the measured window, which lies within this pod's lifetime.
type PodUsage struct {
	UID         string
	CPUMicro    int64
	MemoryBytes int64
	At          time.Time
}

// NodeUsage is one node's resource use at At.
type NodeUsage struct {
	Node        string
	CPUMilli    int64
	MemoryBytes int64
	At          time.Time
}

// Inventory is the complete set of live objects for the listed kinds at
// TakenAt. A delete that happened while the agent was not watching (restart,
// dropped buffer) never arrives as an event; this is how the backend learns
// of it. Kinds lists only kinds whose informer cache was fully synced, so a
// kind with zero live objects is still reconciled and an unsynced kind never is.
type Inventory struct {
	ClusterID string
	TakenAt   time.Time
	Kinds     []string
	UIDs      []string
}

// ─────────────────────────────────────────────────────────────────────────────
// Clock / Ticker — injectable for unit testing
// ─────────────────────────────────────────────────────────────────────────────

// Clock abstracts time operations so unit tests can advance time without
// real sleeps.  Use SystemClock{} in production.
type Clock interface {
	Now() time.Time
	NewTicker(d time.Duration) Ticker
}

// Ticker is the interface returned by Clock.NewTicker.  It mirrors the
// time.Ticker API but is injectable for tests.
type Ticker interface {
	C() <-chan time.Time
	Stop()
}

// SystemClock is the production Clock backed by the real time package.
type SystemClock struct{}

// Now returns the current wall-clock time.
func (SystemClock) Now() time.Time { return time.Now() }

// NewTicker returns a real time.Ticker wrapped in the Ticker interface.
func (SystemClock) NewTicker(d time.Duration) Ticker {
	return &systemTicker{t: time.NewTicker(d)}
}

type systemTicker struct{ t *time.Ticker }

func (st *systemTicker) C() <-chan time.Time { return st.t.C }
func (st *systemTicker) Stop()               { st.t.Stop() }

// ─────────────────────────────────────────────────────────────────────────────
// Sink — the delivery interface
// ─────────────────────────────────────────────────────────────────────────────

// Sink receives Batches from the Flusher.
// Implementations must be safe for concurrent use.
//
// SendBatch returns an error if delivery fails; the Flusher logs and discards
// errors — retry and reconnection are handled by the gRPC transport layer above.
type Sink interface {
	SendBatch(ctx context.Context, batch Batch) error
}

// ─────────────────────────────────────────────────────────────────────────────
// Config
// ─────────────────────────────────────────────────────────────────────────────

// Config holds the three flush-trigger thresholds.
type Config struct {
	// Interval is the maximum time between flushes (timer trigger).
	// Default: 5 s (docs/early-design/AGENT.md §9 "small" profile).
	Interval time.Duration

	// MaxRecords is the buffered record count at which an immediate flush is
	// triggered (count trigger).
	// Default: 500.
	MaxRecords int

	// MaxBytes is the estimated serialised byte size at which an immediate flush
	// is triggered (byte-size trigger).
	// Default: 2 MiB.
	MaxBytes int
}

// DefaultConfig returns sensible flush defaults matching docs/early-design/AGENT.md §9 "small"
// clusterSize profile.
func DefaultConfig() Config {
	return Config{
		Interval:   5 * time.Second,
		MaxRecords: 500,
		MaxBytes:   2 * 1024 * 1024,
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Flusher
// ─────────────────────────────────────────────────────────────────────────────

// Flusher reads from a RingBuffer[Record] and delivers Batch values to a Sink
// on whichever trigger fires first: timer, record count, or estimated byte size.
//
// Concurrency model:
//   - Multiple informer goroutines call Push concurrently.
//   - A single dedicated goroutine calls Run; flush is serialised within Run.
//
// The zero value is not usable; always construct with New.
type Flusher struct {
	buf   *buffer.RingBuffer[Record]
	sink  Sink
	cfg   Config
	clock Clock

	// pendingBytes is the approximate estimated byte count of records currently
	// in buf.  It is maintained atomically and reset to 0 after each flush.
	//
	// When records are evicted by the ring buffer (drop-oldest), the counter
	// becomes slightly inaccurate.  This is acceptable because:
	//   (a) drop-oldest only occurs under sustained backpressure, at which point
	//       the count trigger will fire anyway (buffer is at capacity).
	//   (b) the byte trigger is explicitly approximate (~2 MB).
	pendingBytes int64

	// flushSig is a buffered channel of size 1.  A non-timer trigger sends an
	// empty struct to request an immediate flush; the loop drains it on each
	// select iteration so at most one flush request is outstanding at a time.
	flushSig chan struct{}

	// reporter is the optional Prometheus telemetry reporter.
	// nil when metrics are disabled; all calls are nil-safe via safeReporter().
	reporter metrics.Reporter
}

// New creates a Flusher backed by buf, delivering to sink with the given
// config and clock.
//
//   - For production: pass SystemClock{} as clock.
//   - For unit tests: pass a *FakeClock so time can be advanced programmatically.
func New(buf *buffer.RingBuffer[Record], sink Sink, cfg Config, clock Clock) *Flusher {
	if clock == nil {
		clock = SystemClock{}
	}
	return &Flusher{
		buf:      buf,
		sink:     sink,
		cfg:      cfg,
		clock:    clock,
		flushSig: make(chan struct{}, 1),
	}
}

// WithReporter attaches a metrics.Reporter to the Flusher.
// Must be called before Run is started. Returns f for chaining.
//
// When a reporter is attached the Flusher will:
//   - Increment dropped_records_total on every drop-oldest eviction.
//   - Update buffer_utilization_pct before each flush.
//   - Increment flush_batches_sent_total after each successful SendBatch.
//   - Increment flush_failures_total after each failed SendBatch.
func (f *Flusher) WithReporter(r metrics.Reporter) *Flusher {
	f.reporter = r
	return f
}

// safeReporter returns the reporter, falling back to NopReporter when nil.
// This avoids nil-checks scattered throughout the code.
func (f *Flusher) safeReporter() metrics.Reporter {
	if f.reporter != nil {
		return f.reporter
	}
	return metrics.NopReporter{}
}

// FlushNow signals the flush loop to perform an immediate flush without
// waiting for the timer, count, or byte thresholds. It is a no-op if a
// flush signal is already pending.
//
// This method is used by the startup snapshot path: after the informer
// factory's WaitForCacheSync returns (all initial list objects have been
// pushed to the buffer with Snapshot=true), the main goroutine calls
// FlushNow so the snapshot batch is shipped immediately — before any
// incremental (non-snapshot) change can be appended.
//
// FlushNow is safe for concurrent use.
func (f *Flusher) FlushNow() {
	select {
	case f.flushSig <- struct{}{}:
	default: // signal already pending; flush will fire imminently
	}
}

// Push adds r to the ring buffer and, if the count or byte threshold is met,
// signals the flush loop for an immediate flush.
//
// Push is safe for concurrent use from multiple informer goroutines.
// Push never blocks: when the buffer is full the oldest record is silently
// evicted (drop-oldest backpressure) and dropped_records_total is incremented.
func (f *Flusher) Push(r Record) {
	size := estimateSize(r)
	dropped := f.buf.Push(r)
	if dropped {
		f.safeReporter().RecordDropped()
	}

	newBytes := atomic.AddInt64(&f.pendingBytes, int64(size))

	// Signal an immediate flush if either non-timer threshold is crossed.
	if f.buf.Len() >= f.cfg.MaxRecords || newBytes >= int64(f.cfg.MaxBytes) {
		select {
		case f.flushSig <- struct{}{}:
		default: // signal already pending; flush will fire soon
		}
	}
}

// Run starts the flush loop and blocks until ctx is cancelled.
//
// On cancellation a final flush is attempted with a background context so
// that in-flight records are not lost due to context propagation.
//
// Run is not re-entrant; call it exactly once per Flusher, in a dedicated
// goroutine.
func (f *Flusher) Run(ctx context.Context) {
	ticker := f.clock.NewTicker(f.cfg.Interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			// Final flush: use a background context so shutdown context
			// cancellation does not abort the last delivery.
			f.flush(context.Background())
			return

		case <-ticker.C():
			// Timer trigger: flush whatever is in the buffer, even if below
			// the count and byte thresholds.
			f.flush(ctx)

		case <-f.flushSig:
			// Count or byte trigger: flush immediately.
			f.flush(ctx)
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// flush — internal batch assembly and delivery
// ─────────────────────────────────────────────────────────────────────────────

// flush drains all records from the buffer, splits them into ≤ MaxBytes
// sub-batches, and delivers each sub-batch to the Sink in order.
//
// Metrics updated:
//   - buffer_utilization_pct  sampled just before the drain.
//   - flush_batches_sent_total incremented for each successful SendBatch.
//   - flush_failures_total    incremented for each failed SendBatch.
//
// The pendingBytes counter is reset after the drain so that subsequent Push
// calls start accumulating from 0.
func (f *Flusher) flush(ctx context.Context) {
	rep := f.safeReporter()

	// Sample buffer utilisation before the drain (most informative point).
	cap := f.buf.Cap()
	if cap > 0 {
		pct := float64(f.buf.Len()) / float64(cap) * 100.0
		rep.SetBufferUtilization(pct)
	}

	// Drain all currently-buffered records in one lock cycle.
	items := f.buf.Drain()

	// Reset the byte counter.  Concurrent pushes that happen between Drain and
	// this Store will contribute to future flush cycles — the slight undercount
	// is acceptable because the byte trigger is approximate.
	atomic.StoreInt64(&f.pendingBytes, 0)

	if len(items) == 0 {
		return
	}

	// Assemble sub-batches bounded by MaxBytes.
	// Each sub-batch is delivered as one Sink call (one gRPC message).
	var (
		batch     []Record
		batchSize int
	)

	sendBatch := func() {
		if len(batch) == 0 {
			return
		}
		err := f.sink.SendBatch(ctx, Batch{Records: batch, ByteSize: batchSize})
		if err != nil {
			rep.FlushFailed()
		} else {
			rep.FlushSent()
		}
		batch = nil
		batchSize = 0
	}

	for _, r := range items {
		sz := estimateSize(r)

		// If adding this record would exceed MaxBytes and we already have some
		// records in the current batch, ship the batch first.
		if batchSize+sz > f.cfg.MaxBytes && len(batch) > 0 {
			sendBatch()
		}

		batch = append(batch, r)
		batchSize += sz
	}

	// Deliver the final (possibly partial) batch.
	sendBatch()
}

// ─────────────────────────────────────────────────────────────────────────────
// estimateSize — byte-size estimation for the trigger and batch splitting
// ─────────────────────────────────────────────────────────────────────────────

// estimateSize returns the approximate JSON-serialised byte size of r.
//
// Precision is not required: the result is used only for the ~2 MB byte
// trigger and sub-batch splitting, both of which are inherently approximate.
// Returns 64 as a minimum fallback when marshalling fails (should not occur
// in practice with well-formed normalizer output).
func estimateSize(r Record) int {
	const fallback = 64
	if r.Observation != nil {
		b, err := json.Marshal(r.Observation)
		if err != nil {
			return fallback
		}
		return len(b)
	}
	if r.Event != nil {
		b, err := json.Marshal(r.Event)
		if err != nil {
			return fallback
		}
		return len(b)
	}
	return fallback
}
