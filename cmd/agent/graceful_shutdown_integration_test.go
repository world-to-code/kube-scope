// graceful_shutdown_integration_test.go — end-to-end graceful shutdown test
// for the cmd/agent/main.go pipeline assembly.
//
// Sub-AC 6c requirement:
//   "cmd/agent/main.go graceful shutdown — wire SIGTERM to a real finalFlush
//    that drains the ring buffer and confirms all buffered records are delivered
//    within the 25-second deadline, verified by a test that pre-loads the ring
//    buffer, sends SIGTERM (or cancels the root context), and asserts all records
//    are flushed to the in-memory backend before the deadline elapses and the
//    process exits cleanly."
//
// This file lives in package main (same as main.go) so it can access the
// unexported types combinedSink and muxHandler defined in main.go.
//
// Distinction from internal/shutdown/finalflush_test.go
// ───────────────────────────────────────────────────────────────────────────
// finalflush_test.go verifies the finalFlush closure pattern in isolation using
// a simple in-memory capture sink (no gRPC layer). This file exercises the
// COMPLETE production stack:
//
//   ring buffer → flusher batch → transport sendQueue → gRPC stream → bufconn
//
// It also validates the two-context design from main.go (§6 and §11):
//
//   mainCtx    — cancelled by SIGTERM (stops informers, flusher ticker)
//   transportCtx — kept alive during finalFlush so the gRPC stream can drain
//                  the transport sendQueue after flusherDone closes
//
// # TestGracefulShutdownEndToEnd
//
// Steps:
//  1. Assemble full pipeline with the two-context design from main.go.
//  2. Pre-load N records via handler.OnAdd (no flush, timer at 24 h).
//  3. Simulate SIGTERM via a pre-loaded os.Signal channel.
//  4. shutdown.Run calls mainCancel → flusher.Run detects ctx.Done() → drains
//     the ring buffer with context.Background() → enqueues batch to transport
//     sendQueue → flusherDone closes.
//  5. finalFlush detects flusherDone → returns 0 → shutdown.Run returns FlushSucceeded.
//  6. Transport (on transportCtx) delivers the queued batch to the bufconn server.
//  7. Assert FlushSucceeded and all N records at the bufconn server.
//
// # TestGracefulShutdownEndToEnd_ContextCancel
//
// Same scenario but SIGTERM is simulated by directly calling mainCancel()
// (the "(or cancels the root context)" variant from the AC).
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"syscall"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/world-to-code/kube-scope/internal/agent/buffer"
	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/agent/informer"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/agent/shutdown"
	"github.com/world-to-code/kube-scope/internal/agent/transport"
)

// ─────────────────────────────────────────────────────────────────────────────
// gracefulShutdownPipeline — full pipeline assembly with two-context design
// ─────────────────────────────────────────────────────────────────────────────

// gracefulShutdownComponents mirrors the main.go pipeline assembly with the
// two-context design. Unlike newPipeline() (which uses a single shared context),
// this helper maintains separate mainCtx and transportCtx so the gRPC stream
// stays alive during the final flush window — exactly as main.go does.
type gracefulShutdownComponents struct {
	handler      *muxHandler
	fl           *flusher.Flusher
	buf          *buffer.RingBuffer[flusher.Record]
	flusherDone  <-chan struct{}
	mainCancel   context.CancelFunc
}

// newGracefulShutdownPipeline assembles the full pipeline used by
// TestGracefulShutdownEndToEnd.
//
// The caller receives mainCancel to simulate SIGTERM.  t.Cleanup ensures the
// transport goroutine is stopped after the test.
func newGracefulShutdownPipeline(t *testing.T, infra *pipelineTestInfra) *gracefulShutdownComponents {
	t.Helper()

	// transportCtx outlives mainCtx so the gRPC stream remains active during
	// the finalFlush window (mirrors main.go §6).
	transportCtx, transportCancel := context.WithCancel(context.Background())

	// mainCtx is the context cancelled by SIGTERM (via mainCancel or shutdown.Run).
	mainCtx, mainCancel := context.WithCancel(context.Background())

	// Ring buffer (mirrors main.go §4).
	buf := buffer.New[flusher.Record](10_000)

	// Transport — TLS disabled for bufconn; fast backoff for test speed.
	// Uses transportCtx so it outlives mainCtx (mirrors main.go §6 vs §11).
	transportCfg := transport.DefaultConfig()
	transportCfg.TLSEnabled = false
	transportCfg.BackoffBase = 10 * time.Millisecond
	transportCfg.BackoffMax = 50 * time.Millisecond
	snapshotFn := func() []flusher.Record { return nil }
	client := transport.New(transportCfg, snapshotFn, infra.dialFn, nil, nil)

	// Flusher — 24-hour timer so only FlushNow/context-cancel triggers a flush.
	flushCfg := flusher.Config{
		Interval:   24 * time.Hour,   // timer won't fire during test
		MaxRecords: 10_000,            // count threshold won't fire for the test records
		MaxBytes:   10 * 1024 * 1024, // byte threshold won't fire for the test records
	}
	fl := flusher.New(buf, client, flushCfg, flusher.SystemClock{})

	// Normalizers — same combinedSink pattern as main.go §8.
	sink := &combinedSink{f: fl}
	norm := normalizer.NewNormalizer("test-cluster", sink)
	eventNorm := normalizer.NewEventNormalizer("test-cluster", sink)

	eventGVRSet := make(map[schema.GroupVersionResource]bool, len(informer.EventGVRs))
	for _, gvr := range informer.EventGVRs {
		eventGVRSet[gvr] = true
	}
	handler := &muxHandler{
		norm:      norm,
		eventNorm: eventNorm,
		eventGVRs: eventGVRSet,
	}

	// Start transport goroutine on transportCtx (mirrors main.go §12).
	go client.Run(transportCtx)

	// Start flusher goroutine on mainCtx (mirrors main.go §12).
	flusherDoneCh := make(chan struct{})
	go func() {
		defer close(flusherDoneCh)
		fl.Run(mainCtx)
	}()

	// t.Cleanup cancels transportCtx so the transport goroutine exits after the
	// test.  mainCtx will be cancelled by shutdown.Run during the test itself.
	t.Cleanup(func() {
		mainCancel() // idempotent; no-op if already cancelled by shutdown.Run
		transportCancel()
		// Drain flusherDoneCh so the goroutine is not leaked.
		select {
		case <-flusherDoneCh:
		case <-time.After(5 * time.Second):
			t.Log("warning: flusher goroutine did not exit within 5 s during cleanup")
		}
	})

	return &gracefulShutdownComponents{
		handler:     handler,
		fl:          fl,
		buf:         buf,
		flusherDone: flusherDoneCh,
		mainCancel:  mainCancel,
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// gracefulShutdownFinalFlush — exact pattern from cmd/agent/main.go §14
// ─────────────────────────────────────────────────────────────────────────────

// gracefulShutdownFinalFlush constructs the finalFlush closure used in main.go §14.
//
// This is the production code path, extracted into a helper so both test
// variants can reuse it without duplication.
func gracefulShutdownFinalFlush(
	fl *flusher.Flusher,
	buf *buffer.RingBuffer[flusher.Record],
	flusherDone <-chan struct{},
) shutdown.FlushFn {
	return func(ctx context.Context) int {
		fl.FlushNow() // trigger an immediate drain of the ring buffer

		select {
		case <-flusherDone: // flusher.Run exited after its final flush completed
			return 0        // ring buffer is empty; records pushed to transport queue
		case <-ctx.Done(): // deadline exceeded
			return buf.Len() // records still in ring buffer (not yet sent)
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// countDelivered — tally records received by the bufconn server
// ─────────────────────────────────────────────────────────────────────────────

// countDelivered counts the total number of individual records received by the
// bufconn mock server across all batch payloads.
func countDelivered(infra *pipelineTestInfra) int {
	infra.mock.mu.Lock()
	defer infra.mock.mu.Unlock()
	total := 0
	for _, p := range infra.mock.payloads {
		var b flusher.Batch
		if err := json.Unmarshal(p, &b); err == nil {
			total += len(b.Records)
		}
	}
	return total
}

// waitDelivered polls until at least want records have arrived at the bufconn
// server, or the timeout expires.
func waitDelivered(t *testing.T, infra *pipelineTestInfra, want int, timeout time.Duration) {
	t.Helper()
	deadline := time.After(timeout)
	for countDelivered(infra) < want {
		select {
		case <-infra.mock.notifyCh:
			// new payload arrived; recheck the count
		case <-deadline:
			t.Fatalf("bufconn server: received only %d/%d records after %v",
				countDelivered(infra), want, timeout)
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestGracefulShutdownEndToEnd — SIGTERM via pre-loaded signal channel
// ─────────────────────────────────────────────────────────────────────────────

// TestGracefulShutdownEndToEnd verifies the graceful shutdown path from main.go
// using a pre-loaded SIGTERM on an os.Signal channel (the standard production path):
//
//  1. Assemble the full pipeline with the two-context design from main.go.
//  2. Pre-load numRecords records via handler.OnAdd (ring buffer holds all of them).
//  3. Simulate SIGTERM via a pre-loaded os.Signal channel.
//  4. shutdown.Run invokes mainCancel → flusher.Run detects ctx.Done() →
//     drains the ring buffer using context.Background() → enqueues to transport
//     sendQueue → exits (flusherDone closes).
//  5. finalFlush detects flusherDone → returns 0 → shutdown.Run returns FlushSucceeded.
//  6. Transport (running on the separate transportCtx) delivers the queued batch
//     to the bufconn server.
//  7. Asserts: FlushSucceeded, all numRecords at the bufconn server.
func TestGracefulShutdownEndToEnd(t *testing.T) {
	t.Parallel()

	const (
		numRecords  = 20
		deadline    = 5 * time.Second
		testTimeout = 15 * time.Second
	)

	// ── 1. bufconn in-process gRPC server ────────────────────────────────────
	infra := newPipelineBufconn(t)

	// ── 2. Full pipeline with two-context design ─────────────────────────────
	pipe := newGracefulShutdownPipeline(t, infra)

	// Allow the transport to establish its gRPC connection before pushing records.
	time.Sleep(50 * time.Millisecond)

	// ── 3. Pre-load ring buffer via handler.OnAdd ─────────────────────────────
	// No FlushNow is called here — records sit in the ring buffer until
	// the graceful shutdown path drains them.
	podGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	for i := 0; i < numRecords; i++ {
		uid := fmt.Sprintf("graceful-sigterm-pod-%03d", i)
		pod := makePipelinePod("default", fmt.Sprintf("graceful-pod-%d", i), uid)
		pipe.handler.OnAdd(podGVR, pod, false /* incremental, not snapshot */)
	}

	// Verify records are in the ring buffer before SIGTERM.
	if got := pipe.buf.Len(); got != numRecords {
		t.Fatalf("pre-check: ring buffer contains %d records, want %d", got, numRecords)
	}

	// ── 4. Construct finalFlush closure (identical to main.go §14) ───────────
	finalFlush := gracefulShutdownFinalFlush(pipe.fl, pipe.buf, pipe.flusherDone)

	// ── 5. Simulate SIGTERM via pre-loaded signal channel ─────────────────────
	// The buffered channel ensures shutdown.Run unblocks immediately without
	// sending a real OS signal to the test process.
	sigCh := make(chan os.Signal, 1)
	sigCh <- syscall.SIGTERM

	// ── 6. Run shutdown (mirrors main.go §15) ─────────────────────────────────
	resultCh := make(chan shutdown.Result, 1)
	go func() {
		resultCh <- shutdown.Run(sigCh, pipe.mainCancel, finalFlush, deadline)
	}()

	// ── 7. Assert FlushSucceeded ───────────────────────────────────────────────
	var result shutdown.Result
	select {
	case result = <-resultCh:
		if result != shutdown.FlushSucceeded {
			t.Errorf("shutdown.Run() = %v (%s), want FlushSucceeded", result, result)
		}
	case <-time.After(testTimeout):
		t.Fatal("shutdown.Run did not return within test timeout — possible deadlock")
	}

	// ── 8. Assert all records delivered to the bufconn server ─────────────────
	// After shutdown.Run returns FlushSucceeded, the records are enqueued in the
	// transport's sendQueue (flusherDone closed = enqueue complete). The transport
	// goroutine (on transportCtx, still active) delivers them to the bufconn server.
	// Poll with a timeout to give the transport time to drain the sendQueue.
	waitDelivered(t, infra, numRecords, testTimeout)

	if got := countDelivered(infra); got != numRecords {
		t.Errorf("bufconn server: got %d records, want %d", got, numRecords)
	}

	t.Logf("graceful shutdown (SIGTERM): %d/%d records delivered to bufconn; result=%s",
		countDelivered(infra), numRecords, result)
}

// ─────────────────────────────────────────────────────────────────────────────
// TestGracefulShutdownEndToEnd_ContextCancel — SIGTERM via context cancellation
// ─────────────────────────────────────────────────────────────────────────────

// TestGracefulShutdownEndToEnd_ContextCancel verifies the same graceful shutdown
// path using the "(or cancels the root context)" variant from the AC description.
//
// Instead of routing through os.Signal and shutdown.Run, this test directly
// calls mainCancel() and then invokes the finalFlush closure, which mirrors
// what shutdown.Run does internally. This isolates the finalFlush closure itself
// from any os.Signal machinery.
//
// Assertions are identical to TestGracefulShutdownEndToEnd.
func TestGracefulShutdownEndToEnd_ContextCancel(t *testing.T) {
	t.Parallel()

	const (
		numRecords  = 15
		deadline    = 5 * time.Second
		testTimeout = 15 * time.Second
	)

	// ── 1. bufconn in-process gRPC server ────────────────────────────────────
	infra := newPipelineBufconn(t)

	// ── 2. Full pipeline with two-context design ─────────────────────────────
	pipe := newGracefulShutdownPipeline(t, infra)

	// Allow transport to establish its gRPC connection.
	time.Sleep(50 * time.Millisecond)

	// ── 3. Pre-load ring buffer ───────────────────────────────────────────────
	podGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	for i := 0; i < numRecords; i++ {
		uid := fmt.Sprintf("graceful-cancel-pod-%03d", i)
		pod := makePipelinePod("default", fmt.Sprintf("cancel-pod-%d", i), uid)
		pipe.handler.OnAdd(podGVR, pod, false)
	}

	if got := pipe.buf.Len(); got != numRecords {
		t.Fatalf("pre-check: ring buffer contains %d records, want %d", got, numRecords)
	}

	// ── 4. Construct finalFlush closure ──────────────────────────────────────
	finalFlush := gracefulShutdownFinalFlush(pipe.fl, pipe.buf, pipe.flusherDone)

	// ── 5. Simulate SIGTERM by directly cancelling the main context ───────────
	// This exercises the "(or cancels the root context)" variant from the AC.
	// cancel() is called first (as shutdown.Run does), then finalFlush is invoked
	// with a bounded context.
	pipe.mainCancel()

	// ── 6. Invoke finalFlush with a bounded deadline ──────────────────────────
	flushCtx, flushCancel := context.WithTimeout(context.Background(), deadline)
	defer flushCancel()

	resultCh := make(chan int, 1)
	go func() { resultCh <- finalFlush(flushCtx) }()

	var lostRecords int
	select {
	case lostRecords = <-resultCh:
	case <-time.After(testTimeout):
		t.Fatal("finalFlush did not return within test timeout — possible deadlock")
	}

	if lostRecords != 0 {
		t.Errorf("finalFlush() lost %d records, want 0", lostRecords)
	}

	// ── 7. Assert all records delivered to the bufconn server ─────────────────
	waitDelivered(t, infra, numRecords, testTimeout)

	if got := countDelivered(infra); got != numRecords {
		t.Errorf("bufconn server: got %d records, want %d", got, numRecords)
	}

	t.Logf("graceful shutdown (context cancel): %d/%d records delivered to bufconn",
		countDelivered(infra), numRecords)
}
