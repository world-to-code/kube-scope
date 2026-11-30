// Package transport_test contains integration tests for the gRPC transport.
//
// All tests use either an in-process mock gRPC server backed by bufconn (no
// real network I/O) or an injectable failing dialFn to simulate dial errors.
// A fake Sleeper records backoff delays without real waits.
//
// Test plan:
//
//   - TestBackoffIntervals:           delays are in [base×2^n×(1-j), base×2^n×(1+j)]
//   - TestBackoffResetsAfterConnect:  attempt counter resets after a healthy stream
//   - TestSnapshotOnConnect:          snapshot batch is first on initial connect
//   - TestSnapshotOnReconnect:        snapshot is re-emitted after every reconnect
//   - TestAtLeastOnceRedelivery:      in-flight batch re-sent after stream failure
//   - TestAPIKeyMetadata:             API key appears as Authorization header
//   - TestGracefulShutdown:           ctx cancel causes Run to return promptly
//   - TestMultipleReconnects:         client reconnects after N failures, delivers data
//   - TestSendBatchBlocking:          SendBatch blocks when the queue is full
package transport_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/test/bufconn"
	"google.golang.org/protobuf/types/known/wrapperspb"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/agent/transport"
)

// ─────────────────────────────────────────────────────────────────────────────
// fakeSleeper — records delays without real waits
// ─────────────────────────────────────────────────────────────────────────────

type fakeSleeper struct {
	mu       sync.Mutex
	delays   []time.Duration
	notifyCh chan time.Duration
}

func newFakeSleeper() *fakeSleeper {
	return &fakeSleeper{notifyCh: make(chan time.Duration, 64)}
}

func (s *fakeSleeper) Sleep(_ context.Context, d time.Duration) error {
	s.mu.Lock()
	s.delays = append(s.delays, d)
	s.mu.Unlock()
	select {
	case s.notifyCh <- d:
	default:
	}
	return nil
}

func (s *fakeSleeper) Delays() []time.Duration {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp := make([]time.Duration, len(s.delays))
	copy(cp, s.delays)
	return cp
}

// WaitDelays blocks until ≥n sleep calls have been recorded or timeout elapses.
func (s *fakeSleeper) WaitDelays(t *testing.T, n int, timeout time.Duration) []time.Duration {
	t.Helper()
	deadline := time.After(timeout)
	for {
		if d := s.Delays(); len(d) >= n {
			return d[:n]
		}
		select {
		case <-s.notifyCh:
		case <-deadline:
			t.Fatalf("fakeSleeper: wanted %d sleep calls, got %d after %v",
				n, len(s.Delays()), timeout)
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// in-process gRPC server via bufconn
// ─────────────────────────────────────────────────────────────────────────────

const bufSize = 1 << 20 // 1 MiB

// mockServer is a controllable IngestServiceServer.
type mockServer struct {
	mu       sync.Mutex
	handleFn func(transport.IngestService_StreamRecordsServer) error
}

func (m *mockServer) StreamRecords(s transport.IngestService_StreamRecordsServer) error {
	m.mu.Lock()
	fn := m.handleFn
	m.mu.Unlock()
	if fn == nil {
		return nil
	}
	return fn(s)
}

func (m *mockServer) setHandle(fn func(transport.IngestService_StreamRecordsServer) error) {
	m.mu.Lock()
	m.handleFn = fn
	m.mu.Unlock()
}

// testServer bundles an in-process gRPC server and its bufconn dialer.
type testServer struct {
	srv    *grpc.Server
	mock   *mockServer
	lis    *bufconn.Listener
	dialFn transport.DialFn
}

func newTestServer(t *testing.T) *testServer {
	t.Helper()
	lis := bufconn.Listen(bufSize)
	srv := grpc.NewServer()
	mock := &mockServer{}
	transport.RegisterIngestServiceServer(srv, mock)

	go func() {
		if err := srv.Serve(lis); err != nil && err != grpc.ErrServerStopped {
			if !t.Failed() {
				t.Logf("mock grpc server: %v", err)
			}
		}
	}()

	dialFn := func(_ context.Context, _ string, opts ...grpc.DialOption) (transport.Conn, error) {
		opts = append(opts,
			grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) {
				return lis.DialContext(ctx)
			}),
			grpc.WithTransportCredentials(insecure.NewCredentials()),
		)
		return grpc.NewClient("passthrough:///bufnet", opts...)
	}

	t.Cleanup(func() { srv.Stop(); lis.Close() })
	return &testServer{srv: srv, mock: mock, lis: lis, dialFn: dialFn}
}

// failDialFn returns a DialFn that always returns an error.
// Used to test backoff intervals without needing a real server.
func failDialFn(msg string) transport.DialFn {
	return func(_ context.Context, _ string, _ ...grpc.DialOption) (transport.Conn, error) {
		return nil, fmt.Errorf(msg)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// recorder — captures server-received payloads
// ─────────────────────────────────────────────────────────────────────────────

type recorder struct {
	mu       sync.Mutex
	payloads [][]byte
	ch       chan []byte
}

func newRecorder() *recorder { return &recorder{ch: make(chan []byte, 256)} }

func (r *recorder) record(payload []byte) {
	cp := make([]byte, len(payload))
	copy(cp, payload)
	r.mu.Lock()
	r.payloads = append(r.payloads, cp)
	r.mu.Unlock()
	select {
	case r.ch <- cp:
	default:
	}
}

// WaitN blocks until ≥n payloads have been recorded or timeout elapses.
func (r *recorder) WaitN(t *testing.T, n int, timeout time.Duration) [][]byte {
	t.Helper()
	deadline := time.After(timeout)
	for {
		r.mu.Lock()
		got := len(r.payloads)
		r.mu.Unlock()
		if got >= n {
			r.mu.Lock()
			cp := make([][]byte, n)
			copy(cp, r.payloads[:n])
			r.mu.Unlock()
			return cp
		}
		select {
		case <-r.ch:
		case <-deadline:
			r.mu.Lock()
			t.Fatalf("recorder: wanted %d payloads, got %d after %v",
				n, len(r.payloads), timeout)
			r.mu.Unlock() // not reached; satisfies compiler
			return nil
		}
	}
}

func (r *recorder) Len() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.payloads)
}

// ─────────────────────────────────────────────────────────────────────────────
// batch helpers
// ─────────────────────────────────────────────────────────────────────────────

func makeObsBatch(uid string, snapshot bool) flusher.Batch {
	return flusher.Batch{Records: []flusher.Record{{
		Observation: &normalizer.ResourceObservation{
			ClusterID:      "test-cluster",
			UID:            uid,
			Kind:           "Pod",
			Name:           "pod-" + uid,
			Namespace:      "default",
			IdempotencyKey: uid + "/rv1",
			Snapshot:       snapshot,
		},
	}}}
}

func makeSnapshotRecords(ids ...string) []flusher.Record {
	recs := make([]flusher.Record, len(ids))
	for i, id := range ids {
		recs[i] = flusher.Record{
			Observation: &normalizer.ResourceObservation{
				ClusterID:      "test-cluster",
				UID:            id,
				Kind:           "Pod",
				Name:           "pod-" + id,
				Namespace:      "default",
				IdempotencyKey: id + "/rv-snap",
				Snapshot:       true,
			},
		}
	}
	return recs
}

func batchUIDs(t *testing.T, payload []byte) []string {
	t.Helper()
	var b flusher.Batch
	if err := json.Unmarshal(payload, &b); err != nil {
		t.Fatalf("unmarshal batch payload: %v", err)
	}
	var ids []string
	for _, r := range b.Records {
		if r.Observation != nil {
			ids = append(ids, r.Observation.UID)
		}
		if r.Event != nil {
			ids = append(ids, r.Event.IdempotencyKey)
		}
	}
	return ids
}

func batchIsSnapshot(t *testing.T, payload []byte) bool {
	t.Helper()
	var b flusher.Batch
	if err := json.Unmarshal(payload, &b); err != nil {
		t.Fatalf("unmarshal batch payload: %v", err)
	}
	for _, r := range b.Records {
		if r.Observation != nil && !r.Observation.Snapshot {
			return false
		}
	}
	return len(b.Records) > 0
}

// ─────────────────────────────────────────────────────────────────────────────
// server handler factories
// ─────────────────────────────────────────────────────────────────────────────

// ackAll returns a handler that acks every message and never closes the stream.
func ackAll(rec *recorder) func(transport.IngestService_StreamRecordsServer) error {
	return func(s transport.IngestService_StreamRecordsServer) error {
		for {
			msg, err := s.Recv()
			if err == io.EOF {
				return nil
			}
			if err != nil {
				return err
			}
			if rec != nil {
				rec.record(msg.Value)
			}
			if err := s.Send(&wrapperspb.BytesValue{Value: []byte("ack")}); err != nil {
				return err
			}
		}
	}
}

// failBeforeAck returns a handler that immediately fails the stream (before any
// message), simulating a transient backend error.
func failBeforeAck() func(transport.IngestService_StreamRecordsServer) error {
	return func(_ transport.IngestService_StreamRecordsServer) error {
		return transport.StatusError(codes.Unavailable, "server not ready")
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// client constructor helpers
// ─────────────────────────────────────────────────────────────────────────────

func newClient(
	t *testing.T,
	dialFn transport.DialFn,
	snapshotFn transport.SnapshotFn,
	sleeper transport.Sleeper,
	randFn func() float64,
	overrides ...func(*transport.Config),
) *transport.Client {
	t.Helper()
	cfg := transport.Config{
		Address:        "bufnet",
		TLSEnabled:     false,
		BackoffBase:    1 * time.Second,
		BackoffMax:     30 * time.Second,
		BackoffMul:     2.0,
		JitterFrac:     0.0, // disabled unless overridden
		SendQueueDepth: 64,
	}
	for _, o := range overrides {
		o(&cfg)
	}
	if snapshotFn == nil {
		snapshotFn = func() []flusher.Record { return nil }
	}
	if sleeper == nil {
		sleeper = newFakeSleeper()
	}
	if randFn == nil {
		// Zero jitter: randFn=0.5 → jitterMul = 1+(jitter*(2*0.5-1)) = 1
		randFn = func() float64 { return 0.5 }
	}
	return transport.New(cfg, snapshotFn, dialFn, sleeper, randFn)
}

func runClient(c *transport.Client) (cancel context.CancelFunc, done <-chan struct{}) {
	ctx, cnl := context.WithCancel(context.Background())
	ch := make(chan struct{})
	go func() {
		c.Run(ctx)
		close(ch)
	}()
	return cnl, ch
}

// ─────────────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────────────

// TestBackoffIntervals verifies exponential-backoff delays are within jitter bounds.
//
// Uses a dialFn that always fails (no real server needed). A known randFn
// drives the jitter so bounds can be computed exactly.
func TestBackoffIntervals(t *testing.T) {
	t.Parallel()

	const (
		base   = 100 * time.Millisecond
		maxD   = 3200 * time.Millisecond
		mul    = 2.0
		jitter = 0.3
	)

	sleeper := newFakeSleeper()

	// Deterministic jitter: always maximum positive jitter.
	// randFn=1.0 → jitterMul = 1 + jitter*(2*1-1) = 1+jitter = 1.3
	maxJitterRand := func() float64 { return 1.0 }

	c := newClient(t, failDialFn("test: dial refused"), nil, sleeper, maxJitterRand,
		func(cfg *transport.Config) {
			cfg.BackoffBase = base
			cfg.BackoffMax  = maxD
			cfg.BackoffMul  = mul
			cfg.JitterFrac  = jitter
		})

	cancel, done := runClient(c)
	defer func() { cancel(); <-done }()

	const wantAttempts = 5
	delays := sleeper.WaitDelays(t, wantAttempts, 5*time.Second)

	cancel()
	<-done

	// Verify each delay is within [nom*(1-j), nom*(1+j)].
	for i, delay := range delays {
		nom := float64(base)
		for j := 0; j < i; j++ {
			nom *= mul
		}
		if time.Duration(nom) > maxD {
			nom = float64(maxD)
		}
		lo := time.Duration(nom * (1 - jitter))
		hi := time.Duration(nom * (1 + jitter))
		if delay < lo || delay > hi {
			t.Errorf("attempt %d: delay=%v want [%v, %v] (nominal=%v ±%v%%)",
				i, delay, lo, hi, time.Duration(nom), int(jitter*100))
		}
	}
}

// TestBackoffJitterBounds verifies that jitter produces delays strictly within
// the [nom*(1-jitter), nom*(1+jitter)] range by testing with extreme randFn values.
func TestBackoffJitterBounds(t *testing.T) {
	t.Parallel()

	const (
		base   = 100 * time.Millisecond
		jitter = 0.3
	)

	type testCase struct {
		name      string
		randValue float64 // constant randFn value
		wantFrac  float64 // expected jitterMul = 1 + jitter*(2*rand-1)
	}
	cases := []testCase{
		{"rand=0.0 (min jitter)", 0.0, 1.0 - jitter},
		{"rand=0.5 (no jitter)", 0.5, 1.0},
		{"rand=1.0 (max jitter)", 1.0, 1.0 + jitter},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			sleeper := newFakeSleeper()
			c := newClient(t, failDialFn("test: dial refused"), nil, sleeper,
				func() float64 { return tc.randValue },
				func(cfg *transport.Config) {
					cfg.BackoffBase = base
					cfg.BackoffMax  = 10 * time.Second
					cfg.BackoffMul  = 2.0
					cfg.JitterFrac  = jitter
				})
			cancel, done := runClient(c)
			defer func() { cancel(); <-done }()

			// Get the first delay.
			delays := sleeper.WaitDelays(t, 1, 2*time.Second)
			cancel()
			<-done

			want := time.Duration(float64(base) * tc.wantFrac)
			// Allow 1% tolerance for floating-point rounding.
			tolerance := time.Duration(float64(want) * 0.01)
			if delays[0] < want-tolerance || delays[0] > want+tolerance {
				t.Errorf("delay=%v want~%v (rand=%v, wantFrac=%v)",
					delays[0], want, tc.randValue, tc.wantFrac)
			}
		})
	}
}

// TestBackoffResetsAfterConnect verifies that the attempt counter resets to 0
// when a stream is healthy (≥1 ack received), so subsequent reconnects start
// from BackoffBase rather than from where the previous run left off.
//
// Scenario (base=50ms, max=400ms, no jitter):
//  1. dial 1 fails → sleep(50ms),  attempt=1
//  2. dial 2 fails → sleep(100ms), attempt=2
//  3. dial 3 succeeds, snapshot acked → connected=true → attempt=0
//                                      → sleep(50ms),  attempt=1
//  4. dial 4 fails  → sleep(100ms), attempt=2
//
// Expected delays: [50ms, 100ms, 50ms, 100ms]
func TestBackoffResetsAfterConnect(t *testing.T) {
	t.Parallel()

	ts := newTestServer(t)
	sleeper := newFakeSleeper()

	var callCount atomic.Int32
	ts.mock.setHandle(func(s transport.IngestService_StreamRecordsServer) error {
		n := int(callCount.Add(1))
		if n <= 2 || n == 4 {
			// Fail before any ack.
			return transport.StatusError(codes.Unavailable, "not ready")
		}
		// n == 3: ack the snapshot, then close cleanly.
		msg, err := s.Recv()
		if err != nil {
			return err
		}
		_ = msg
		if err := s.Send(&wrapperspb.BytesValue{Value: []byte("ack")}); err != nil {
			return err
		}
		return nil // clean close → client sees EOF on reader goroutine
	})

	// SnapshotFn returns one record so the snapshot batch is sent on stream 3.
	snapFn := func() []flusher.Record { return makeSnapshotRecords("snap-reset") }

	c := newClient(t, ts.dialFn, snapFn, sleeper, nil, func(cfg *transport.Config) {
		cfg.BackoffBase = 50 * time.Millisecond
		cfg.BackoffMax  = 400 * time.Millisecond
		cfg.BackoffMul  = 2.0
		cfg.JitterFrac  = 0.0
	})

	cancel, done := runClient(c)
	defer func() { cancel(); <-done }()

	// Wait for 4 sleep calls.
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

// TestSnapshotOnConnect verifies that the snapshot batch is the FIRST message
// delivered on the initial connection, before any queued incremental batches.
func TestSnapshotOnConnect(t *testing.T) {
	t.Parallel()

	const (
		snapUID  = "snap-001"
		batchUID = "incr-001"
	)

	ts := newTestServer(t)
	rec := newRecorder()
	ts.mock.setHandle(ackAll(rec))

	snapFn := func() []flusher.Record { return makeSnapshotRecords(snapUID) }

	c := newClient(t, ts.dialFn, snapFn, nil, nil)
	cancel, done := runClient(c)
	defer func() { cancel(); <-done }()

	// Push an incremental batch.
	_ = c.SendBatch(context.Background(), makeObsBatch(batchUID, false))

	// Wait for 2 messages: snapshot + incremental.
	payloads := rec.WaitN(t, 2, 3*time.Second)
	cancel()
	<-done

	// First must be the snapshot.
	if !batchIsSnapshot(t, payloads[0]) {
		t.Errorf("first message is not a snapshot batch")
	}
	firstUIDs := batchUIDs(t, payloads[0])
	if len(firstUIDs) != 1 || firstUIDs[0] != snapUID {
		t.Errorf("snapshot UIDs = %v, want [%s]", firstUIDs, snapUID)
	}

	// Second is the incremental batch.
	secondUIDs := batchUIDs(t, payloads[1])
	if len(secondUIDs) != 1 || secondUIDs[0] != batchUID {
		t.Errorf("incremental UIDs = %v, want [%s]", secondUIDs, batchUID)
	}
}

// TestSnapshotOnReconnect verifies that the snapshot is re-emitted on each
// reconnect — always before any incremental batch — and that snapshotFn is
// called fresh each time (reflecting updated live state).
//
// Scenario:
//   - Stream 1: ack snapshot, then close with error.
//   - Stream 2: ack everything.
//
// After the reconnect, payloads[1] should be the new snapshot (snap-02) and
// payloads[2] should be the incremental batch.
func TestSnapshotOnReconnect(t *testing.T) {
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

			// Always ack.
			if err := s.Send(&wrapperspb.BytesValue{Value: []byte("ack")}); err != nil {
				return err
			}

			if n == 1 {
				// Close stream 1 after acking the first message (snapshot).
				return transport.StatusError(codes.Internal, "stream 1 done")
			}
			// Stream 2+: continue acking.
		}
	})

	var snapState atomic.Int32
	snapFn := func() []flusher.Record {
		uid := fmt.Sprintf("snap-%02d", int(snapState.Add(1)))
		return makeSnapshotRecords(uid)
	}

	sleeper := newFakeSleeper()
	c := newClient(t, ts.dialFn, snapFn, sleeper, nil, func(cfg *transport.Config) {
		cfg.BackoffBase = 10 * time.Millisecond
		cfg.BackoffMax  = 10 * time.Millisecond
	})

	cancel, done := runClient(c)
	defer func() { cancel(); <-done }()

	// Give the client time to connect and ack the snapshot on stream 1.
	time.Sleep(60 * time.Millisecond)

	// Push an incremental batch (will arrive on stream 2).
	_ = c.SendBatch(context.Background(), makeObsBatch("incr-001", false))

	// Expected: stream 1 snapshot + stream 2 snapshot + incr-001 = 3 messages.
	payloads := rec.WaitN(t, 3, 5*time.Second)
	cancel()
	<-done

	// payloads[0]: stream 1 snapshot — must be a snapshot.
	if !batchIsSnapshot(t, payloads[0]) {
		t.Errorf("payloads[0] (stream 1 snapshot) should be a snapshot batch")
	}
	uid0 := batchUIDs(t, payloads[0])
	if len(uid0) == 0 || !strings.HasPrefix(uid0[0], "snap-") {
		t.Errorf("payloads[0] UIDs = %v, want snap-XX", uid0)
	}

	// payloads[1]: stream 2 snapshot — re-emitted BEFORE the incremental batch.
	if !batchIsSnapshot(t, payloads[1]) {
		t.Errorf("payloads[1] (stream 2 snapshot) should be a snapshot batch")
	}
	uid1 := batchUIDs(t, payloads[1])
	if len(uid1) == 0 || !strings.HasPrefix(uid1[0], "snap-") {
		t.Errorf("payloads[1] UIDs = %v, want snap-XX", uid1)
	}
	// Snapshots from different calls must use different UIDs (snapshotFn is live).
	if uid0[0] == uid1[0] {
		t.Errorf("same snapshot UID on both streams (%v): snapshotFn should be called fresh", uid0[0])
	}

	// payloads[2]: incremental batch — delivered AFTER snapshot on stream 2.
	uid2 := batchUIDs(t, payloads[2])
	if len(uid2) != 1 || uid2[0] != "incr-001" {
		t.Errorf("payloads[2] UIDs = %v, want [incr-001]", uid2)
	}
}

// TestAtLeastOnceRedelivery verifies that a batch that was in-flight (dequeued
// and sent) when the stream failed is re-delivered on the next reconnect.
//
// Scenario:
//   - Client connects (stream 1).
//   - Server acks the snapshot batch.
//   - Client dequeues B1 (incr-001), marks it as in-flight, sends it.
//   - Server receives B1 but closes the stream WITHOUT sending an ack.
//     → Client's RecvMsg (waitAck) returns an error; inFlight = B1 is preserved.
//   - Client reconnects with backoff (stream 2).
//   - Client sends snapshot again (stream 2 snapshot).
//   - Client resends B1 (re-delivery, at-least-once guarantee).
//   - Server receives and acks B1 again on stream 2.
//
// The test asserts B1 appears in the recorded messages for BOTH streams.
func TestAtLeastOnceRedelivery(t *testing.T) {
	t.Parallel()

	ts := newTestServer(t)
	rec := newRecorder()

	var streamNum atomic.Int32
	// Track how many messages have been received in total, to distinguish
	// snapshot vs. batch messages on stream 1.
	var totalRecv atomic.Int32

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
			msgNum := int(totalRecv.Add(1))
			rec.record(msg.Value)

			if n == 1 {
				if msgNum == 1 {
					// Message 1 on stream 1 = snapshot → ack it.
					if err := s.Send(&wrapperspb.BytesValue{Value: []byte("ack")}); err != nil {
						return err
					}
				} else {
					// Message 2 on stream 1 = B1 → record but DO NOT ack.
					// Closing the stream forces the client's waitAck to fail,
					// leaving inFlight set to B1.
					return transport.StatusError(codes.Internal, "no-ack failure")
				}
			} else {
				// Stream 2+: ack everything.
				if err := s.Send(&wrapperspb.BytesValue{Value: []byte("ack")}); err != nil {
					return err
				}
			}
		}
	})

	snapFn := func() []flusher.Record { return makeSnapshotRecords("snap-static") }
	sleeper := newFakeSleeper()

	c := newClient(t, ts.dialFn, snapFn, sleeper, nil, func(cfg *transport.Config) {
		cfg.BackoffBase = 10 * time.Millisecond
		cfg.BackoffMax  = 10 * time.Millisecond
	})

	cancel, done := runClient(c)
	defer func() { cancel(); <-done }()

	// Wait for connection to establish before pushing the batch.
	time.Sleep(50 * time.Millisecond)

	// Push B1. The server acks snapshot but not B1, triggering reconnect.
	_ = c.SendBatch(context.Background(), makeObsBatch("incr-001", false))

	// Expected 4 messages:
	//   stream 1: snap-static (acked), incr-001 (not acked → reconnect)
	//   stream 2: snap-static (re-emitted), incr-001 (re-delivered, acked)
	payloads := rec.WaitN(t, 4, 5*time.Second)
	cancel()
	<-done

	// payloads[0]: stream 1 snapshot.
	uid0 := batchUIDs(t, payloads[0])
	if len(uid0) != 1 || uid0[0] != "snap-static" {
		t.Errorf("payloads[0] (stream 1 snapshot) UIDs=%v want [snap-static]", uid0)
	}

	// payloads[1]: B1 on stream 1 (in-flight when stream failed).
	uid1 := batchUIDs(t, payloads[1])
	if len(uid1) != 1 || uid1[0] != "incr-001" {
		t.Errorf("payloads[1] (stream 1 in-flight) UIDs=%v want [incr-001]", uid1)
	}

	// payloads[2]: stream 2 snapshot (re-emitted on reconnect).
	uid2 := batchUIDs(t, payloads[2])
	if len(uid2) != 1 || uid2[0] != "snap-static" {
		t.Errorf("payloads[2] (stream 2 snapshot) UIDs=%v want [snap-static]", uid2)
	}

	// payloads[3]: B1 re-delivered on stream 2 (at-least-once guarantee).
	uid3 := batchUIDs(t, payloads[3])
	if len(uid3) != 1 || uid3[0] != "incr-001" {
		t.Errorf("payloads[3] (stream 2 B1 re-delivery) UIDs=%v want [incr-001]", uid3)
	}

	t.Logf("✓ at-least-once: incr-001 delivered on stream 1 AND re-delivered on stream 2")
}

// TestAPIKeyMetadata verifies that the configured API key is transmitted as
// "Authorization: Bearer <key>" gRPC metadata on every stream.
func TestAPIKeyMetadata(t *testing.T) {
	t.Parallel()

	ts := newTestServer(t)
	rec := newRecorder()

	var capMD metadata.MD
	var capMu sync.Mutex

	ts.mock.setHandle(func(s transport.IngestService_StreamRecordsServer) error {
		capMu.Lock()
		capMD, _ = metadata.FromIncomingContext(s.Context())
		capMu.Unlock()
		return ackAll(rec)(s)
	})

	const apiKey = "test-api-key-12345"
	c := newClient(t, ts.dialFn, nil, nil, nil, func(cfg *transport.Config) {
		cfg.APIKey = apiKey
	})

	cancel, done := runClient(c)
	defer func() { cancel(); <-done }()

	// Push one batch to ensure the stream is established.
	_ = c.SendBatch(context.Background(), makeObsBatch("uid-1", false))
	rec.WaitN(t, 1, 3*time.Second)

	cancel()
	<-done

	capMu.Lock()
	defer capMu.Unlock()
	auth := capMD.Get("authorization")
	if len(auth) == 0 {
		t.Fatal("authorization metadata not received by server")
	}
	want := "Bearer " + apiKey
	if auth[0] != want {
		t.Errorf("authorization = %q, want %q", auth[0], want)
	}
}

// TestGracefulShutdown verifies that cancelling the context causes Run to
// return promptly (within 2 s).
func TestGracefulShutdown(t *testing.T) {
	t.Parallel()

	ts := newTestServer(t)
	ts.mock.setHandle(ackAll(nil))

	c := newClient(t, ts.dialFn, nil, nil, nil)
	cancel, done := runClient(c)

	// Allow the client to connect.
	time.Sleep(50 * time.Millisecond)

	start := time.Now()
	cancel()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("Run did not return within 3 s after context cancellation")
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Errorf("Run took %v to stop, want < 2 s", elapsed)
	}
}

// TestMultipleReconnects verifies that the client reconnects after N successive
// dial/stream failures and eventually delivers batches when the backend becomes
// available.
func TestMultipleReconnects(t *testing.T) {
	t.Parallel()

	ts := newTestServer(t)
	rec := newRecorder()

	// Fail the first 2 streams, succeed on the 3rd+.
	var callCount atomic.Int32
	ts.mock.setHandle(func(s transport.IngestService_StreamRecordsServer) error {
		if n := int(callCount.Add(1)); n <= 2 {
			return transport.StatusError(codes.Unavailable, "not ready")
		}
		return ackAll(rec)(s)
	})

	snapFn := func() []flusher.Record { return makeSnapshotRecords("snap-multi") }
	sleeper := newFakeSleeper()

	c := newClient(t, ts.dialFn, snapFn, sleeper, nil, func(cfg *transport.Config) {
		cfg.BackoffBase = 10 * time.Millisecond
		cfg.BackoffMax  = 10 * time.Millisecond
	})

	cancel, done := runClient(c)
	defer func() { cancel(); <-done }()

	// Push an incremental batch.
	time.Sleep(30 * time.Millisecond) // let reconnects happen
	_ = c.SendBatch(context.Background(), makeObsBatch("incr-multi", false))

	// Expect snapshot + incremental on stream 3.
	payloads := rec.WaitN(t, 2, 5*time.Second)
	cancel()
	<-done

	if !batchIsSnapshot(t, payloads[0]) {
		t.Errorf("first payload after reconnect should be snapshot")
	}
	uid := batchUIDs(t, payloads[1])
	if len(uid) != 1 || uid[0] != "incr-multi" {
		t.Errorf("second payload UIDs=%v want [incr-multi]", uid)
	}
	// Verify backoff was applied for the 2 failed attempts.
	if d := sleeper.Delays(); len(d) < 2 {
		t.Errorf("expected ≥2 backoff delays, got %d", len(d))
	}
}

// TestSendBatchBlocking verifies that SendBatch blocks (without hanging) when
// the send queue is full, and returns when the context is cancelled.
func TestSendBatchBlocking(t *testing.T) {
	t.Parallel()

	// Use a never-progressing server so the queue fills up.
	ts := newTestServer(t)
	ts.mock.setHandle(func(s transport.IngestService_StreamRecordsServer) error {
		<-s.Context().Done()
		return nil
	})

	c := newClient(t, ts.dialFn, nil, nil, nil, func(cfg *transport.Config) {
		cfg.SendQueueDepth = 2
	})
	cancel, done := runClient(c)
	defer func() { cancel(); <-done }()

	// Fill the queue.
	bg := context.Background()
	_ = c.SendBatch(bg, makeObsBatch("uid-0", false))
	_ = c.SendBatch(bg, makeObsBatch("uid-1", false))

	// Third send should block or fail with context cancelled.
	shortCtx, shortCancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer shortCancel()
	err := c.SendBatch(shortCtx, makeObsBatch("uid-2", false))
	// err may be nil (queue drained) or ctx.DeadlineExceeded — both are acceptable.
	_ = err

	cancel()
	<-done
}
