// Package transport_test — reconnection-specific tests.
//
// These tests are all discoverable via:
//
//	go test ./internal/transport/... -run Reconnect
//
// They collectively verify Sub-AC 3:
//
//   - TestReconnectBackoffTiming:       exponential delays against a server that forces stream failures
//   - TestReconnectJitterBounds:        jitter is within ±JitterFrac of the nominal delay
//   - TestSnapshotOnReconnect:          (already in transport_test.go) snapshot-before-resume ordering
//   - TestMultipleReconnects:           (already in transport_test.go) reconnects after N failures
package transport_test

import (
	"context"
	"io"
	"sync/atomic"
	"testing"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/wrapperspb"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/agent/transport"
)

// ─────────────────────────────────────────────────────────────────────────────
// TestReconnectBackoffTiming
// ─────────────────────────────────────────────────────────────────────────────

// TestReconnectBackoffTiming verifies that exponential-backoff delays are
// computed correctly when a real mock gRPC server forces stream-level failures
// (as opposed to dial-level failures tested in TestBackoffIntervals).
//
// The server immediately closes the stream with codes.Unavailable before sending
// any ack, so the attempt counter never resets and the delays should grow as:
//
//	attempt 0 → base             (no jitter, randFn=0.5)
//	attempt 1 → base × mul
//	attempt 2 → base × mul²
//	attempt 3 → base × mul³     (capped at max if exceeded)
//
// Configuration: base=50ms, max=400ms, mul=2.0, jitter=0 (randFn=0.5).
// Expected delays: [50, 100, 200, 400]ms  (400ms is the cap).
func TestReconnectBackoffTiming(t *testing.T) {
	t.Parallel()

	const (
		base    = 50 * time.Millisecond
		maxD    = 400 * time.Millisecond
		mul     = 2.0
		jitter  = 0.0 // disabled to get deterministic delays
		wantN   = 4   // collect 4 sleep calls
		timeout = 5 * time.Second
	)

	ts := newTestServer(t)

	// Server always fails the stream before any ack — stream-level disconnect.
	ts.mock.setHandle(func(_ transport.IngestService_StreamRecordsServer) error {
		return transport.StatusError(codes.Unavailable, "reconnect test: server not ready")
	})

	sleeper := newFakeSleeper()

	// randFn=0.5 → jitterMul = 1 + 0*(2*0.5-1) = 1 → zero jitter.
	c := newClient(t, ts.dialFn, nil, sleeper, func() float64 { return 0.5 },
		func(cfg *transport.Config) {
			cfg.BackoffBase = base
			cfg.BackoffMax  = maxD
			cfg.BackoffMul  = mul
			cfg.JitterFrac  = jitter
		})

	cancel, done := runClient(c)
	defer func() { cancel(); <-done }()

	delays := sleeper.WaitDelays(t, wantN, timeout)
	cancel()
	<-done

	// Expected: 50ms, 100ms, 200ms, 400ms (capped).
	want := []time.Duration{50, 100, 200, 400}
	for i, ms := range want {
		if i >= len(delays) {
			t.Errorf("delay[%d] missing (only got %d delays)", i, len(delays))
			continue
		}
		wantD := ms * time.Millisecond
		if delays[i] != wantD {
			t.Errorf("delay[%d] = %v, want %v", i, delays[i], wantD)
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestReconnectJitterBounds
// ─────────────────────────────────────────────────────────────────────────────

// TestReconnectJitterBounds verifies that, under stream-level disconnects from a
// real mock server, the backoff jitter stays within the declared ±JitterFrac
// bounds for three extreme randFn values.
//
// For each case the nominal delay is base=100ms (attempt 0).
// jitterMul = 1 + JitterFrac*(2*rand-1):
//
//	rand=0.0 → mul=1-j   → delay=100*(1-0.3)=70ms
//	rand=0.5 → mul=1     → delay=100ms
//	rand=1.0 → mul=1+j   → delay=100*(1+0.3)=130ms
func TestReconnectJitterBounds(t *testing.T) {
	t.Parallel()

	const (
		base        = 100 * time.Millisecond
		maxD        = 30 * time.Second
		jitter      = 0.3
		tolerance   = 0.01 // 1% float-point rounding tolerance
	)

	type tc struct {
		name     string
		randVal  float64
		wantMul  float64
	}
	cases := []tc{
		{"rand=0.0_min_jitter", 0.0, 1.0 - jitter},
		{"rand=0.5_no_jitter", 0.5, 1.0},
		{"rand=1.0_max_jitter", 1.0, 1.0 + jitter},
	}

	for _, c := range cases {
		c := c
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()

			ts := newTestServer(t)

			// Server forces a stream-level failure before any ack.
			ts.mock.setHandle(func(_ transport.IngestService_StreamRecordsServer) error {
				return transport.StatusError(codes.Unavailable, "jitter test: forced disconnect")
			})

			sleeper := newFakeSleeper()
			cl := newClient(t, ts.dialFn, nil, sleeper,
				func() float64 { return c.randVal },
				func(cfg *transport.Config) {
					cfg.BackoffBase = base
					cfg.BackoffMax  = maxD
					cfg.BackoffMul  = 2.0
					cfg.JitterFrac  = jitter
				})

			cancel, done := runClient(cl)
			defer func() { cancel(); <-done }()

			// Collect the first delay (attempt 0 → nominal = base).
			delays := sleeper.WaitDelays(t, 1, 3*time.Second)
			cancel()
			<-done

			want := time.Duration(float64(base) * c.wantMul)
			tol  := time.Duration(float64(want) * tolerance)
			lo   := want - tol
			hi   := want + tol
			if delays[0] < lo || delays[0] > hi {
				t.Errorf("delay=%v want~%v (%v ± %v%%) [rand=%v, jitter=%v]",
					delays[0], want, want, int(tolerance*100), c.randVal, jitter)
			}
		})
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestReconnectBackoffResetsOnHealthyStream
// ─────────────────────────────────────────────────────────────────────────────

// TestReconnectBackoffResetsOnHealthyStream verifies that when a stream
// successfully receives at least one server ack (i.e., is "healthy"), the
// attempt counter resets to 0 so subsequent reconnects begin from BackoffBase.
//
// Scenario (base=50ms, max=400ms, no jitter):
//
//	Dial 1: server closes stream before any ack → sleep(50ms), attempt=1
//	Dial 2: server closes stream before any ack → sleep(100ms), attempt=2
//	Dial 3: server acks snapshot → connected=true; server then closes stream
//	        → attempt resets to 0 → sleep(50ms), attempt=1
//	Dial 4: server closes stream before any ack → sleep(100ms), attempt=2
//
// Expected delays: [50, 100, 50, 100]ms
func TestReconnectBackoffResetsOnHealthyStream(t *testing.T) {
	t.Parallel()

	ts := newTestServer(t)
	sleeper := newFakeSleeper()

	var callCount atomic.Int32
	ts.mock.setHandle(func(s transport.IngestService_StreamRecordsServer) error {
		n := int(callCount.Add(1))
		switch {
		case n == 1 || n == 2 || n == 4:
			// Fail before any ack → attempt counter does NOT reset.
			return transport.StatusError(codes.Unavailable, "stream fail")
		default: // n == 3 (and any beyond)
			// Ack the snapshot, then close cleanly → attempt counter resets.
			msg, err := s.Recv()
			if err != nil {
				return err
			}
			_ = msg
			if err := s.Send(&wrapperspb.BytesValue{Value: []byte("ack")}); err != nil {
				return err
			}
			return nil // clean close
		}
	})

	snapFn := func() []flusher.Record { return makeSnapshotRecords("snap-reset-stream") }

	c := newClient(t, ts.dialFn, snapFn, sleeper, nil, func(cfg *transport.Config) {
		cfg.BackoffBase = 50 * time.Millisecond
		cfg.BackoffMax  = 400 * time.Millisecond
		cfg.BackoffMul  = 2.0
		cfg.JitterFrac  = 0.0
	})

	cancel, done := runClient(c)
	defer func() { cancel(); <-done }()

	delays := sleeper.WaitDelays(t, 4, 5*time.Second)
	cancel()
	<-done

	want := []time.Duration{50, 100, 50, 100}
	for i, ms := range want {
		if i >= len(delays) {
			t.Errorf("delay[%d] missing", i)
			continue
		}
		wantD := ms * time.Millisecond
		if delays[i] != wantD {
			t.Errorf("delay[%d] = %v, want %v", i, delays[i], wantD)
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestReconnectSnapshotBeforeIncrementalBatches
// ─────────────────────────────────────────────────────────────────────────────

// TestReconnectSnapshotBeforeIncrementalBatches verifies that after a forced
// stream disconnect the client always emits a fresh snapshot BEFORE delivering
// any queued incremental batches to the mock server.
//
// Scenario:
//  1. Stream 1: server acks the snapshot and then forces a disconnect.
//  2. An incremental batch (incr-001) is already in the send queue.
//  3. Stream 2: the client must send a NEW snapshot first, then incr-001.
//
// The test checks payload ordering on stream 2: snapshot must precede the
// incremental batch, and the snapshot UID must differ between stream 1 and
// stream 2 (snapshotFn is called fresh each time).
func TestReconnectSnapshotBeforeIncrementalBatches(t *testing.T) {
	t.Parallel()

	ts := newTestServer(t)
	rec := newRecorder()

	var streamNum atomic.Int32

	ts.mock.setHandle(func(s transport.IngestService_StreamRecordsServer) error {
		n := int(streamNum.Add(1))
		for {
			msg, err := s.Recv()
			if err == io.EOF {
				return nil
			}
			if err != nil {
				return err
			}
			rec.record(msg.Value)
			if err := s.Send(&wrapperspb.BytesValue{Value: []byte("ack")}); err != nil {
				return err
			}
			if n == 1 {
				// After acking the first message (snapshot) on stream 1, force a disconnect.
				return transport.StatusError(codes.Internal, "forced disconnect after snap")
			}
			// Stream 2+: keep acking.
		}
	})

	// snapshotFn increments a counter so each call returns a distinct UID.
	var snapCounter atomic.Int32
	snapFn := func() []flusher.Record {
		uid := "reconnect-snap-" + func() string {
			n := snapCounter.Add(1)
			return string(rune('0' + n))
		}()
		return makeSnapshotRecords(uid)
	}

	sleeper := newFakeSleeper()
	c := newClient(t, ts.dialFn, snapFn, sleeper, nil, func(cfg *transport.Config) {
		cfg.BackoffBase = 10 * time.Millisecond
		cfg.BackoffMax  = 10 * time.Millisecond
	})

	cancel, done := runClient(c)
	defer func() { cancel(); <-done }()

	// Let the client connect and ack the stream 1 snapshot.
	time.Sleep(60 * time.Millisecond)

	// Push an incremental batch — it must arrive on stream 2 AFTER the new snapshot.
	_ = c.SendBatch(context.Background(), makeObsBatch("incr-001", false))

	// Expect: stream-1 snapshot + stream-2 snapshot + incr-001 = 3 messages.
	payloads := rec.WaitN(t, 3, 5*time.Second)
	cancel()
	<-done

	// payloads[0]: stream 1 snapshot — must be a snapshot.
	if !batchIsSnapshot(t, payloads[0]) {
		t.Errorf("payloads[0] should be a snapshot batch; got non-snapshot")
	}

	// payloads[1]: stream 2 snapshot — re-emitted BEFORE the incremental batch.
	if !batchIsSnapshot(t, payloads[1]) {
		t.Errorf("payloads[1] should be a snapshot batch; got non-snapshot (snapshot must come before incremental)")
	}

	// The two snapshots must be distinct (snapshotFn is called fresh each time).
	uid0 := batchUIDs(t, payloads[0])
	uid1 := batchUIDs(t, payloads[1])
	if len(uid0) == 0 || len(uid1) == 0 {
		t.Errorf("snapshot payloads have no UIDs: payloads[0]=%v payloads[1]=%v", uid0, uid1)
	} else if uid0[0] == uid1[0] {
		t.Errorf("stream 1 and stream 2 snapshot UIDs are identical (%q): snapshotFn should return fresh data", uid0[0])
	}

	// payloads[2]: incremental batch — must arrive AFTER the stream 2 snapshot.
	uid2 := batchUIDs(t, payloads[2])
	if len(uid2) != 1 || uid2[0] != "incr-001" {
		t.Errorf("payloads[2] UIDs = %v, want [incr-001]", uid2)
	}
}
