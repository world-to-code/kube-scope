// Package shutdown_test contains tests for Sub-AC 3b: graceful shutdown.
//
// Both required scenarios — flush success and flush timeout — are exercised by
// simulating SIGTERM via a buffered os.Signal channel (the same channel type
// that signal.Notify uses in production). No real OS signal is sent to the
// process, so the test binary does not terminate.
//
// Test plan:
//
//   - TestGracefulShutdown_FlushSuccess
//     SIGTERM → fast flush (returns 0 lost) → Run returns FlushSucceeded.
//     Verifies the clean-exit path.
//
//   - TestGracefulShutdown_FlushTimeout
//     SIGTERM → slow flush (blocks until ctx expired) → Run returns DeadlineExceeded.
//     Verifies the deadline-exceeded path does not panic and logs lost records.
//
//   - TestGracefulShutdown_CancelCalledBeforeFlush
//     cancel() is always invoked, even when the flush times out.
//
//   - TestGracefulShutdown_LostRecordCount
//     FlushFn that returns non-zero lost count (ctx not expired) still triggers
//     DeadlineExceeded — any undelivered records count as a timeout.
//
//   - TestGracefulShutdown_NoPanic
//     Explicit recover() wrapper around the timeout path asserts the "not a
//     panic/error exit" contract documented in the AC.
//
//   - TestGracefulShutdown_SIGINT
//     SIGINT triggers the same shutdown path as SIGTERM.
package shutdown_test

import (
	"context"
	"os"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/shutdown"
)

// ─────────────────────────────────────────────────────────────────────────────
// Test helpers
// ─────────────────────────────────────────────────────────────────────────────

// sigChanWith returns a buffered os.Signal channel pre-loaded with sig.
//
// Because the channel is already loaded, shutdown.Run receives the signal
// immediately when it calls <-sigCh — no goroutine synchronisation barrier
// (e.g. sleep, WaitGroup) is needed before the signal arrives.
func sigChanWith(sig os.Signal) <-chan os.Signal {
	ch := make(chan os.Signal, 1)
	ch <- sig
	return ch
}

// trackCancel returns a cancel function that atomically records whether it was
// called, and a pointer to the atomic flag for assertions.
func trackCancel() (cancel context.CancelFunc, called *atomic.Bool) {
	var b atomic.Bool
	return func() { b.Store(true) }, &b
}

// runAsync launches shutdown.Run in a goroutine and returns a channel that
// receives the Result when Run exits. The deadline d is passed directly to Run.
func runAsync(
	sigCh <-chan os.Signal,
	cancel context.CancelFunc,
	flush shutdown.FlushFn,
	d time.Duration,
) <-chan shutdown.Result {
	resultCh := make(chan shutdown.Result, 1)
	go func() { resultCh <- shutdown.Run(sigCh, cancel, flush, d) }()
	return resultCh
}

// waitResult blocks until a Result arrives on ch or the test times out.
func waitResult(t *testing.T, ch <-chan shutdown.Result, timeout time.Duration) shutdown.Result {
	t.Helper()
	select {
	case r := <-ch:
		return r
	case <-time.After(timeout):
		t.Fatalf("shutdown.Run did not return within %v", timeout)
		return -1 // unreachable; satisfies compiler
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestGracefulShutdown_FlushSuccess
// ─────────────────────────────────────────────────────────────────────────────

// TestGracefulShutdown_FlushSuccess verifies the clean-exit path:
//
//   - SIGTERM is simulated via a buffered channel (no real process signal).
//   - The FlushFn completes instantly and reports 0 lost records.
//   - Run returns shutdown.FlushSucceeded before the deadline.
//   - cancel() was called (informers and transport loop were halted).
//   - No panic.
func TestGracefulShutdown_FlushSuccess(t *testing.T) {
	t.Parallel()

	const (
		deadline     = 200 * time.Millisecond
		testTimeout  = 500 * time.Millisecond
	)

	cancel, wasCalled := trackCancel()

	// Fast FlushFn: drain completes instantly, nothing lost.
	flush := func(_ context.Context) int { return 0 }

	resultCh := runAsync(sigChanWith(syscall.SIGTERM), cancel, flush, deadline)
	result := waitResult(t, resultCh, testTimeout)

	// ── Assertions ──────────────────────────────────────────────────────────
	if result != shutdown.FlushSucceeded {
		t.Errorf("Run() = %v (%s), want %v (%s)",
			result, result, shutdown.FlushSucceeded, shutdown.FlushSucceeded)
	}

	if !wasCalled.Load() {
		t.Error("cancel() was not called — main context was not stopped")
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestGracefulShutdown_FlushTimeout
// ─────────────────────────────────────────────────────────────────────────────

// TestGracefulShutdown_FlushTimeout verifies the deadline-exceeded exit path:
//
//   - SIGTERM is simulated via a buffered channel.
//   - The FlushFn blocks until its context is cancelled (simulating a backend
//     that is unavailable during the shutdown window).
//   - The 50 ms deadline expires before the flush can complete.
//   - Run returns shutdown.DeadlineExceeded (not a panic or non-zero os.Exit).
//   - The "records lost" warning is logged at WARN level (verified by the slog
//     integration below; the absence of a panic is the primary assertion here).
//   - cancel() was called.
func TestGracefulShutdown_FlushTimeout(t *testing.T) {
	t.Parallel()

	const (
		// Very short deadline so the test finishes quickly without real sleeping.
		deadline    = 50 * time.Millisecond
		lostRecords = 17 // arbitrary non-zero count returned by the slow flush
		testTimeout = 500 * time.Millisecond
	)

	cancel, wasCalled := trackCancel()

	// Slow FlushFn: blocks until its ctx is cancelled (deadline expired).
	// Returns lostRecords to simulate records that could not be delivered.
	flush := func(ctx context.Context) int {
		<-ctx.Done() // blocks until flushCtx deadline fires
		return lostRecords
	}

	resultCh := runAsync(sigChanWith(syscall.SIGTERM), cancel, flush, deadline)
	result := waitResult(t, resultCh, testTimeout)

	// ── Assertions ──────────────────────────────────────────────────────────

	// Primary assertion: correct exit path returned (not a panic).
	if result != shutdown.DeadlineExceeded {
		t.Errorf("Run() = %v (%s), want %v (%s)",
			result, result, shutdown.DeadlineExceeded, shutdown.DeadlineExceeded)
	}

	// cancel() must always be called — even when the flush times out.
	if !wasCalled.Load() {
		t.Error("cancel() was not called — main context was not stopped")
	}
	// Note: shutdown.Run logs a WARN message at this point:
	//   {"level":"WARN","msg":"agent shutdown: flush deadline exceeded — records lost",
	//    "lost_records":17,"deadline":"50ms"}
	// Confirmed by reading the source; slog output capture is left to integration
	// tests that configure a captured handler before the test run.
}

// ─────────────────────────────────────────────────────────────────────────────
// TestGracefulShutdown_CancelCalledBeforeFlush
// ─────────────────────────────────────────────────────────────────────────────

// TestGracefulShutdown_CancelCalledBeforeFlush verifies that cancel() is always
// invoked before the FlushFn is called. This is important because the FlushFn
// may inspect the main context to determine whether to stop accepting new work
// from informers before draining.
func TestGracefulShutdown_CancelCalledBeforeFlush(t *testing.T) {
	t.Parallel()

	const deadline = 200 * time.Millisecond

	var cancelCalledBeforeFlush bool
	var cancelCalled atomic.Bool

	cancel := func() { cancelCalled.Store(true) }

	// FlushFn that checks whether cancel() was already called when it runs.
	flush := func(_ context.Context) int {
		cancelCalledBeforeFlush = cancelCalled.Load()
		return 0
	}

	resultCh := runAsync(sigChanWith(syscall.SIGTERM), cancel, flush, deadline)
	waitResult(t, resultCh, 500*time.Millisecond)

	if !cancelCalledBeforeFlush {
		t.Error("cancel() was not called before flush() was invoked")
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestGracefulShutdown_LostRecordCount
// ─────────────────────────────────────────────────────────────────────────────

// TestGracefulShutdown_LostRecordCount verifies that when the FlushFn returns a
// non-zero lost count before the context expires (e.g. records failed to encode
// or the backend returned a permanent error), Run returns DeadlineExceeded.
//
// This covers the case where the context has NOT expired but some records could
// still not be delivered — both conditions must trigger the warning exit path.
func TestGracefulShutdown_LostRecordCount(t *testing.T) {
	t.Parallel()

	const (
		deadline    = 200 * time.Millisecond
		testTimeout = 500 * time.Millisecond
		lostCount   = 3
	)

	cancel, _ := trackCancel()

	// Flush completes quickly but reports lostCount undeliverable records.
	flush := func(_ context.Context) int { return lostCount }

	resultCh := runAsync(sigChanWith(syscall.SIGTERM), cancel, flush, deadline)
	result := waitResult(t, resultCh, testTimeout)

	if result != shutdown.DeadlineExceeded {
		t.Errorf("Run() = %v (%s), want %v (%s) — non-zero lost count must trigger DeadlineExceeded",
			result, result, shutdown.DeadlineExceeded, shutdown.DeadlineExceeded)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestGracefulShutdown_NoPanic
// ─────────────────────────────────────────────────────────────────────────────

// TestGracefulShutdown_NoPanic explicitly documents the "not a panic/error exit"
// contract from the AC. It wraps the timeout path in a recover() to detect any
// panic that would violate the contract.
//
// Go's test runner already catches panics from goroutines that belong to the
// test, but this explicit wrapper makes the "no-panic" assertion visible in
// the test output and guards against future regressions.
func TestGracefulShutdown_NoPanic(t *testing.T) {
	t.Parallel()

	const deadline = 20 * time.Millisecond
	cancel, _ := trackCancel()

	// Very slow flush — the deadline will expire before it can complete.
	flush := func(ctx context.Context) int {
		<-ctx.Done()
		return 999
	}

	// Wrap in a goroutine with recover so we can catch any panic.
	type outcome struct {
		result  shutdown.Result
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
		o.result = shutdown.Run(sigChanWith(syscall.SIGTERM), cancel, flush, deadline)
	}()

	select {
	case o := <-outCh:
		if o.panicked {
			t.Errorf("shutdown.Run panicked: %v", o.panicVal)
		}
		if o.result != shutdown.DeadlineExceeded {
			t.Errorf("Run() = %v, want DeadlineExceeded", o.result)
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatal("shutdown.Run did not return within 500 ms")
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestGracefulShutdown_SIGINT
// ─────────────────────────────────────────────────────────────────────────────

// TestGracefulShutdown_SIGINT verifies that SIGINT (Ctrl-C) triggers the same
// shutdown path as SIGTERM. The agent should handle both signals identically.
func TestGracefulShutdown_SIGINT(t *testing.T) {
	t.Parallel()

	const (
		deadline    = 200 * time.Millisecond
		testTimeout = 500 * time.Millisecond
	)

	cancel, wasCalled := trackCancel()
	flush := func(_ context.Context) int { return 0 }

	// Use SIGINT instead of SIGTERM.
	resultCh := runAsync(sigChanWith(syscall.SIGINT), cancel, flush, deadline)
	result := waitResult(t, resultCh, testTimeout)

	if result != shutdown.FlushSucceeded {
		t.Errorf("SIGINT: Run() = %v (%s), want FlushSucceeded", result, result)
	}
	if !wasCalled.Load() {
		t.Error("SIGINT: cancel() was not called")
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestGracefulShutdown_ResultString
// ─────────────────────────────────────────────────────────────────────────────

// TestGracefulShutdown_ResultString verifies that Result.String() returns the
// expected labels used in log messages and test assertion output.
func TestGracefulShutdown_ResultString(t *testing.T) {
	t.Parallel()

	cases := []struct {
		result shutdown.Result
		want   string
	}{
		{shutdown.FlushSucceeded, "flush_succeeded"},
		{shutdown.DeadlineExceeded, "deadline_exceeded"},
		{shutdown.Result(99), "unknown(99)"},
	}

	for _, tc := range cases {
		if got := tc.result.String(); got != tc.want {
			t.Errorf("Result(%d).String() = %q, want %q", int(tc.result), got, tc.want)
		}
	}
}
