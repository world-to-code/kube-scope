// Package shutdown_test — Sub-AC 3b ring-buffer integration tests.
//
// These tests satisfy the explicit requirement to "pre-fill the ring buffer,
// send SIGTERM (or call the shutdown path directly), and assert drain completion
// within the timeout and clean exit on timeout expiry."
//
// The existing tests in shutdown_test.go exercise shutdown.Run with abstract
// FlushFn mocks.  The tests below wire real buffer + flusher + mock sink
// components to verify that the finalFlush closure from cmd/agent/main.go
// correctly drains the ring buffer via the flusher's context-cancellation path.
//
// # Test plan
//
//   - TestFinalFlush_RingBufferDrain_Success
//     Ring buffer pre-filled with 50 records → SIGTERM → finalFlush drains all
//     records to the sink within the deadline → FlushSucceeded, 0 lost records,
//     sink received all 50 records.
//
//   - TestFinalFlush_RingBufferDrain_Timeout
//     Ring buffer pre-filled with 20 records, sink blocks in SendBatch →
//     SIGTERM → finalFlush deadline (50 ms) expires before flusherDone closes →
//     shutdown.Run returns DeadlineExceeded, no panic.
//
// # How finalFlush works (same pattern as cmd/agent/main.go):
//
//	finalFlush := func(ctx context.Context) int {
//	    fl.FlushNow()       // signal the flusher to drain immediately
//	    select {
//	    case <-flusherDone: // flusher.Run exited after its final flush
//	        return 0        // all records delivered
//	    case <-ctx.Done():  // deadline elapsed
//	        return buf.Len() // records still in ring buffer (if any)
//	    }
//	}
//
// shutdown.Run calls mainCancel() first, which causes the flusher's Run goroutine
// to detect ctx.Done() and call flush(context.Background()) — a final drain that
// ignores the shutdown context so the gRPC stream stays open.  When flush() returns,
// flusherDone closes and finalFlush returns 0.  If flush() is still in-flight when
// the 25-second deadline fires, finalFlush returns buf.Len() instead; shutdown.Run
// sees flushCtx.Err() != nil and returns DeadlineExceeded.
package shutdown_test

import (
	"context"
	"fmt"
	"os"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/buffer"
	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/agent/shutdown"
)

// ─────────────────────────────────────────────────────────────────────────────
// Integration helpers
// ─────────────────────────────────────────────────────────────────────────────

// makeRBRecord creates a minimal ResourceObservation flusher.Record.
// Each record serialises to roughly 200–250 bytes (safe for the 10 MB byte
// threshold and the 10 000-record count threshold used in these tests).
func makeRBRecord(uid string) flusher.Record {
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

// rbCaptureSink is a flusher.Sink that appends every delivered record into a
// slice for post-test assertion.  It is safe for concurrent use.
type rbCaptureSink struct {
	mu      sync.Mutex
	records []flusher.Record
}

// SendBatch implements flusher.Sink.  Returns nil immediately so the flusher
// considers each batch delivered.
func (s *rbCaptureSink) SendBatch(_ context.Context, b flusher.Batch) error {
	s.mu.Lock()
	s.records = append(s.records, b.Records...)
	s.mu.Unlock()
	return nil
}

// TotalRecords returns the cumulative count of records received across all batches.
func (s *rbCaptureSink) TotalRecords() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.records)
}

// rbBlockSink is a flusher.Sink that blocks in SendBatch until Release is
// called.  It simulates a backend that is unavailable during the shutdown window,
// causing the flush deadline to expire before the flusher can complete delivery.
type rbBlockSink struct {
	unblock chan struct{}
	once    sync.Once
}

// newRBBlockSink constructs a blocking sink.
func newRBBlockSink() *rbBlockSink {
	return &rbBlockSink{unblock: make(chan struct{})}
}

// SendBatch implements flusher.Sink.  Blocks until Release is called.
func (s *rbBlockSink) SendBatch(_ context.Context, _ flusher.Batch) error {
	<-s.unblock
	return nil
}

// Release unblocks all pending and future SendBatch calls.  Safe to call
// multiple times (sync.Once guard).
func (s *rbBlockSink) Release() { s.once.Do(func() { close(s.unblock) }) }

// startRBFlusher creates a Flusher backed by buf, wires it to sink, and launches
// fl.Run in a background goroutine under a cancellable mainCtx.
//
// Returns:
//   - fl          — the Flusher to call Push/FlushNow on.
//   - mainCancel  — cancels mainCtx, triggering the flusher's final flush.
//   - flusherDone — closed when flusher.Run exits after its final flush.
func startRBFlusher(
	buf *buffer.RingBuffer[flusher.Record],
	sink flusher.Sink,
	cfg flusher.Config,
) (fl *flusher.Flusher, mainCancel context.CancelFunc, flusherDone <-chan struct{}) {
	mainCtx, cancel := context.WithCancel(context.Background())
	fl = flusher.New(buf, sink, cfg, flusher.SystemClock{})

	done := make(chan struct{})
	go func() {
		defer close(done)
		fl.Run(mainCtx)
	}()

	return fl, cancel, done
}

// ─────────────────────────────────────────────────────────────────────────────
// TestFinalFlush_RingBufferDrain_Success
// ─────────────────────────────────────────────────────────────────────────────

// TestFinalFlush_RingBufferDrain_Success verifies the "drain completion within the
// timeout" scenario from Sub-AC 3b:
//
//  1. A ring buffer is pre-filled with numRecords ResourceObservation records.
//  2. SIGTERM is simulated via a pre-loaded os.Signal channel.
//  3. shutdown.Run calls mainCancel → flusher detects ctx.Done() → drains the
//     ring buffer into the sink using context.Background() → flusherDone closes.
//  4. finalFlush detects flusherDone → returns 0 (no lost records).
//  5. shutdown.Run returns FlushSucceeded.
//  6. The sink has received all numRecords records.
func TestFinalFlush_RingBufferDrain_Success(t *testing.T) {
	t.Parallel()

	const (
		numRecords  = 50
		deadline    = 5 * time.Second   // generous for the success path
		testTimeout = 10 * time.Second  // outer guard against deadlock
	)

	buf := buffer.New[flusher.Record](10_000)
	sink := &rbCaptureSink{}

	fl, mainCancel, flusherDone := startRBFlusher(buf, sink, flusher.Config{
		Interval:   24 * time.Hour,    // timer will not fire during the test
		MaxRecords: 10_000,            // count will not trigger for numRecords records
		MaxBytes:   10 * 1024 * 1024,  // byte threshold will not trigger for numRecords records
	})

	// ── Step 1: pre-fill the ring buffer ─────────────────────────────────────
	for i := 0; i < numRecords; i++ {
		fl.Push(makeRBRecord(fmt.Sprintf("uid-%d", i)))
	}

	// ── Step 2: construct the finalFlush closure (mirrors cmd/agent/main.go) ──
	// This is the exact closure wired in main.go, replicated here to test the
	// production drain logic with real components.
	finalFlush := func(ctx context.Context) int {
		fl.FlushNow() // signal the flusher to drain immediately
		select {
		case <-flusherDone: // flusher.Run exited → all records flushed to sink
			return 0 // 0 lost records
		case <-ctx.Done(): // 25-second deadline (or test deadline) elapsed
			return buf.Len() // records still in ring buffer
		}
	}

	// ── Step 3: simulate SIGTERM ──────────────────────────────────────────────
	sigCh := make(chan os.Signal, 1)
	sigCh <- syscall.SIGTERM

	// ── Step 4: run shutdown ──────────────────────────────────────────────────
	resultCh := make(chan shutdown.Result, 1)
	go func() { resultCh <- shutdown.Run(sigCh, mainCancel, finalFlush, deadline) }()

	// ── Step 5: assert FlushSucceeded ────────────────────────────────────────
	select {
	case result := <-resultCh:
		if result != shutdown.FlushSucceeded {
			t.Errorf("shutdown.Run() = %v (%s), want FlushSucceeded",
				result, result)
		}
	case <-time.After(testTimeout):
		t.Fatal("shutdown.Run did not return within the test timeout — possible deadlock")
	}

	// ── Step 6: assert all records were delivered ─────────────────────────────
	if got := sink.TotalRecords(); got != numRecords {
		t.Errorf("sink received %d records, want %d — some records were lost", got, numRecords)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestFinalFlush_RingBufferDrain_Timeout
// ─────────────────────────────────────────────────────────────────────────────

// TestFinalFlush_RingBufferDrain_Timeout verifies the "clean exit on timeout
// expiry" scenario from Sub-AC 3b:
//
//  1. A ring buffer is pre-filled with numRecords records.
//  2. The flusher uses a blocking sink that never returns from SendBatch,
//     simulating a backend that is unavailable during the shutdown window.
//  3. SIGTERM is simulated via a pre-loaded os.Signal channel.
//  4. shutdown.Run calls mainCancel → flusher enters flush(context.Background())
//     → Drain() removes records from the buffer → SendBatch blocks indefinitely.
//  5. flusherDone never closes within the 50 ms deadline.
//  6. finalFlush's ctx.Done() fires → returns buf.Len() (0, since Drain ran).
//  7. shutdown.Run inspects flushCtx.Err() != nil → returns DeadlineExceeded.
//  8. No panic occurs — the "not a panic/error exit" contract is preserved.
//
// After the assertion the blocking sink is Released so goroutines exit cleanly.
func TestFinalFlush_RingBufferDrain_Timeout(t *testing.T) {
	t.Parallel()

	const (
		numRecords  = 20
		deadline    = 50 * time.Millisecond   // very short so the test is fast
		testTimeout = 500 * time.Millisecond  // outer guard
	)

	buf := buffer.New[flusher.Record](10_000)
	blockSink := newRBBlockSink()

	fl, mainCancel, flusherDone := startRBFlusher(buf, blockSink, flusher.Config{
		Interval:   24 * time.Hour,
		MaxRecords: 10_000,
		MaxBytes:   10 * 1024 * 1024,
	})

	// ── Step 1: pre-fill the ring buffer ─────────────────────────────────────
	for i := 0; i < numRecords; i++ {
		fl.Push(makeRBRecord(fmt.Sprintf("uid-%d", i)))
	}

	// ── Step 2: construct the finalFlush closure ──────────────────────────────
	finalFlush := func(ctx context.Context) int {
		fl.FlushNow()
		select {
		case <-flusherDone:
			return 0
		case <-ctx.Done():
			// buf.Drain() was already called by the flusher (in flush(context.Background()))
			// before SendBatch blocked, so buf.Len() == 0 here.  The deadline-exceeded
			// path is detected by shutdown.Run via flushCtx.Err() != nil.
			return buf.Len()
		}
	}

	// ── Step 3: simulate SIGTERM ──────────────────────────────────────────────
	sigCh := make(chan os.Signal, 1)
	sigCh <- syscall.SIGTERM

	// ── Step 4: run shutdown ──────────────────────────────────────────────────
	resultCh := make(chan shutdown.Result, 1)

	// Wrap in recover() to catch any panic (the AC requires no panic on timeout).
	type outcome struct {
		result   shutdown.Result
		panicked bool
		panicVal interface{}
	}
	outCh := make(chan outcome, 1)
	go func() {
		var o outcome
		defer func() {
			if r := recover(); r != nil {
				o.panicked = true
				o.panicVal = r
			}
			outCh <- o
		}()
		o.result = shutdown.Run(sigCh, mainCancel, finalFlush, deadline)
	}()

	// Release the resultCh for the legacy channel.
	_ = resultCh

	// ── Step 5: assert DeadlineExceeded, no panic ────────────────────────────
	select {
	case o := <-outCh:
		if o.panicked {
			t.Errorf("shutdown.Run panicked on deadline timeout: %v", o.panicVal)
		}
		if o.result != shutdown.DeadlineExceeded {
			t.Errorf("shutdown.Run() = %v (%s), want DeadlineExceeded",
				o.result, o.result)
		}
	case <-time.After(testTimeout):
		// Release the blocking sink before failing so goroutines do not leak.
		blockSink.Release()
		t.Fatal("shutdown.Run did not return within the test timeout")
	}

	// ── Step 6: clean-up — unblock the flusher goroutine ─────────────────────
	// The flusher is blocked in blockSink.SendBatch(context.Background(), …).
	// Closing the unblock channel lets SendBatch return, allowing flush() to
	// complete and the flusher's Run goroutine to exit.
	blockSink.Release()

	select {
	case <-flusherDone:
		// Flusher exited cleanly.
	case <-time.After(testTimeout):
		t.Error("flusher goroutine did not exit after the blocking sink was released")
	}
}
