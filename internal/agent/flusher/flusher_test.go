package flusher_test

// Tests for the batch flusher (Sub-AC 2b) and startup snapshot path (Sub-AC 3a).
//
// Test plan:
//   - TestTimerTrigger:                       partial batch held until timer fires
//   - TestRecordCountTrigger:                 immediate flush when buffer reaches MaxRecords
//   - TestByteSizeTrigger:                    immediate flush when estimated bytes reach MaxBytes
//   - TestPartialBatchHeld:                   records below all thresholds are NOT flushed
//   - TestBatchSplitting:                     single flush with >MaxBytes is split into sub-batches
//   - TestMixedRecordTypes:                   observations and events co-exist in the same batch
//   - TestFinalFlushOnCancel:                 remaining records flushed when ctx is cancelled
//   - TestCountTriggerExact:                  flush fires at exactly MaxRecords (boundary condition)
//   - TestSnapshotFlush:                      FlushNow bypasses all backpressure gates (Sub-AC 3a)
//   - TestSnapshotFlush_MixedRecords:         mixed snapshot + incremental records flushed atomically
//   - TestStartupSnapshot_NormalizerToFlusher: end-to-end Sub-AC 3a — normalizer.OnAdd
//                                             (isInInitialList=true) → flusher → sink with
//                                             Snapshot=true, bypassing normal fill thresholds
//
// All tests use a FakeClock so no real time passes; timeouts in WaitBatch
// (500 ms) exist only as a safety net against deadlocks, not timing assertions.

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"

	"github.com/world-to-code/kube-scope/internal/agent/buffer"
	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
)

// ─────────────────────────────────────────────────────────────────────────────
// normToFlusherSink — wires Normalizer output to a Flusher (Sub-AC 3a helpers)
// ─────────────────────────────────────────────────────────────────────────────

// normToFlusherSink implements normalizer.ObservationSink by forwarding each
// ResourceObservation into the Flusher as a flusher.Record.  It is used in
// TestStartupSnapshot_NormalizerToFlusher to wire the normalizer output to the
// flusher input without needing the full combinedSink from main.go.
type normToFlusherSink struct {
	fl *flusher.Flusher
}

func (s *normToFlusherSink) Push(obs normalizer.ResourceObservation) {
	s.fl.Push(flusher.Record{Observation: &obs})
}

// makeTestPod builds a minimal *unstructured.Unstructured Pod for use in
// snapshot integration tests.
func makeTestPod(namespace, name string) *unstructured.Unstructured {
	u := &unstructured.Unstructured{}
	u.SetAPIVersion("v1")
	u.SetKind("Pod")
	u.SetNamespace(namespace)
	u.SetName(name)
	u.SetUID(types.UID("uid-" + name))
	u.SetResourceVersion("1")
	return u
}

// ─────────────────────────────────────────────────────────────────────────────
// FakeClock — injectable clock for deterministic time control
// ─────────────────────────────────────────────────────────────────────────────

// FakeClock is a test Clock whose time can be advanced programmatically.
// It is safe for concurrent use.
type FakeClock struct {
	mu      sync.Mutex
	now     time.Time
	tickers []*FakeTicker
}

// FakeTicker is a Ticker driven by FakeClock.Advance.
type FakeTicker struct {
	ch chan time.Time
}

// newFakeClock creates a FakeClock starting at the Unix epoch.
func newFakeClock() *FakeClock {
	return &FakeClock{now: time.Unix(0, 0)}
}

// Now returns the current fake time.
func (c *FakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

// NewTicker returns a FakeTicker whose channel receives a value when Advance
// moves the clock past the ticker's period.
// The channel is buffered (size 1) so Advance does not block.
func (c *FakeClock) NewTicker(_ time.Duration) flusher.Ticker {
	c.mu.Lock()
	defer c.mu.Unlock()
	ft := &FakeTicker{ch: make(chan time.Time, 1)}
	c.tickers = append(c.tickers, ft)
	return ft
}

// Advance moves the clock forward by d and fires all registered tickers.
// A tick is dropped (non-blocking) if the ticker already has an unread value.
func (c *FakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	now := c.now
	tickers := make([]*FakeTicker, len(c.tickers))
	copy(tickers, c.tickers)
	c.mu.Unlock()

	for _, ft := range tickers {
		select {
		case ft.ch <- now:
		default: // channel full; tick dropped — acceptable for test purposes
		}
	}
}

// C implements flusher.Ticker.
func (ft *FakeTicker) C() <-chan time.Time { return ft.ch }

// Stop implements flusher.Ticker (no-op for fake).
func (ft *FakeTicker) Stop() {}

// ─────────────────────────────────────────────────────────────────────────────
// MockSink — captures delivered batches
// ─────────────────────────────────────────────────────────────────────────────

// MockSink records each Batch delivered by the Flusher.
// It is safe for concurrent use.
type MockSink struct {
	mu      sync.Mutex
	batches []flusher.Batch
	notify  chan flusher.Batch // buffered; receives every batch as it arrives
}

// newMockSink creates a MockSink with a notification channel of size 64.
func newMockSink() *MockSink {
	return &MockSink{notify: make(chan flusher.Batch, 64)}
}

// SendBatch implements flusher.Sink.
func (m *MockSink) SendBatch(_ context.Context, b flusher.Batch) error {
	m.mu.Lock()
	m.batches = append(m.batches, b)
	m.mu.Unlock()

	m.notify <- b
	return nil
}

// BatchCount returns the number of batches received so far.
func (m *MockSink) BatchCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.batches)
}

// AllBatches returns a snapshot of all received batches.
func (m *MockSink) AllBatches() []flusher.Batch {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]flusher.Batch, len(m.batches))
	copy(out, m.batches)
	return out
}

// WaitBatch blocks until a Batch is received or 500 ms elapse.
// It calls t.Fatal on timeout so tests fail with a clear message.
func (m *MockSink) WaitBatch(t *testing.T) flusher.Batch {
	t.Helper()
	select {
	case b := <-m.notify:
		return b
	case <-time.After(500 * time.Millisecond):
		t.Fatalf("timeout: no batch received within 500 ms")
		return flusher.Batch{} // unreachable
	}
}

// DrainAll reads and returns all batches currently in the notify channel
// without blocking.
func (m *MockSink) DrainAll() []flusher.Batch {
	var out []flusher.Batch
	for {
		select {
		case b := <-m.notify:
			out = append(out, b)
		default:
			return out
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Test helpers
// ─────────────────────────────────────────────────────────────────────────────

// makeObsRecord creates a minimal ResourceObservation Record for testing.
// The JSON size of the resulting record is approximately 200–250 bytes.
func makeObsRecord(uid string) flusher.Record {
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

// makeEventRecord creates a minimal RuntimeEvent Record for testing.
func makeEventRecord(uid string) flusher.Record {
	return flusher.Record{
		Event: &normalizer.RuntimeEvent{
			RecordType:     "event",
			IdempotencyKey: uid,
			ClusterID:      "test-cluster",
			Reason:         "Testing",
			Message:        "test event " + uid,
			Severity:       "INFO",
			Count:          1,
		},
	}
}

// makePaddedObsRecord creates an observation whose StatusJSON padding brings
// the JSON-serialised size to approximately targetBytes.
// targetBytes must be > 100 to leave room for the required observation fields.
func makePaddedObsRecord(uid string, targetBytes int) flusher.Record {
	// The base observation (no StatusJSON) is ~200 bytes.
	// We add a JSON string in StatusJSON to hit the target.
	const baseOverhead = 250
	paddingLen := targetBytes - baseOverhead
	if paddingLen < 1 {
		paddingLen = 1
	}

	// Construct a valid JSON string of the desired length: `"aaa...aaa"`
	raw := make([]byte, paddingLen+2)
	raw[0] = '"'
	for i := 1; i <= paddingLen; i++ {
		raw[i] = 'a'
	}
	raw[paddingLen+1] = '"'

	return flusher.Record{
		Observation: &normalizer.ResourceObservation{
			ClusterID:      "test-cluster",
			UID:            uid,
			Kind:           "Pod",
			Name:           "pod-" + uid,
			Namespace:      "default",
			IdempotencyKey: uid + "/rv1",
			StatusJSON:     json.RawMessage(raw),
		},
	}
}

// newFlusher is a convenience constructor that wires buf, sink, cfg, and clock.
func newFlusher(buf *buffer.RingBuffer[flusher.Record], sink *MockSink, cfg flusher.Config, clock flusher.Clock) *flusher.Flusher {
	return flusher.New(buf, sink, cfg, clock)
}

// runFlusher launches f.Run in a background goroutine and returns a cancel
// func + a done channel that closes when Run exits.
func runFlusher(f *flusher.Flusher) (cancel context.CancelFunc, done <-chan struct{}) {
	ctx, cnl := context.WithCancel(context.Background())
	ch := make(chan struct{})
	go func() {
		f.Run(ctx)
		close(ch)
	}()
	return cnl, ch
}

// noFlushWithin asserts that no batch arrives on sink within d.
// Uses d as real wall-clock time; keep d small (≤ 50 ms) in tests.
func noFlushWithin(t *testing.T, sink *MockSink, d time.Duration) {
	t.Helper()
	select {
	case b := <-sink.notify:
		t.Fatalf("unexpected flush: got batch with %d records", len(b.Records))
	case <-time.After(d):
		// Good: no flush within d.
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────────────

// TestTimerTrigger verifies that a partial batch (below count and byte
// thresholds) is held until the timer fires.
//
// Trigger path: timer only.
// Other triggers disabled: MaxRecords=10_000, MaxBytes=10 MB.
func TestTimerTrigger(t *testing.T) {
	t.Parallel()

	const numRecords = 10 // well below MaxRecords=10_000 and MaxBytes=10 MB

	fc := newFakeClock()
	sink := newMockSink()
	buf := buffer.New[flusher.Record](10_000)
	f := newFlusher(buf, sink, flusher.Config{
		Interval:   5 * time.Second,
		MaxRecords: 10_000,
		MaxBytes:   10 * 1024 * 1024, // 10 MB — will not trigger
	}, fc)

	cancel, done := runFlusher(f)
	defer func() { cancel(); <-done }()

	// Push records — below all non-timer thresholds.
	for i := 0; i < numRecords; i++ {
		f.Push(makeObsRecord(fmt.Sprintf("uid-%d", i)))
	}

	// No flush should have happened yet (clock not advanced).
	noFlushWithin(t, sink, 20*time.Millisecond)

	// Advance the fake clock past the 5 s interval.
	fc.Advance(5 * time.Second)

	// Timer flush must arrive.
	batch := sink.WaitBatch(t)
	if len(batch.Records) != numRecords {
		t.Fatalf("timer flush: got %d records, want %d", len(batch.Records), numRecords)
	}

	// No second flush should follow immediately.
	noFlushWithin(t, sink, 20*time.Millisecond)
}

// TestRecordCountTrigger verifies that a flush fires immediately when the
// buffer reaches MaxRecords — without needing the timer to fire.
//
// Trigger path: count only.
// Other triggers disabled: Interval=24h (timer won't fire), MaxBytes=10 MB.
func TestRecordCountTrigger(t *testing.T) {
	t.Parallel()

	const maxRecords = 50 // small for a fast test

	fc := newFakeClock()
	sink := newMockSink()
	buf := buffer.New[flusher.Record](10_000)
	f := newFlusher(buf, sink, flusher.Config{
		Interval:   24 * time.Hour, // timer will not fire during the test
		MaxRecords: maxRecords,
		MaxBytes:   10 * 1024 * 1024, // 10 MB — will not trigger
	}, fc)

	cancel, done := runFlusher(f)
	defer func() { cancel(); <-done }()

	// Push maxRecords-1 records → still below the threshold.
	for i := 0; i < maxRecords-1; i++ {
		f.Push(makeObsRecord(fmt.Sprintf("uid-%d", i)))
	}

	// No flush yet.
	noFlushWithin(t, sink, 20*time.Millisecond)

	// Push the record that crosses the threshold.
	f.Push(makeObsRecord("uid-threshold"))

	// Flush must fire without advancing the clock.
	batch := sink.WaitBatch(t)
	if len(batch.Records) == 0 {
		t.Fatal("count trigger: expected non-empty batch")
	}
	// The batch must have come from the count trigger, not the timer.
	// We verify this by checking no clock advancement happened (fc.Now() == epoch).
	if fc.Now() != time.Unix(0, 0) {
		t.Fatalf("clock advanced unexpectedly to %v; count trigger should fire without timer", fc.Now())
	}
}

// TestByteSizeTrigger verifies that a flush fires when the estimated
// serialised size of buffered records reaches MaxBytes — without waiting for
// the timer or reaching MaxRecords.
//
// Trigger path: byte size only.
// Other triggers disabled: Interval=24h, MaxRecords=10_000.
func TestByteSizeTrigger(t *testing.T) {
	t.Parallel()

	// Use a very small byte threshold so the trigger fires quickly.
	// A minimal observation record is ~200–250 bytes; MaxBytes=128 bytes ensures
	// the very first push crosses the threshold.
	const maxBytes = 128

	fc := newFakeClock()
	sink := newMockSink()
	buf := buffer.New[flusher.Record](10_000)
	f := newFlusher(buf, sink, flusher.Config{
		Interval:   24 * time.Hour, // timer will not fire
		MaxRecords: 10_000,         // count will not trigger for a handful of records
		MaxBytes:   maxBytes,
	}, fc)

	cancel, done := runFlusher(f)
	defer func() { cancel(); <-done }()

	// Push a few records (far below MaxRecords=10_000).
	// The byte threshold (128 bytes) will be crossed on the first push.
	const recordsToPush = 5
	for i := 0; i < recordsToPush; i++ {
		f.Push(makeObsRecord(fmt.Sprintf("uid-%d", i)))
	}

	// Flush must fire because byte threshold was crossed — no clock advance.
	batch := sink.WaitBatch(t)
	if len(batch.Records) == 0 {
		t.Fatal("byte trigger: expected non-empty batch")
	}
	if len(batch.Records) >= 10_000 {
		t.Fatalf("byte trigger: got %d records — looks like count trigger fired instead", len(batch.Records))
	}
	// Confirm the clock was never advanced (byte trigger fired, not timer).
	if fc.Now() != time.Unix(0, 0) {
		t.Fatalf("clock advanced unexpectedly; byte trigger should fire without timer")
	}
}

// TestPartialBatchHeld verifies that records that do not meet any threshold
// are NOT flushed until an explicit trigger occurs.
//
// Specifically: with a long timer (24 h), MaxRecords=500, MaxBytes=10 MB,
// pushing 10 records (well below all thresholds) must NOT produce a batch.
func TestPartialBatchHeld(t *testing.T) {
	t.Parallel()

	fc := newFakeClock()
	sink := newMockSink()
	buf := buffer.New[flusher.Record](10_000)
	f := newFlusher(buf, sink, flusher.Config{
		Interval:   24 * time.Hour,
		MaxRecords: 500,
		MaxBytes:   10 * 1024 * 1024, // 10 MB — way above 10 records * ~250 B each
	}, fc)

	cancel, done := runFlusher(f)
	defer func() { cancel(); <-done }()

	// Push 10 records: ~2.5 KB total, well below the 10 MB byte threshold,
	// 10 << 500 count threshold, and clock is frozen.
	for i := 0; i < 10; i++ {
		f.Push(makeObsRecord(fmt.Sprintf("uid-%d", i)))
	}

	// Assert no flush within 30 ms.
	noFlushWithin(t, sink, 30*time.Millisecond)

	// Sanity check: records are still in the buffer.
	if n := buf.Len(); n == 0 {
		t.Fatal("expected records to remain in the buffer when no threshold is met")
	}
}

// TestCountTriggerBoundary verifies the count trigger at the exact boundary:
// MaxRecords-1 records held, the MaxRecords-th push triggers the flush.
func TestCountTriggerBoundary(t *testing.T) {
	t.Parallel()

	const maxRecords = 20

	fc := newFakeClock()
	sink := newMockSink()
	buf := buffer.New[flusher.Record](10_000)
	f := newFlusher(buf, sink, flusher.Config{
		Interval:   24 * time.Hour,
		MaxRecords: maxRecords,
		MaxBytes:   10 * 1024 * 1024,
	}, fc)

	cancel, done := runFlusher(f)
	defer func() { cancel(); <-done }()

	// Push maxRecords-1 — no flush.
	for i := 0; i < maxRecords-1; i++ {
		f.Push(makeObsRecord(fmt.Sprintf("uid-%d", i)))
	}
	noFlushWithin(t, sink, 20*time.Millisecond)

	// The boundary push.
	f.Push(makeObsRecord("uid-boundary"))

	batch := sink.WaitBatch(t)
	if len(batch.Records) == 0 {
		t.Fatal("boundary push: expected non-empty batch")
	}
}

// TestBatchSplitting verifies that when a flush drains records totaling more
// than MaxBytes, the Flusher splits them into multiple sub-batches so that
// no single Sink call exceeds MaxBytes.
//
// Design:
//   - A minimal ResourceObservation record serialises to ~226 bytes.
//   - MaxBytes = 500 → two records fit per batch (226+226=452 ≤ 500),
//     three do not (452+226=678 > 500) → splitting happens every 2 records.
//   - With 6 records → exactly 3 sub-batches of 2 records each.
//
// Records are pushed directly to the ring buffer (not via f.Push) so that
// pendingBytes stays zero and the byte trigger never fires.  The timer is the
// sole trigger.  noFlushWithin is called first to give the Flusher goroutine
// time to register its ticker with the FakeClock before Advance is called.
func TestBatchSplitting(t *testing.T) {
	t.Parallel()

	const (
		maxBytes     = 500 // fits 2 records (452 B) but not 3 (678 B)
		totalRecords = 6
		wantBatches  = 3 // 6 records / 2 per batch = 3 batches
	)

	fc := newFakeClock()
	sink := newMockSink()
	buf := buffer.New[flusher.Record](10_000)
	f := newFlusher(buf, sink, flusher.Config{
		Interval:   5 * time.Second,
		MaxRecords: 10_000,
		MaxBytes:   maxBytes,
	}, fc)

	cancel, done := runFlusher(f)
	defer func() { cancel(); <-done }()

	// Ensure the Flusher goroutine has started and registered its ticker with
	// the FakeClock before we advance the clock.  noFlushWithin(10 ms) serves
	// as a memory barrier: by the time the 10 ms elapses the goroutine has
	// had ample time to call fc.NewTicker and enter its select loop.
	noFlushWithin(t, sink, 10*time.Millisecond)

	// Push records directly to the ring buffer to keep pendingBytes at zero,
	// ensuring the byte trigger does not fire.  Only the timer will flush.
	for i := 0; i < totalRecords; i++ {
		buf.Push(makeObsRecord(fmt.Sprintf("uid-%d", i)))
	}

	// Fire the timer trigger.
	fc.Advance(5 * time.Second)

	// Collect all sub-batches until every record has been delivered.
	var gotBatches []flusher.Batch
	totalGot := 0
	for totalGot < totalRecords {
		select {
		case b := <-sink.notify:
			if len(b.Records) == 0 {
				t.Fatal("received empty sub-batch")
			}
			gotBatches = append(gotBatches, b)
			totalGot += len(b.Records)
		case <-time.After(500 * time.Millisecond):
			t.Fatalf("timeout: received %d/%d records across %d sub-batches",
				totalGot, totalRecords, len(gotBatches))
		}
	}

	// Verify splitting occurred.
	if len(gotBatches) < 2 {
		t.Errorf("expected ≥2 sub-batches (splitting), got %d", len(gotBatches))
	}
	// With records of ~226 B and MaxBytes=500 we expect exactly 3 batches.
	if len(gotBatches) != wantBatches {
		t.Errorf("sub-batch count: got %d, want %d", len(gotBatches), wantBatches)
	}
	// No sub-batch may exceed MaxBytes.
	for i, b := range gotBatches {
		if b.ByteSize > maxBytes {
			t.Errorf("batch[%d] byte size %d exceeds MaxBytes %d", i, b.ByteSize, maxBytes)
		}
	}
	// All records delivered exactly once.
	if totalGot != totalRecords {
		t.Errorf("total records: got %d, want %d", totalGot, totalRecords)
	}
}

// TestMixedRecordTypes verifies that a flush batch can contain both
// ResourceObservation and RuntimeEvent records in the correct order.
func TestMixedRecordTypes(t *testing.T) {
	t.Parallel()

	fc := newFakeClock()
	sink := newMockSink()
	buf := buffer.New[flusher.Record](10_000)
	f := newFlusher(buf, sink, flusher.Config{
		Interval:   5 * time.Second,
		MaxRecords: 10_000,
		MaxBytes:   10 * 1024 * 1024,
	}, fc)

	cancel, done := runFlusher(f)
	defer func() { cancel(); <-done }()

	// Barrier: ensure the Flusher goroutine has registered its ticker
	// with FakeClock before we push records and advance time.
	noFlushWithin(t, sink, 10*time.Millisecond)

	// Interleave observations and events.
	f.Push(makeObsRecord("obs-1"))
	f.Push(makeEventRecord("evt-1"))
	f.Push(makeObsRecord("obs-2"))
	f.Push(makeEventRecord("evt-2"))

	// Trigger flush via timer.
	fc.Advance(5 * time.Second)

	batch := sink.WaitBatch(t)

	if len(batch.Records) != 4 {
		t.Fatalf("got %d records, want 4", len(batch.Records))
	}

	// Verify ordering and types.
	wantObs := []bool{true, false, true, false} // obs, evt, obs, evt
	for i, r := range batch.Records {
		isObs := r.IsObservation()
		if isObs != wantObs[i] {
			t.Errorf("record[%d]: IsObservation()=%v, want %v", i, isObs, wantObs[i])
		}
	}
}

// TestFinalFlushOnCancel verifies that when ctx is cancelled, the Flusher
// performs a final flush to drain any remaining records.
func TestFinalFlushOnCancel(t *testing.T) {
	t.Parallel()

	fc := newFakeClock()
	sink := newMockSink()
	buf := buffer.New[flusher.Record](10_000)
	f := newFlusher(buf, sink, flusher.Config{
		Interval:   24 * time.Hour, // timer won't fire
		MaxRecords: 10_000,
		MaxBytes:   10 * 1024 * 1024,
	}, fc)

	cancel, done := runFlusher(f)

	// Push a few records (below all thresholds → not flushed yet).
	const numRecords = 7
	for i := 0; i < numRecords; i++ {
		f.Push(makeObsRecord(fmt.Sprintf("uid-%d", i)))
	}

	// Confirm nothing flushed yet.
	noFlushWithin(t, sink, 20*time.Millisecond)

	// Cancel the context → should trigger final flush.
	cancel()
	<-done // wait for Run to exit

	// The final flush must have delivered the records.
	batches := sink.AllBatches()
	if len(batches) == 0 {
		t.Fatal("expected at least one batch from final flush, got none")
	}
	totalRecords := 0
	for _, b := range batches {
		totalRecords += len(b.Records)
	}
	if totalRecords != numRecords {
		t.Fatalf("final flush: total records = %d, want %d", totalRecords, numRecords)
	}
}

// TestTimerFires_EmptyBuffer verifies that a timer tick on an empty buffer
// produces no Sink call (no empty batch is delivered).
func TestTimerFires_EmptyBuffer(t *testing.T) {
	t.Parallel()

	fc := newFakeClock()
	sink := newMockSink()
	buf := buffer.New[flusher.Record](10_000)
	f := newFlusher(buf, sink, flusher.Config{
		Interval:   5 * time.Second,
		MaxRecords: 500,
		MaxBytes:   2 * 1024 * 1024,
	}, fc)

	cancel, done := runFlusher(f)
	defer func() { cancel(); <-done }()

	// Advance clock with nothing in the buffer.
	fc.Advance(5 * time.Second)

	// No batch should be delivered.
	noFlushWithin(t, sink, 50*time.Millisecond)

	if sink.BatchCount() != 0 {
		t.Fatalf("got %d batches from empty-buffer timer flush, want 0", sink.BatchCount())
	}
}

// TestByteSize_LargerRecords verifies the byte trigger with explicitly-padded
// records to make the test independent of the exact JSON overhead of the
// base observation fields.
func TestByteSize_LargerRecords(t *testing.T) {
	t.Parallel()

	// 3 records × 10 KB each = 30 KB > 20 KB MaxBytes → trigger after 3rd push.
	const (
		maxBytes      = 20 * 1024 // 20 KB
		recordPadding = 10 * 1024 // ~10 KB per record
	)

	fc := newFakeClock()
	sink := newMockSink()
	buf := buffer.New[flusher.Record](10_000)
	f := newFlusher(buf, sink, flusher.Config{
		Interval:   24 * time.Hour,
		MaxRecords: 10_000, // will not trigger for 3 records
		MaxBytes:   maxBytes,
	}, fc)

	cancel, done := runFlusher(f)
	defer func() { cancel(); <-done }()

	// Push 3 padded records (~10 KB each).
	// After the 3rd push, pendingBytes ≈ 30 KB > 20 KB → byte trigger fires.
	for i := 0; i < 3; i++ {
		f.Push(makePaddedObsRecord(fmt.Sprintf("uid-%d", i), recordPadding))
	}

	batch := sink.WaitBatch(t)
	if len(batch.Records) == 0 {
		t.Fatal("byte trigger (large records): expected non-empty batch")
	}
	// The batch byte size should be in the right ballpark.
	if batch.ByteSize < maxBytes/2 {
		t.Errorf("batch byte size %d seems too small (MaxBytes=%d)", batch.ByteSize, maxBytes)
	}
	// Confirm timer did not fire (clock still at epoch).
	if fc.Now() != time.Unix(0, 0) {
		t.Fatal("clock advanced: timer should not have triggered this flush")
	}
}

// TestSnapshotFlush verifies Sub-AC 3a: the startup snapshot path.
//
// On initial informer List completion the main goroutine calls FlushNow after
// WaitForCacheSync returns. This must trigger an immediate batch flush of all
// buffered records (which have Snapshot=true from the normalizer) before any
// timer, record-count, or byte-size gate condition has fired.
//
// Test scenario:
//  1. All three gate thresholds are set impossibly high (24 h timer, 10 000
//     records, 10 MB) so no gate condition can fire during the test.
//  2. Push numSnapshots records with Snapshot=true to simulate the informer
//     calling OnAdd(…, isInInitialList=true) for each object in the initial list.
//  3. Assert that no flush has occurred yet (gate conditions not met, clock not
//     advanced).
//  4. Call f.FlushNow() to simulate the main goroutine calling FlushNow() after
//     WaitForCacheSync() returns.
//  5. Assert that a batch arrives, all records carry Snapshot=true, the total
//     record count is correct, and the FakeClock was never advanced (confirming
//     the timer was NOT the trigger).
func TestSnapshotFlush(t *testing.T) {
	t.Parallel()

	const numSnapshots = 5 // enough to be meaningful, well below all thresholds

	fc := newFakeClock()
	sink := newMockSink()
	buf := buffer.New[flusher.Record](10_000)
	f := newFlusher(buf, sink, flusher.Config{
		Interval:   24 * time.Hour,       // timer will not fire during the test
		MaxRecords: 10_000,               // count will not trigger for numSnapshots records
		MaxBytes:   10 * 1024 * 1024,     // bytes will not trigger for numSnapshots records
	}, fc)

	cancel, done := runFlusher(f)
	defer func() { cancel(); <-done }()

	// ── Phase 1: simulate the informer's initial list ──────────────────────────
	// Push records with Snapshot=true, exactly as the normalizer does when
	// OnAdd is called with isInInitialList=true.
	for i := 0; i < numSnapshots; i++ {
		r := flusher.Record{
			Observation: &normalizer.ResourceObservation{
				ClusterID:      "test-cluster",
				UID:            fmt.Sprintf("uid-%d", i),
				Kind:           "Pod",
				Name:           fmt.Sprintf("pod-%d", i),
				Namespace:      "default",
				IdempotencyKey: fmt.Sprintf("uid-%d/rv1", i),
				Snapshot:       true, // set by Normalizer when isInInitialList=true
			},
		}
		f.Push(r)
	}

	// ── Phase 2: confirm no premature flush ────────────────────────────────────
	// None of the gate conditions (timer, count, bytes) has fired.
	noFlushWithin(t, sink, 30*time.Millisecond)

	// ── Phase 3: simulate WaitForCacheSync completing ──────────────────────────
	// The main goroutine calls FlushNow after the informer factory confirms all
	// caches are synced, bypassing normal gate conditions entirely.
	f.FlushNow()

	// ── Phase 4: assert the snapshot batch ────────────────────────────────────
	batch := sink.WaitBatch(t)

	if len(batch.Records) != numSnapshots {
		t.Fatalf("snapshot flush: got %d records, want %d", len(batch.Records), numSnapshots)
	}

	// Every record in the snapshot batch must have Snapshot=true.
	for i, r := range batch.Records {
		if !r.IsObservation() {
			t.Errorf("record[%d]: expected ResourceObservation, got RuntimeEvent", i)
			continue
		}
		if !r.Observation.Snapshot {
			t.Errorf("record[%d]: Snapshot=false, want true (startup snapshot records must carry Snapshot=true)", i)
		}
	}

	// Verify the timer was NOT the trigger (clock was never advanced).
	if fc.Now() != time.Unix(0, 0) {
		t.Fatalf("FakeClock advanced to %v; snapshot flush must fire without waiting for timer", fc.Now())
	}

	// No second flush should follow immediately (buffer is now empty).
	noFlushWithin(t, sink, 20*time.Millisecond)
}

// TestSnapshotFlush_MixedRecords verifies that when non-snapshot records follow
// snapshot records in the buffer, FlushNow ships them all in one batch. The
// caller (main goroutine) must call FlushNow only after WaitForCacheSync, so in
// practice the snapshot records are always first — but if a stray incremental
// event races into the buffer before FlushNow fires, it must not be lost.
func TestSnapshotFlush_MixedRecords(t *testing.T) {
	t.Parallel()

	fc := newFakeClock()
	sink := newMockSink()
	buf := buffer.New[flusher.Record](10_000)
	f := newFlusher(buf, sink, flusher.Config{
		Interval:   24 * time.Hour,
		MaxRecords: 10_000,
		MaxBytes:   10 * 1024 * 1024,
	}, fc)

	cancel, done := runFlusher(f)
	defer func() { cancel(); <-done }()

	// Push 3 snapshot records (initial list).
	for i := 0; i < 3; i++ {
		f.Push(flusher.Record{
			Observation: &normalizer.ResourceObservation{
				ClusterID:      "test-cluster",
				UID:            fmt.Sprintf("snap-%d", i),
				Kind:           "Pod",
				Name:           fmt.Sprintf("pod-snap-%d", i),
				Namespace:      "default",
				IdempotencyKey: fmt.Sprintf("snap-%d/rv1", i),
				Snapshot:       true,
			},
		})
	}

	// Push 2 incremental (non-snapshot) records that raced in before FlushNow.
	for i := 0; i < 2; i++ {
		f.Push(makeObsRecord(fmt.Sprintf("incr-%d", i)))
	}

	// Trigger snapshot flush.
	f.FlushNow()

	// All 5 records must appear in the flushed batch(es).
	total := 0
	deadline := time.After(500 * time.Millisecond)
	for total < 5 {
		select {
		case b := <-sink.notify:
			total += len(b.Records)
		case <-deadline:
			t.Fatalf("timeout: received %d/5 records before deadline", total)
		}
	}
	if total != 5 {
		t.Fatalf("mixed snapshot flush: got %d total records, want 5", total)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Sub-AC 3a — startup snapshot end-to-end integration test
// ─────────────────────────────────────────────────────────────────────────────

// TestStartupSnapshot_NormalizerToFlusher verifies the full startup snapshot path
// from the normalizer down to the flusher sink.
//
// Sub-AC 3a requires "a unit test that drives a fake informer through cache-sync
// and asserts the outbound batch has snapshot=true and was flushed without waiting
// for the normal fill threshold."
//
// This test satisfies that requirement by simulating exactly what happens during
// informer cache-sync:
//
//  1. A Normalizer is wired to a Flusher with impossibly-high backpressure
//     thresholds (24 h timer, 10 000 records, 10 MB) so no gate condition can
//     fire during the test.
//
//  2. normalizer.OnAdd(gvr, obj, isInInitialList=true) is called for each pod in
//     the "initial list" — this is precisely the call the informer's filteredHandler
//     makes during its initial List/cache-sync phase.  The Normalizer propagates
//     isInInitialList as Snapshot=true on every emitted ResourceObservation.
//
//  3. No flush has occurred yet (all gate conditions are still unmet; the
//     FakeClock has not advanced).
//
//  4. flusher.FlushNow() is called, exactly as main.go does after
//     factory.WaitForCacheSync() returns.
//
//  5. A single batch arrives at the sink.  Every record in the batch carries
//     Snapshot=true, confirming:
//     - the normalizer correctly propagates isInInitialList→Snapshot=true, and
//     - FlushNow bypasses all normal backpressure gates (timer was NOT used).
func TestStartupSnapshot_NormalizerToFlusher(t *testing.T) {
	t.Parallel()

	const numObjects = 5 // enough to be meaningful; far below all thresholds

	podGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}

	fc := newFakeClock()
	sink := newMockSink()
	buf := buffer.New[flusher.Record](10_000)
	fl := newFlusher(buf, sink, flusher.Config{
		Interval:   24 * time.Hour,   // timer will not fire during the test
		MaxRecords: 10_000,           // count will not trigger for numObjects records
		MaxBytes:   10 * 1024 * 1024, // bytes will not trigger for numObjects records
	}, fc)

	cancel, done := runFlusher(fl)
	defer func() { cancel(); <-done }()

	// Wire the Normalizer output to the Flusher via the thin normToFlusherSink adapter.
	// This replicates the main.go combinedSink → flusher.Push path without needing
	// the full binary wiring.
	norm := normalizer.NewNormalizer("test-cluster", &normToFlusherSink{fl: fl})

	// ── Phase 1: simulate the informer's initial List / cache-sync ────────────
	// Call OnAdd with isInInitialList=true for each pod, exactly as the informer's
	// filteredHandler (handler.go) does during the initial List phase.
	// The Normalizer must set Snapshot=true on every emitted ResourceObservation.
	for i := 0; i < numObjects; i++ {
		pod := makeTestPod("default", fmt.Sprintf("pod-%d", i))
		norm.OnAdd(podGVR, pod, true /* isInInitialList */)
	}

	// ── Phase 2: verify no premature flush ─────────────────────────────────────
	// The timer has not advanced, the record count (5) is far below MaxRecords
	// (10 000), and the byte size is far below MaxBytes (10 MB).  Nothing should
	// flush until FlushNow is called.
	noFlushWithin(t, sink, 30*time.Millisecond)

	// ── Phase 3: simulate WaitForCacheSync completing → call FlushNow ─────────
	// In main.go, after factory.WaitForCacheSync() returns with all informers
	// synced, the goroutine calls fl.FlushNow() to ship the snapshot batch
	// immediately — bypassing normal gate conditions entirely.
	fl.FlushNow()

	// ── Phase 4: assert the snapshot batch ────────────────────────────────────
	batch := sink.WaitBatch(t)

	if len(batch.Records) != numObjects {
		t.Fatalf("snapshot flush: got %d records, want %d", len(batch.Records), numObjects)
	}

	// Every record must carry Snapshot=true.
	// This proves the Normalizer correctly propagates isInInitialList→Snapshot=true
	// and the flusher delivers the records unmodified.
	for i, r := range batch.Records {
		if !r.IsObservation() {
			t.Errorf("record[%d]: expected ResourceObservation, got RuntimeEvent", i)
			continue
		}
		if !r.Observation.Snapshot {
			t.Errorf("record[%d]: Snapshot=false, want true "+
				"(normalizer must set Snapshot=true when isInInitialList=true)", i)
		}
		// Sanity-check that the IdempotencyKey follows the uid/rv format.
		wantKey := "uid-pod-" + fmt.Sprintf("%d", i) + "/1"
		if r.Observation.IdempotencyKey != wantKey {
			t.Errorf("record[%d]: IdempotencyKey=%q, want %q",
				i, r.Observation.IdempotencyKey, wantKey)
		}
	}

	// The FakeClock must NOT have been advanced: timer was NOT the flush trigger.
	if fc.Now() != time.Unix(0, 0) {
		t.Fatalf("FakeClock advanced to %v; snapshot flush must fire without waiting for timer",
			fc.Now())
	}

	// No second flush should follow immediately (buffer is now empty).
	noFlushWithin(t, sink, 20*time.Millisecond)
}

// TestMultipleTimerTicks verifies that the Flusher correctly handles multiple
// successive timer ticks, each potentially flushing a different set of records.
func TestMultipleTimerTicks(t *testing.T) {
	t.Parallel()

	fc := newFakeClock()
	sink := newMockSink()
	buf := buffer.New[flusher.Record](10_000)
	f := newFlusher(buf, sink, flusher.Config{
		Interval:   5 * time.Second,
		MaxRecords: 10_000,
		MaxBytes:   10 * 1024 * 1024,
	}, fc)

	cancel, done := runFlusher(f)
	defer func() { cancel(); <-done }()

	// Barrier: ensure the Flusher goroutine has started and registered its ticker
	// with the FakeClock before we advance the clock. Without this, Advance can
	// fire into a void if the goroutine hasn't called fc.NewTicker yet.
	noFlushWithin(t, sink, 10*time.Millisecond)

	// Tick 1: push 3 records, advance clock → flush of 3.
	for i := 0; i < 3; i++ {
		f.Push(makeObsRecord(fmt.Sprintf("tick1-uid-%d", i)))
	}
	fc.Advance(5 * time.Second)
	b1 := sink.WaitBatch(t)
	if len(b1.Records) != 3 {
		t.Fatalf("tick 1: got %d records, want 3", len(b1.Records))
	}

	// Tick 2: push 5 records, advance clock → flush of 5.
	for i := 0; i < 5; i++ {
		f.Push(makeObsRecord(fmt.Sprintf("tick2-uid-%d", i)))
	}
	fc.Advance(5 * time.Second)
	b2 := sink.WaitBatch(t)
	if len(b2.Records) != 5 {
		t.Fatalf("tick 2: got %d records, want 5", len(b2.Records))
	}
}
