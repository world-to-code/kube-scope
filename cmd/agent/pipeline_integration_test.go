// pipeline_integration_test.go — end-to-end pipeline wiring test for main.go.
//
// This file lives in package main so it can access the unexported types
// combinedSink and muxHandler that are defined in main.go. It exercises
// the full record path:
//
//	muxHandler.OnAdd (synthetic resource events)
//	  → normalizer.Normalizer (builds ResourceObservation)
//	    → combinedSink.Push (wraps in flusher.Record)
//	      → buffer.RingBuffer (in-memory queue)
//	        → flusher.Flusher (periodic batch flush)
//	          → transport.Client.SendBatch (gRPC delivery)
//	            → in-process bufconn server (records payloads)
//
// No real Kubernetes API server or network is required: the informer factory
// is not started (we call handler methods directly), and the gRPC server is an
// in-process bufconn listener.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"sync"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/test/bufconn"
	"google.golang.org/protobuf/types/known/wrapperspb"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"

	"github.com/world-to-code/kube-scope/internal/agent/buffer"
	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/agent/informer"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/agent/transport"
)

// ─────────────────────────────────────────────────────────────────────────────
// In-process gRPC server helpers
// ─────────────────────────────────────────────────────────────────────────────

// pipelineTestServer is a minimal IngestServiceServer used by pipeline
// integration tests.  It acks every batch and records the raw protobuf payload.
type pipelineTestServer struct {
	mu       sync.Mutex
	payloads [][]byte
	notifyCh chan struct{}
}

func newPipelineTestServer() *pipelineTestServer {
	return &pipelineTestServer{notifyCh: make(chan struct{}, 256)}
}

// StreamRecords implements transport.IngestServiceServer.
func (s *pipelineTestServer) StreamRecords(stream transport.IngestService_StreamRecordsServer) error {
	for {
		msg, err := stream.Recv()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		cp := make([]byte, len(msg.Value))
		copy(cp, msg.Value)

		s.mu.Lock()
		s.payloads = append(s.payloads, cp)
		s.mu.Unlock()

		select {
		case s.notifyCh <- struct{}{}:
		default:
		}

		if err := stream.Send(&wrapperspb.BytesValue{Value: []byte("ack")}); err != nil {
			return err
		}
	}
}

// waitPayloads blocks until at least n payloads have been received or the
// timeout expires.  It returns the first n recorded payloads.
func (s *pipelineTestServer) waitPayloads(t *testing.T, n int, timeout time.Duration) [][]byte {
	t.Helper()
	deadline := time.After(timeout)
	for {
		s.mu.Lock()
		got := len(s.payloads)
		s.mu.Unlock()
		if got >= n {
			s.mu.Lock()
			result := make([][]byte, n)
			copy(result, s.payloads[:n])
			s.mu.Unlock()
			return result
		}
		select {
		case <-s.notifyCh:
		case <-deadline:
			s.mu.Lock()
			t.Fatalf("pipeline: wanted %d batch(es), got %d after %v", n, len(s.payloads), timeout)
			s.mu.Unlock()
			return nil
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// newPipelineBufconn — spins up an in-process gRPC server
// ─────────────────────────────────────────────────────────────────────────────

type pipelineTestInfra struct {
	mock   *pipelineTestServer
	dialFn transport.DialFn
}

// newPipelineBufconn creates a bufconn-backed gRPC server and a matching
// dialFn.  t.Cleanup automatically stops the server and closes the listener.
func newPipelineBufconn(t *testing.T) *pipelineTestInfra {
	t.Helper()

	lis := bufconn.Listen(1 << 20) // 1 MiB in-memory buffer
	srv := grpc.NewServer(grpc.MaxRecvMsgSize(8 * 1024 * 1024))
	mock := newPipelineTestServer()
	transport.RegisterIngestServiceServer(srv, mock)

	go func() {
		if err := srv.Serve(lis); err != nil && err != grpc.ErrServerStopped {
			t.Logf("pipeline bufconn server: %v", err)
		}
	}()
	t.Cleanup(func() { srv.Stop(); _ = lis.Close() })

	dialFn := func(_ context.Context, _ string, opts ...grpc.DialOption) (transport.Conn, error) {
		opts = append(opts,
			grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) {
				return lis.DialContext(ctx)
			}),
			grpc.WithTransportCredentials(insecure.NewCredentials()),
		)
		return grpc.NewClient("passthrough:///bufnet", opts...)
	}

	return &pipelineTestInfra{mock: mock, dialFn: dialFn}
}

// ─────────────────────────────────────────────────────────────────────────────
// Pipeline wiring helper — mirrors the assembly in main.go
// ─────────────────────────────────────────────────────────────────────────────

// pipelineComponents holds all pipeline components wired the same way main.go
// does so tests can drive them directly.
type pipelineComponents struct {
	handler     *muxHandler
	fl          *flusher.Flusher
	client      *transport.Client
	flusherDone chan struct{}
}

// newPipeline assembles the full pipeline and starts the transport and flusher
// goroutines.  cancel is called by t.Cleanup; the caller must not cancel ctx
// directly.
func newPipeline(t *testing.T, infra *pipelineTestInfra, flushInterval time.Duration) *pipelineComponents {
	t.Helper()

	// Ring buffer
	buf := buffer.New[flusher.Record](10_000)

	// Transport client: fast backoff for test speed; no snapshot (informer not started).
	transportCfg := transport.DefaultConfig()
	transportCfg.TLSEnabled = false
	transportCfg.BackoffBase = 10 * time.Millisecond
	transportCfg.BackoffMax = 50 * time.Millisecond
	snapshotFn := func() []flusher.Record { return nil }
	client := transport.New(transportCfg, snapshotFn, infra.dialFn, nil, nil)

	// Flusher
	flushCfg := flusher.Config{
		Interval:   flushInterval,
		MaxRecords: 1_000,
		MaxBytes:   2 * 1024 * 1024,
	}
	fl := flusher.New(buf, client, flushCfg, flusher.SystemClock{})

	// Normalizers — same combinedSink bridging both streams into the flusher.
	sink := &combinedSink{f: fl}
	norm := normalizer.NewNormalizer("test-cluster", sink)
	eventNorm := normalizer.NewEventNormalizer("test-cluster", sink)

	// muxHandler — dispatches to the right normalizer based on GVR.
	eventGVRSet := make(map[schema.GroupVersionResource]bool, len(informer.EventGVRs))
	for _, gvr := range informer.EventGVRs {
		eventGVRSet[gvr] = true
	}
	handler := &muxHandler{
		norm:      norm,
		eventNorm: eventNorm,
		eventGVRs: eventGVRSet,
	}

	// Start goroutines
	ctx, cancel := context.WithCancel(context.Background())
	go client.Run(ctx)

	flusherDone := make(chan struct{})
	go func() {
		defer close(flusherDone)
		fl.Run(ctx)
	}()

	t.Cleanup(func() {
		cancel()
		select {
		case <-flusherDone:
		case <-time.After(5 * time.Second):
			t.Log("warning: flusher did not stop within 5 s")
		}
	})

	return &pipelineComponents{
		handler:     handler,
		fl:          fl,
		client:      client,
		flusherDone: flusherDone,
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Test helpers
// ─────────────────────────────────────────────────────────────────────────────

// makePipelinePod builds a minimal Pod Unstructured object for pipeline tests.
func makePipelinePod(namespace, name, uid string) *unstructured.Unstructured {
	u := &unstructured.Unstructured{}
	u.SetAPIVersion("v1")
	u.SetKind("Pod")
	u.SetNamespace(namespace)
	u.SetName(name)
	u.SetUID(types.UID(uid))
	u.SetResourceVersion("rv-1")
	return u
}

// makePipelineDeployment builds a minimal Deployment Unstructured object.
func makePipelineDeployment(namespace, name, uid string) *unstructured.Unstructured {
	u := &unstructured.Unstructured{}
	u.SetAPIVersion("apps/v1")
	u.SetKind("Deployment")
	u.SetNamespace(namespace)
	u.SetName(name)
	u.SetUID(types.UID(uid))
	u.SetResourceVersion("rv-1")
	return u
}

// decodePipelineBatch decodes a raw gRPC payload (JSON-encoded flusher.Batch).
func decodePipelineBatch(t *testing.T, payload []byte) flusher.Batch {
	t.Helper()
	var b flusher.Batch
	if err := json.Unmarshal(payload, &b); err != nil {
		t.Fatalf("pipeline: unmarshal batch payload: %v", err)
	}
	return b
}

// ─────────────────────────────────────────────────────────────────────────────
// TestPipelineEndToEnd
// ─────────────────────────────────────────────────────────────────────────────

// TestPipelineEndToEnd verifies that resource events pushed through muxHandler
// flow through the complete pipeline and arrive as JSON-encoded flusher.Batch
// messages at the in-process gRPC server.
//
// Setup:
//   - 5 synthetic Pod OnAdd events injected via handler.OnAdd (non-snapshot).
//   - Flush interval = 100 ms (timer trigger expected within 2 s).
//
// Assertions:
//   - At least one gRPC batch is received by the server.
//   - Each record in the first batch carries ClusterID="test-cluster".
//   - Each record is a ResourceObservation with Kind="Pod" and a non-empty IdempotencyKey.
//   - Total records across all batches received equals numPods.
func TestPipelineEndToEnd(t *testing.T) {
	t.Parallel()

	infra := newPipelineBufconn(t)
	pipeline := newPipeline(t, infra, 100*time.Millisecond)

	// Allow the gRPC stream to establish before injecting events.
	time.Sleep(50 * time.Millisecond)

	// Push 5 synthetic Pod events through the muxHandler (simulates informer OnAdd).
	podGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	const numPods = 5
	for i := 0; i < numPods; i++ {
		uid := fmt.Sprintf("pod-uid-%03d", i)
		pod := makePipelinePod("default", fmt.Sprintf("test-pod-%d", i), uid)
		pipeline.handler.OnAdd(podGVR, pod, false /* isInInitialList */)
	}

	// Wait for at least 1 gRPC batch to arrive (timer fires after 100 ms; allow 3 s).
	payloads := infra.mock.waitPayloads(t, 1, 3*time.Second)

	// Decode and validate the first batch.
	batch := decodePipelineBatch(t, payloads[0])
	if len(batch.Records) == 0 {
		t.Fatal("pipeline: received empty batch from gRPC server")
	}

	for i, r := range batch.Records {
		if r.Observation == nil {
			t.Errorf("pipeline: record[%d] has nil Observation (expected ResourceObservation)", i)
			continue
		}
		obs := r.Observation
		if obs.ClusterID != "test-cluster" {
			t.Errorf("pipeline: record[%d] ClusterID=%q, want %q", i, obs.ClusterID, "test-cluster")
		}
		if obs.Kind != "Pod" {
			t.Errorf("pipeline: record[%d] Kind=%q, want %q", i, obs.Kind, "Pod")
		}
		if obs.IdempotencyKey == "" {
			t.Errorf("pipeline: record[%d] IdempotencyKey is empty (must be uid/resourceVersion)", i)
		}
		if obs.EventType == "" {
			t.Errorf("pipeline: record[%d] EventType is empty", i)
		}
	}

	// Count total records across all batches received so far.
	totalRecords := 0
	for _, p := range payloads {
		b := decodePipelineBatch(t, p)
		totalRecords += len(b.Records)
	}
	// There may be multiple batches (if the timer fires more than once).
	// We require at least numPods records across all received batches.
	if totalRecords < numPods {
		t.Errorf("pipeline: total records across batches = %d, want ≥ %d",
			totalRecords, numPods)
	}

	t.Logf("pipeline end-to-end: %d record(s) in %d batch(es) arrived at gRPC server",
		totalRecords, len(payloads))
}

// ─────────────────────────────────────────────────────────────────────────────
// TestPipelineFlushNow
// ─────────────────────────────────────────────────────────────────────────────

// TestPipelineFlushNow verifies that calling flusher.FlushNow() causes an
// immediate batch delivery without waiting for the timer interval.
//
// Setup:
//   - Flush interval = 24 h (timer will never fire during the test).
//   - 1 synthetic Deployment OnAdd event.
//   - fl.FlushNow() called immediately after the push.
//
// Assertions:
//   - A batch arrives at the gRPC server within 2 s (well below 24 h).
//   - The batch contains exactly 1 record with Kind="Deployment".
func TestPipelineFlushNow(t *testing.T) {
	t.Parallel()

	infra := newPipelineBufconn(t)
	pipeline := newPipeline(t, infra, 24*time.Hour /* timer won't fire */)

	// Allow the gRPC stream to establish.
	time.Sleep(50 * time.Millisecond)

	// Push one Deployment event and immediately trigger a flush.
	depGVR := schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}
	dep := makePipelineDeployment("production", "web-api", "dep-uid-001")
	pipeline.handler.OnAdd(depGVR, dep, false)
	pipeline.fl.FlushNow()

	// The FlushNow path bypasses the 24h timer; expect delivery within 2 s.
	payloads := infra.mock.waitPayloads(t, 1, 2*time.Second)

	batch := decodePipelineBatch(t, payloads[0])
	if len(batch.Records) == 0 {
		t.Fatal("pipeline FlushNow: received empty batch")
	}

	// Verify the Deployment record is present.
	found := false
	for _, r := range batch.Records {
		if r.Observation != nil && r.Observation.Kind == "Deployment" {
			found = true
			if r.Observation.UID != "dep-uid-001" {
				t.Errorf("pipeline FlushNow: UID=%q, want dep-uid-001", r.Observation.UID)
			}
			if r.Observation.Namespace != "production" {
				t.Errorf("pipeline FlushNow: Namespace=%q, want production", r.Observation.Namespace)
			}
			if r.Observation.Name != "web-api" {
				t.Errorf("pipeline FlushNow: Name=%q, want web-api", r.Observation.Name)
			}
		}
	}
	if !found {
		t.Errorf("pipeline FlushNow: Deployment record not found in batch; got %d records", len(batch.Records))
	}

	t.Logf("pipeline FlushNow: %d record(s) flushed immediately via FlushNow", len(batch.Records))
}

// ─────────────────────────────────────────────────────────────────────────────
// TestPipelineMixedResourceTypes
// ─────────────────────────────────────────────────────────────────────────────

// TestPipelineMixedResourceTypes verifies that the muxHandler correctly routes
// both namespaced (Pod, Deployment) and cluster-scoped (Node) resource types
// through the normalizer and that each produces a properly-keyed record.
//
// All three GVRs are in the WatchedGVRs set (not EventGVRs), so all calls go
// through the Normalizer (not EventNormalizer).
func TestPipelineMixedResourceTypes(t *testing.T) {
	t.Parallel()

	infra := newPipelineBufconn(t)
	pipeline := newPipeline(t, infra, 24*time.Hour)

	// Allow the gRPC stream to establish.
	time.Sleep(50 * time.Millisecond)

	podGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	depGVR := schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}
	nodeGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "nodes"}

	// Inject one Pod, one Deployment, and one Node (cluster-scoped).
	pipeline.handler.OnAdd(podGVR,
		makePipelinePod("default", "my-pod", "uid-pod-1"),
		true, /* isInInitialList */
	)
	pipeline.handler.OnAdd(depGVR,
		makePipelineDeployment("staging", "my-deploy", "uid-dep-1"),
		false,
	)

	// Node is cluster-scoped (no namespace).
	node := &unstructured.Unstructured{}
	node.SetAPIVersion("v1")
	node.SetKind("Node")
	node.SetName("worker-node-1")
	node.SetUID(types.UID("uid-node-1"))
	node.SetResourceVersion("rv-1")
	pipeline.handler.OnAdd(nodeGVR, node, false)

	pipeline.fl.FlushNow()

	// Wait for at least 1 batch.
	payloads := infra.mock.waitPayloads(t, 1, 2*time.Second)

	// Accumulate all records across all received batches.
	allRecords := make([]flusher.Record, 0, 10)
	for _, p := range payloads {
		b := decodePipelineBatch(t, p)
		allRecords = append(allRecords, b.Records...)
	}

	if len(allRecords) < 3 {
		t.Errorf("pipeline mixed: want ≥3 records (pod+dep+node), got %d", len(allRecords))
	}

	// Build a set of UIDs seen.
	seenUIDs := make(map[string]string, len(allRecords)) // uid → kind
	for _, r := range allRecords {
		if r.Observation != nil {
			seenUIDs[r.Observation.UID] = r.Observation.Kind
		}
	}

	for uid, wantKind := range map[string]string{
		"uid-pod-1":  "Pod",
		"uid-dep-1":  "Deployment",
		"uid-node-1": "Node",
	} {
		if kind, ok := seenUIDs[uid]; !ok {
			t.Errorf("pipeline mixed: uid %q (%s) not found in delivered records", uid, wantKind)
		} else if kind != wantKind {
			t.Errorf("pipeline mixed: uid %q Kind=%q, want %q", uid, kind, wantKind)
		}
	}

	t.Logf("pipeline mixed: %d record(s) delivered; UIDs: %v", len(allRecords), seenUIDs)
}

// ─────────────────────────────────────────────────────────────────────────────
// TestPipelineSnapshotFlag
// ─────────────────────────────────────────────────────────────────────────────

// TestPipelineSnapshotFlag verifies that OnAdd calls with isInInitialList=true
// produce ResourceObservation records with Snapshot=true, and that
// isInInitialList=false produces Snapshot=false.
//
// This ensures the pipeline correctly propagates the startup-snapshot flag that
// the backend uses for Time Travel replay baselines.
func TestPipelineSnapshotFlag(t *testing.T) {
	t.Parallel()

	infra := newPipelineBufconn(t)
	pipeline := newPipeline(t, infra, 24*time.Hour)

	time.Sleep(50 * time.Millisecond)

	podGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}

	// Snapshot Pod (isInInitialList=true) — Snapshot must be true.
	pipeline.handler.OnAdd(podGVR,
		makePipelinePod("default", "snap-pod", "uid-snap"),
		true, /* isInInitialList — startup snapshot */
	)
	// Incremental Pod (isInInitialList=false) — Snapshot must be false.
	pipeline.handler.OnAdd(podGVR,
		makePipelinePod("default", "incr-pod", "uid-incr"),
		false,
	)
	pipeline.fl.FlushNow()

	payloads := infra.mock.waitPayloads(t, 1, 2*time.Second)

	allRecords := make([]flusher.Record, 0, 4)
	for _, p := range payloads {
		b := decodePipelineBatch(t, p)
		allRecords = append(allRecords, b.Records...)
	}
	if len(allRecords) < 2 {
		t.Fatalf("pipeline snapshot: want ≥2 records, got %d", len(allRecords))
	}

	snapFound, incrFound := false, false
	for _, r := range allRecords {
		if r.Observation == nil {
			continue
		}
		switch r.Observation.UID {
		case "uid-snap":
			if !r.Observation.Snapshot {
				t.Errorf("pipeline snapshot: uid-snap Snapshot=false, want true (isInInitialList=true)")
			}
			snapFound = true
		case "uid-incr":
			if r.Observation.Snapshot {
				t.Errorf("pipeline snapshot: uid-incr Snapshot=true, want false (isInInitialList=false)")
			}
			incrFound = true
		}
	}
	if !snapFound {
		t.Error("pipeline snapshot: snapshot Pod record (uid-snap) not found in delivered batches")
	}
	if !incrFound {
		t.Error("pipeline snapshot: incremental Pod record (uid-incr) not found in delivered batches")
	}

	t.Logf("pipeline snapshot: Snapshot flag correctly propagated through pipeline")
}

// ─────────────────────────────────────────────────────────────────────────────
// TestPipelineDeleteEvent
// ─────────────────────────────────────────────────────────────────────────────

// TestPipelineDeleteEvent verifies that muxHandler.OnDelete flows through the
// normalizer and produces a ResourceObservation with EventType="Deleted".
func TestPipelineDeleteEvent(t *testing.T) {
	t.Parallel()

	infra := newPipelineBufconn(t)
	pipeline := newPipeline(t, infra, 24*time.Hour)

	time.Sleep(50 * time.Millisecond)

	podGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}

	// Simulate a Pod deletion.
	deletedPod := makePipelinePod("default", "dying-pod", "uid-delete-1")
	pipeline.handler.OnDelete(podGVR, deletedPod)
	pipeline.fl.FlushNow()

	payloads := infra.mock.waitPayloads(t, 1, 2*time.Second)

	allRecords := make([]flusher.Record, 0, 4)
	for _, p := range payloads {
		b := decodePipelineBatch(t, p)
		allRecords = append(allRecords, b.Records...)
	}

	found := false
	for _, r := range allRecords {
		if r.Observation != nil && r.Observation.UID == "uid-delete-1" {
			found = true
			if r.Observation.EventType != normalizer.EventTypeDeleted {
				t.Errorf("pipeline delete: EventType=%q, want %q",
					r.Observation.EventType, normalizer.EventTypeDeleted)
			}
		}
	}
	if !found {
		t.Errorf("pipeline delete: deleted Pod record (uid-delete-1) not found in delivered batches")
	}

	t.Logf("pipeline delete: OnDelete correctly produced EventType=Deleted record")
}
