// Package shutdown implements graceful shutdown for the KubeScope in-cluster agent.
//
// On receiving SIGTERM (or SIGINT), the agent:
//
//  1. Cancels the main application context — halts informers, the transport
//     reconnect loop, and the periodic flush ticker.
//  2. Calls the caller-supplied FlushFn with a context bounded by a 25-second
//     deadline to drain any records that were buffered since the last regular
//     flush.
//  3. Logs the outcome — "all records delivered" or "N records lost" — and
//     returns FlushSucceeded or DeadlineExceeded.
//     Run never panics and never calls os.Exit; the caller decides the exit code.
//
// # At-least-once delivery note
//
// The 25-second deadline provides a best-effort final flush while the agent
// process is alive. Cross-restart durability (records lost if the agent exits
// before the backend acknowledges them) is deferred to v2 which will add a
// disk-backed WAL. The v1 constraint is acceptable for an observability agent.
//
// # Testability
//
// Run accepts a plain <-chan os.Signal so tests can simulate SIGTERM by writing
// syscall.SIGTERM to a buffered channel without killing the test process. The
// FlushFn is also injectable, allowing both the success and timeout exit paths
// to be exercised without a live gRPC backend or a real Kubernetes cluster.
package shutdown

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"time"
)

// DefaultDeadline is the production graceful-shutdown deadline. Records that
// cannot be delivered within this window are logged as lost.
const DefaultDeadline = 25 * time.Second

// ─────────────────────────────────────────────────────────────────────────────
// Result
// ─────────────────────────────────────────────────────────────────────────────

// Result reports which exit path the shutdown took.
//
// The caller inspects this to decide the process exit code:
//
//	switch result {
//	case shutdown.FlushSucceeded:
//	    // clean exit — nothing to do
//	case shutdown.DeadlineExceeded:
//	    // records were lost; operator may want a non-zero exit for alerting
//	}
type Result int

const (
	// FlushSucceeded means the FlushFn delivered all buffered records to the
	// backend before the deadline expired.
	FlushSucceeded Result = iota

	// DeadlineExceeded means the flush deadline elapsed before all records could
	// be delivered, or the FlushFn reported a non-zero lost count. The lost-record
	// count was logged as a structured warning; the agent exited without panic.
	DeadlineExceeded
)

// String returns a human-readable label suitable for log fields and test assertions.
func (r Result) String() string {
	switch r {
	case FlushSucceeded:
		return "flush_succeeded"
	case DeadlineExceeded:
		return "deadline_exceeded"
	default:
		return fmt.Sprintf("unknown(%d)", int(r))
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// FlushFn
// ─────────────────────────────────────────────────────────────────────────────

// FlushFn drains remaining records from the in-memory pipeline and delivers
// them to the backend. It must respect ctx cancellation: when ctx expires the
// function should stop trying and return the count of records that could not be
// delivered. Return 0 when all records were successfully delivered.
//
// Production implementation (wired in main.go after AC 2/3 are complete):
//
//	func(ctx context.Context) int {
//	    flusher.FlushNow()          // trigger an immediate drain
//	    select {
//	    case <-flusherDone:         // flusher.Run exited after final flush
//	        return 0
//	    case <-ctx.Done():
//	        return buf.Len()        // records still in ring buffer
//	    }
//	}
type FlushFn func(ctx context.Context) (lostRecords int)

// ─────────────────────────────────────────────────────────────────────────────
// Run
// ─────────────────────────────────────────────────────────────────────────────

// Run blocks until a signal arrives on sigCh, then orchestrates graceful shutdown:
//
//  1. Logs the received signal at INFO level.
//  2. Calls cancel to stop the main application context (informers, transport
//     reconnect loop, and the flusher ticker all stop).
//  3. Invokes flush with a context bounded by deadline d.
//  4. On success: logs "flush complete, all records delivered" and returns FlushSucceeded.
//  5. On timeout or non-zero lost count: logs "flush deadline exceeded — records
//     lost" at WARN level (not an error exit or panic) and returns DeadlineExceeded.
//
// Run writes to the global slog logger. Configure the default logger via
// slog.SetDefault before calling Run so the entries appear in the correct format
// (e.g. logger.NewDefault("info") for JSON output to stderr).
//
// # Production wiring (main.go):
//
//	sigCh := make(chan os.Signal, 1)
//	signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)
//	defer signal.Stop(sigCh)
//	result := shutdown.Run(sigCh, mainCancel, flushFn, shutdown.DefaultDeadline)
//	if result == shutdown.DeadlineExceeded {
//	    os.Exit(1)
//	}
//
// # Test usage:
//
//	sigCh := make(chan os.Signal, 1)
//	sigCh <- syscall.SIGTERM  // pre-load; Run unblocks immediately
//	result := shutdown.Run(sigCh, cancel, mockFlush, 50*time.Millisecond)
func Run(sigCh <-chan os.Signal, cancel context.CancelFunc, flush FlushFn, d time.Duration) Result {
	// ── Step 1: wait for signal ──────────────────────────────────────────────
	sig := <-sigCh
	slog.Info("agent shutdown: signal received",
		"signal", sig.String(),
		"flush_deadline", d.String(),
	)

	// ── Step 2: halt the main pipeline ───────────────────────────────────────
	// Cancelling the main context causes:
	//   • SharedInformer goroutines to stop publishing new records.
	//   • The transport Client.Run reconnect loop to exit cleanly.
	//   • The Flusher.Run ticker goroutine to stop and perform its own final
	//     flush (using context.Background — no deadline). The FlushFn below
	//     provides the 25-second-bounded drain on top of that.
	cancel()

	// ── Step 3: deadline-bounded final flush ─────────────────────────────────
	// context.Background() is used as the parent so this context is not
	// already-cancelled by the cancel() call above.
	flushCtx, flushCancel := context.WithTimeout(context.Background(), d)
	defer flushCancel()

	lost := flush(flushCtx)

	// ── Step 4: determine and log exit path ──────────────────────────────────
	if flushCtx.Err() != nil || lost > 0 {
		// The deadline expired before all records could be delivered, OR the
		// flush function reported a non-zero lost count.  Log and return without
		// panicking — this is the expected graceful-degradation path.
		slog.Warn("agent shutdown: flush deadline exceeded — records lost",
			"lost_records", lost,
			"deadline", d.String(),
		)
		return DeadlineExceeded
	}

	slog.Info("agent shutdown: flush complete — all records delivered")
	return FlushSucceeded
}
