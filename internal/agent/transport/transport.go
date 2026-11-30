// Package transport implements the gRPC streaming transport for the KubeScope agent.
//
// The Client connects to the KubeScope backend IngestService and streams
// JSON-encoded flusher.Batch messages over a long-lived bidirectional-streaming
// RPC. The server sends an acknowledgement byte after successfully processing
// each batch; the client clears the "in-flight" batch only after receiving the
// ack, providing at-least-once delivery while the agent process is alive.
//
// # Reliability guarantees
//
//   - Exponential-backoff reconnection: 1 s → 30 s with ±30 % jitter.
//   - Snapshot-first reconnect: on each (re)connection the client calls
//     snapshotFn, builds a snapshot batch, and sends it before resuming
//     incremental batch delivery.
//   - At-least-once delivery (while the process is alive): the inFlight batch is
//     held in memory and re-delivered on the next successful reconnect when no
//     ack was received before the stream failed. The backend must deduplicate by
//     idempotency key.
//
// # Connection health tracking
//
// The Client considers a stream "connected" (healthy) only after it receives at
// least one server ack on that stream. When a stream is healthy (connected=true)
// and later fails, the exponential-backoff attempt counter is reset to 0 so that
// the next reconnect cycle starts from BackoffBase. Streams that fail before any
// ack is received do NOT reset the counter.
//
// A dedicated reader goroutine continuously calls RecvMsg on the stream so that
// server-side errors and clean closures are detected immediately, even when the
// client has no batches to send.
//
// # Wire format
//
//   - Client → Server: proto-encoded wrapperspb.BytesValue{Value: jsonBatch}
//     where jsonBatch is a JSON-encoded flusher.Batch.
//   - Server → Client: proto-encoded wrapperspb.BytesValue{Value: []byte("ack")}
//     sent once per received batch to confirm processing.
//
// # Authentication
//
// A static API key is sent as "Authorization: Bearer <key>" metadata on every
// stream. TLS is optional; insecure.NewCredentials() is used when TLSEnabled
// is false.
package transport

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"sync"
	"sync/atomic"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/wrapperspb"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
)

// ─────────────────────────────────────────────────────────────────────────────
// gRPC service constants
// ─────────────────────────────────────────────────────────────────────────────

// StreamRecordsMethod is the full gRPC method path for the ingest stream.
const StreamRecordsMethod = "/kubescope.v1.IngestService/StreamRecords"

// ingestStreamDesc describes the StreamRecords bidirectional-streaming RPC.
// Both sides may send messages: the client sends batches, the server sends acks.
var ingestStreamDesc = grpc.StreamDesc{
	StreamName:    "StreamRecords",
	ClientStreams: true, // agent sends batches
	ServerStreams: true, // backend sends per-batch acks
}

// ─────────────────────────────────────────────────────────────────────────────
// Server-side types — used by the test mock and, in production, the backend
// ─────────────────────────────────────────────────────────────────────────────

// IngestServiceServer is the server-side interface for receiving record batches.
// Register implementations with RegisterIngestServiceServer.
type IngestServiceServer interface {
	StreamRecords(IngestService_StreamRecordsServer) error
}

// IngestService_StreamRecordsServer is the server-side streaming interface.
type IngestService_StreamRecordsServer interface {
	// Recv returns the next batch from the client.
	// Returns io.EOF when the client has closed its send half.
	Recv() (*wrapperspb.BytesValue, error)
	// Send sends an ack to the client.
	Send(*wrapperspb.BytesValue) error
	grpc.ServerStream
}

// RegisterIngestServiceServer registers srv with s.
func RegisterIngestServiceServer(s *grpc.Server, srv IngestServiceServer) {
	s.RegisterService(&ingestServiceDesc, srv)
}

// ingestServiceDesc is the hand-crafted gRPC ServiceDesc for IngestService.
var ingestServiceDesc = grpc.ServiceDesc{
	ServiceName: "kubescope.v1.IngestService",
	HandlerType: (*IngestServiceServer)(nil),
	Methods:     []grpc.MethodDesc{},
	Streams: []grpc.StreamDesc{
		{
			StreamName:    "StreamRecords",
			Handler:       streamRecordsHandler,
			ClientStreams: true,
			ServerStreams: true,
		},
	},
	Metadata: "",
}

func streamRecordsHandler(srv interface{}, stream grpc.ServerStream) error {
	return srv.(IngestServiceServer).StreamRecords(&ingestServiceStreamServer{stream})
}

type ingestServiceStreamServer struct{ grpc.ServerStream }

func (s *ingestServiceStreamServer) Recv() (*wrapperspb.BytesValue, error) {
	m := new(wrapperspb.BytesValue)
	if err := s.ServerStream.RecvMsg(m); err != nil {
		return nil, err
	}
	return m, nil
}

func (s *ingestServiceStreamServer) Send(v *wrapperspb.BytesValue) error {
	return s.ServerStream.SendMsg(v)
}

// ─────────────────────────────────────────────────────────────────────────────
// SnapshotFn
// ─────────────────────────────────────────────────────────────────────────────

// SnapshotFn returns the current resource state as flusher.Record values. It is
// called on each (re)connection before incremental delivery resumes.
type SnapshotFn func() []flusher.Record

// ─────────────────────────────────────────────────────────────────────────────
// Sleeper — injectable for testing
// ─────────────────────────────────────────────────────────────────────────────

// Sleeper abstracts backoff sleeping so tests can record delays without real waits.
type Sleeper interface {
	Sleep(ctx context.Context, d time.Duration) error
}

// RealSleeper is the production Sleeper.
type RealSleeper struct{}

func (RealSleeper) Sleep(ctx context.Context, d time.Duration) error {
	select {
	case <-time.After(d):
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Conn / DialFn — injectable for testing
// ─────────────────────────────────────────────────────────────────────────────

// Conn is the subset of *grpc.ClientConn used by the Client.
// *grpc.ClientConn satisfies this interface.
type Conn interface {
	NewStream(ctx context.Context, desc *grpc.StreamDesc, method string, opts ...grpc.CallOption) (grpc.ClientStream, error)
	Close() error
}

// DialFn opens a gRPC connection. The default uses grpc.NewClient; tests inject
// a bufconn-backed dialer or a function that returns errors to simulate failures.
type DialFn func(ctx context.Context, target string, opts ...grpc.DialOption) (Conn, error)

// ─────────────────────────────────────────────────────────────────────────────
// Config
// ─────────────────────────────────────────────────────────────────────────────

// Config holds transport configuration.
type Config struct {
	// Address is the gRPC host:port of the KubeScope backend ingest server.
	Address string
	// APIKey is the static bearer token. Empty string disables the header.
	APIKey string
	// TLSEnabled controls TLS. When false, insecure.NewCredentials() is used.
	TLSEnabled bool

	// Backoff parameters.
	BackoffBase time.Duration // initial delay; default 1 s
	BackoffMax  time.Duration // cap; default 30 s
	BackoffMul  float64       // multiplier per attempt; default 2.0
	JitterFrac  float64       // ±fraction of computed delay; default 0.3

	// SendQueueDepth is the channel capacity between SendBatch and Run; default 64.
	SendQueueDepth int
}

// DefaultConfig returns a Config with production-ready defaults.
func DefaultConfig() Config {
	return Config{
		TLSEnabled:     true,
		BackoffBase:    1 * time.Second,
		BackoffMax:     30 * time.Second,
		BackoffMul:     2.0,
		JitterFrac:     0.3,
		SendQueueDepth: 64,
	}
}

func (c Config) withDefaults() Config {
	if c.BackoffBase <= 0 {
		c.BackoffBase = 1 * time.Second
	}
	if c.BackoffMax <= 0 {
		c.BackoffMax = 30 * time.Second
	}
	if c.BackoffMul <= 0 {
		c.BackoffMul = 2.0
	}
	if c.JitterFrac < 0 {
		c.JitterFrac = 0
	}
	if c.SendQueueDepth <= 0 {
		c.SendQueueDepth = 64
	}
	return c
}

// ─────────────────────────────────────────────────────────────────────────────
// Client
// ─────────────────────────────────────────────────────────────────────────────

// Client is the gRPC transport for the KubeScope agent.
//
// It implements flusher.Sink by enqueuing batches into a channel that the Run
// goroutine drains over a long-lived bidirectional gRPC stream.
//
// The zero value is not usable; always construct with New.
type Client struct {
	cfg        Config
	snapshotFn SnapshotFn

	// sendQueue is the channel from SendBatch → Run goroutine.
	sendQueue chan flusher.Batch

	// inFlight is the batch currently being delivered.
	// Set before sendBatch is called; cleared only after the server ack arrives.
	// On reconnect, inFlight is re-sent before new batches (at-least-once).
	mu       sync.Mutex
	inFlight *flusher.Batch

	// atomicConnected tracks whether the current gRPC stream has received at
	// least one server ack (1 = connected, 0 = not connected).
	// Written by runStream (set to 1 on first ack, deferred to 0 on exit).
	// Read by Connected() for the /readyz health probe.
	atomicConnected int32

	// Injectable deps.
	dialFn  DialFn
	sleeper Sleeper
	randFn  func() float64 // [0, 1)
}

// Ensure Client implements flusher.Sink at compile time.
var _ flusher.Sink = (*Client)(nil)

// Connected reports whether the current gRPC stream is healthy — i.e. whether
// at least one server ack has been received on the stream that is currently
// active.
//
// Returns false when:
//   - Run has not yet been called.
//   - The agent is between reconnects (backoff sleep).
//   - The current stream has not yet received any ack from the backend.
//
// Safe for concurrent use from any goroutine; the health probe calls this from
// an HTTP handler goroutine while Run is blocking in the gRPC stream loop.
func (c *Client) Connected() bool {
	return atomic.LoadInt32(&c.atomicConnected) == 1
}

// New creates a Client.
//
//   - cfg:        transport config; zero-value fields get sensible defaults.
//   - snapshotFn: called on each (re)connect to build the startup snapshot.
//   - dialFn:     nil → production grpc.NewClient dialer.
//   - sleeper:    nil → RealSleeper{}.
//   - randFn:     nil → package-level production RNG.
func New(cfg Config, snapshotFn SnapshotFn, dialFn DialFn, sleeper Sleeper, randFn func() float64) *Client {
	cfg = cfg.withDefaults()
	if dialFn == nil {
		dialFn = productionDialFn
	}
	if sleeper == nil {
		sleeper = RealSleeper{}
	}
	if randFn == nil {
		randFn = productionRandFloat64
	}
	return &Client{
		cfg:        cfg,
		snapshotFn: snapshotFn,
		sendQueue:  make(chan flusher.Batch, cfg.SendQueueDepth),
		dialFn:     dialFn,
		sleeper:    sleeper,
		randFn:     randFn,
	}
}

// SendBatch implements flusher.Sink.
//
// Enqueues batch for async delivery by Run. Blocks only when the send queue is
// full; returns ctx.Err() if the context is cancelled while waiting.
func (c *Client) SendBatch(ctx context.Context, batch flusher.Batch) error {
	select {
	case c.sendQueue <- batch:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Run starts the gRPC stream loop and blocks until ctx is cancelled.
//
// On each stream failure the loop:
//  1. Checks whether the stream was healthy (at least one ack received).
//  2. If healthy, resets the attempt counter (backoff starts over from base).
//  3. Computes and applies exponential-backoff delay.
//  4. Reconnects, emits a fresh snapshot, re-delivers any in-flight batch, then
//     resumes processing the send queue.
//
// Run must be called exactly once, in a dedicated goroutine.
func (c *Client) Run(ctx context.Context) {
	var attempt int
	for {
		if ctx.Err() != nil {
			return
		}

		connected, _ := c.runStream(ctx)

		if ctx.Err() != nil {
			return
		}

		if connected {
			// The stream was healthy (≥1 ack received). Reset backoff so the
			// next reconnect starts from BackoffBase.
			attempt = 0
		}

		delay := c.computeBackoff(attempt)
		attempt++

		if sleepErr := c.sleeper.Sleep(ctx, delay); sleepErr != nil {
			return
		}
	}
}

// runStream performs one connection lifecycle:
//
//  1. Dial.
//  2. Open the bidirectional stream.
//  3. Launch the reader goroutine (acks + error detection).
//  4. Send snapshot batch and wait for ack.
//  5. Re-deliver inFlight and wait for ack (at-least-once).
//  6. Drain sendQueue; wait for ack after each batch.
//
// Returns connected=true when at least one server ack was received on this
// stream (i.e., the stream was healthy). Returns nil when ctx is cancelled.
func (c *Client) runStream(ctx context.Context) (connected bool, err error) {
	// Mark the stream as disconnected on entry and ensure it is marked
	// disconnected again when this stream lifecycle ends (error, EOF, or ctx
	// cancel). The health /readyz probe reads this value to determine readiness.
	atomic.StoreInt32(&c.atomicConnected, 0)
	defer atomic.StoreInt32(&c.atomicConnected, 0)

	var dialOpts []grpc.DialOption
	if !c.cfg.TLSEnabled {
		dialOpts = append(dialOpts, grpc.WithTransportCredentials(insecure.NewCredentials()))
	}

	conn, err := c.dialFn(ctx, c.cfg.Address, dialOpts...)
	if err != nil {
		return false, fmt.Errorf("transport: dial %q: %w", c.cfg.Address, err)
	}
	defer conn.Close()

	// Build outgoing context with API-key auth header.
	streamCtx := ctx
	if c.cfg.APIKey != "" {
		md := metadata.New(map[string]string{
			"authorization": "Bearer " + c.cfg.APIKey,
		})
		streamCtx = metadata.NewOutgoingContext(ctx, md)
	}

	stream, err := conn.NewStream(streamCtx, &ingestStreamDesc, StreamRecordsMethod)
	if err != nil {
		return false, fmt.Errorf("transport: open stream: %w", err)
	}

	// ── Reader goroutine ─────────────────────────────────────────────────────
	//
	// Continuously reads from the server so that acks and error signals are
	// detected immediately, even when the client has no batches pending. When
	// the server closes the stream (error or clean EOF), the goroutine sends to
	// errCh, unblocking any waitAck call and the main select loop.
	ackCh := make(chan struct{}, 128) // buffered: one token per ack
	errCh := make(chan error, 1)      // capacity 1: first error wins

	go func() {
		for {
			m := new(wrapperspb.BytesValue)
			if recvErr := stream.RecvMsg(m); recvErr != nil {
				select {
				case errCh <- recvErr:
				default: // errCh already has an error; ignore duplicate
				}
				return
			}
			select {
			case ackCh <- struct{}{}:
			default:
			}
		}
	}()

	// waitAck blocks until the server sends an ack, the stream errors, or ctx
	// is cancelled. It sets connected=true on the first ack received and marks
	// the client as connected (for the /readyz health probe).
	waitAck := func() error {
		select {
		case <-ackCh:
			connected = true
			// Advertise the healthy connection to the readiness probe.
			atomic.StoreInt32(&c.atomicConnected, 1)
			return nil
		case e := <-errCh:
			return e
		case <-ctx.Done():
			return ctx.Err()
		}
	}

	// ── 1. Emit snapshot ─────────────────────────────────────────────────────
	records := c.snapshotFn()
	if len(records) > 0 {
		snap := flusher.Batch{Records: records}
		if err := c.sendBatch(stream, snap); err != nil {
			return connected, fmt.Errorf("transport: snapshot send: %w", err)
		}
		if err := waitAck(); err != nil {
			return connected, fmt.Errorf("transport: snapshot ack: %w", err)
		}
	}

	// ── 2. Re-deliver in-flight batch (at-least-once) ────────────────────────
	c.mu.Lock()
	inFlight := c.inFlight
	c.mu.Unlock()

	if inFlight != nil {
		if err := c.sendBatch(stream, *inFlight); err != nil {
			return connected, fmt.Errorf("transport: re-deliver in-flight send: %w", err)
		}
		if err := waitAck(); err != nil {
			return connected, fmt.Errorf("transport: re-deliver in-flight ack: %w", err)
		}
		c.mu.Lock()
		c.inFlight = nil
		c.mu.Unlock()
	}

	// ── 3. Drain send queue ───────────────────────────────────────────────────
	for {
		select {
		case <-ctx.Done():
			_ = stream.CloseSend()
			return connected, nil

		case e := <-errCh:
			// Server closed the stream unexpectedly.
			return connected, e

		case batch := <-c.sendQueue:
			// Mark as in-flight BEFORE sending. The batch is cleared only after
			// the ack arrives, ensuring re-delivery on the next reconnect.
			c.mu.Lock()
			b := batch
			c.inFlight = &b
			c.mu.Unlock()

			if err := c.sendBatch(stream, batch); err != nil {
				return connected, fmt.Errorf("transport: send batch: %w", err)
			}
			if err := waitAck(); err != nil {
				return connected, fmt.Errorf("transport: batch ack: %w", err)
			}

			// Ack received: batch delivered successfully.
			c.mu.Lock()
			c.inFlight = nil
			c.mu.Unlock()
		}
	}
}

// sendBatch serialises batch to JSON and sends it as a single gRPC message.
// The caller is responsible for calling waitAck to receive the server's ack.
func (c *Client) sendBatch(stream grpc.ClientStream, batch flusher.Batch) error {
	b, err := json.Marshal(batch)
	if err != nil {
		return fmt.Errorf("marshal batch: %w", err)
	}
	return stream.SendMsg(&wrapperspb.BytesValue{Value: b})
}

// computeBackoff returns the backoff delay for the given attempt number:
//
//	delay = clamp(base × mul^attempt, 0, max) × (1 ± jitterFrac)
func (c *Client) computeBackoff(attempt int) time.Duration {
	d := float64(c.cfg.BackoffBase) * math.Pow(c.cfg.BackoffMul, float64(attempt))
	if d > float64(c.cfg.BackoffMax) {
		d = float64(c.cfg.BackoffMax)
	}
	// Uniform jitter in [1-JitterFrac, 1+JitterFrac].
	jitterMul := 1.0 + c.cfg.JitterFrac*(2*c.randFn()-1.0)
	d *= jitterMul
	if d < 0 {
		d = 0
	}
	return time.Duration(d)
}

// ─────────────────────────────────────────────────────────────────────────────
// production helpers
// ─────────────────────────────────────────────────────────────────────────────

func productionDialFn(_ context.Context, target string, opts ...grpc.DialOption) (Conn, error) {
	return grpc.NewClient(target, opts...)
}

var (
	productionRandMu    sync.Mutex
	productionRandState = 0.6180339887
)

func productionRandFloat64() float64 {
	productionRandMu.Lock()
	defer productionRandMu.Unlock()
	productionRandState = math.Mod(productionRandState*1.6180339887+0.1415926535, 1.0)
	return productionRandState
}

// ─────────────────────────────────────────────────────────────────────────────
// helpers for tests
// ─────────────────────────────────────────────────────────────────────────────

// StatusError creates a gRPC status error. Used by test helpers.
func StatusError(code codes.Code, msg string) error {
	return status.Error(code, msg)
}

// ErrEOF is io.EOF, re-exported for test code that doesn't import "io".
var ErrEOF = io.EOF
